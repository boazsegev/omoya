/** Omoya browser SPA: sole compositor of domain handlers and view APIs. */
import { copyText, installCopyListener } from "./app/markdown-copy.js";
import { applyCodeWrap } from "./app/code-blocks.js";
import { toast } from "./app/dom.js";
import { initTheme, applyTheme, selectedTheme, refreshThemeStyles } from "./app/theme-service.js";
import { state } from "./app/state.js";
import { settingsChanged } from "./app/settings-service.js";
import * as composer from "./app/views/composer/composer.js";
import * as panels from "./app/views/panels/panels.js";
import * as settings from "./app/views/panels/settings.js";
import * as shell from "./app/views/shell/shell.js";
import * as theme from "./app/views/panels/theme.js";
import * as tools from "./app/orchestrators/turn-tools.js";
import * as turnState from "./app/orchestrators/turn-state.js";
const { showThrottle, setHistory, onDelta, onTurnEnd } = turnState;
import * as transcript from "./app/views/transcript/transcript.js";
import * as viewer from "./app/views/viewer/viewer.js";
import * as wire from "./app/wire.js";
import { compose } from "./app/dispatch.js";
import { register, invalidate } from "./app/render.js";
import { session } from "./app/orchestrators/session.js";
import { turn } from "./app/orchestrators/turn.js";
import { endpoints } from "./app/orchestrators/endpoints.js";
import { context } from "./app/orchestrators/context.js";
import { questions } from "./app/orchestrators/questions.js";
import { prefs } from "./app/orchestrators/prefs.js";
// A missed external-file drop must never replace the app with a local file.
for (const type of ["dragover", "drop"]) document.addEventListener(type, (event) => {
  if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) event.preventDefault();
});
const send = (packet) => { if (!wire.send(packet)) toast("Not connected — reconnecting…", true); };
const refreshPanels = () => { panels.refreshOpenPanels(); settings.renderSettingsBody(); };
const ui = { packets: {}, intents: {
  "server": (_ctx, packet) => send(packet),
  "composer.build": () => composer.buildComposer(),
  "composer.queue": () => shell.renderComposerQueue(),
  "composer.tools": () => composer.updateComposerTools(),
  "composer.acOpen": () => composer.acOpen(),
  "composer.insert": (_ctx, payload) => Array.isArray(payload) ? composer.insertComposer(...payload) : composer.insertComposer(payload),
  "viewer.open": (_ctx, payload) => Array.isArray(payload) ? viewer.openContextViewer(...payload) : viewer.openContextViewer(payload),
  "viewer.close": () => viewer.closeContextViewer(),
  "context.delete": (_ctx, indexes) => transcript.deleteContextMessages(indexes),
  "dialog.open": (_ctx, options) => panels.openDialog(options),
  "menu.open": (_ctx, [anchor, items]) => panels.openMenu(anchor, items),
  "project.actions": (_ctx, project) => panels.projectActions(project),
  "palette.open": () => panels.openPalette(),
  "settings.open": (_ctx, tab) => settings.openSettings(tab),
  "login.open": () => panels.openLogin(),
  "mcp.login": (_ctx, name) => panels.openMcpLogin(name),
  "themes.open": () => theme.openThemes(),
  "tools.open": () => panels.openToolDialog(),
  "help.open": () => panels.openHelp(),
  "agent.add": () => panels.openAddAgent(),
  "agent.rename": (_ctx, agent) => panels.renameAgentPrompt(agent),
  "agent.parent": (_ctx, [agent, parent]) => panels.moveAgent(agent, parent),
  "agent.folder": (_ctx, [agent, path]) => panels.setAgentFolder(agent, path),
  "agent.fork": (_ctx, [agent, path]) => panels.forkAgent(agent, path),
  "session.rename": (_ctx, id) => panels.renameSessionPrompt(id),
  "model.open": () => panels.openModelPicker(),
  "endpoint.open": () => panels.openEndpointPicker(),
  "theme.selected": () => selectedTheme(),
  "theme.apply": () => applyTheme(),
  "theme.choose": (_ctx, name) => theme.chooseTheme(name),
  "theme.body": () => theme.renderThemesBody(),
  "panels.refresh": () => refreshPanels(),
  "resources.refresh": (ctx) => ctx.invalidate("resources"),
  "toolData.toggle": (ctx) => { ctx.state.toolDataExpanded = !ctx.state.toolDataExpanded; ctx.invalidate("toolData"); },
  "toolData.dismiss": (ctx) => { if (ctx.state.toolDataExpanded) { ctx.state.toolDataExpanded = false; ctx.invalidate("toolData"); } },
  "usage.toggle": (ctx) => { ctx.state.usageExpanded = !ctx.state.usageExpanded; ctx.invalidate("usage"); },
  "usage.dismiss": (ctx) => { if (ctx.state.usageExpanded) { ctx.state.usageExpanded = false; ctx.invalidate("usage"); } },
  "transcript.jump": () => transcript.syncJumpButtons(),
  "transcript.render": (_ctx, full) => transcript.scheduleRender(full),
} };
const ctx = {
  state, invalidate, send, toast, showThrottle, setHistory, onDelta, onTurnEnd, settingsChanged,
  settleCurrent: turnState.settleCurrent, pushBlock: turnState.pushBlock,
  startToolCall: tools.startToolCall, appendToolCall: tools.appendToolCall,
  finishToolCall: tools.finishToolCall, startToolAnswer: tools.startToolAnswer,
  appendToolData: tools.appendToolData, finishTool: tools.finishTool,
  copyText,
};
const dispatch = compose([session, turn, endpoints, context, questions, prefs, ui], ctx);
const emit = (name, payload) => dispatch.intent(name, payload);
for (const view of [shell, composer, transcript, panels, settings, theme, viewer]) view.mount(document.querySelector("#app"), { emit });
register("shell", () => shell.render());
register("header", () => shell.updateHeader());
register("sidebar", () => shell.updateSidebar());
register("resources", () => shell.updateResources());
register("usage", () => shell.updateUsage());
register("toolData", () => shell.updateToolData());
register("composer", () => { shell.updateComposerActivity(); composer.updateComposerTools(); shell.renderComposerQueue(); if (state.composerFill !== undefined) { composer.fillComposer(state.composerFill); state.composerFill = undefined; } });
register("autocomplete", () => composer.updateAutocomplete());
register("transcript", () => transcript.scheduleRender());
register("viewer", () => { if (!state.contextView) viewer.closeContextViewer(); else viewer.renderContextViewer(); });
register("questions", () => { if (state.openQuestion) panels.renderQuestion(); else panels.closeQuestion(); });
register("theme", () => applyTheme());
register("themeStyles", () => refreshThemeStyles(state.prefs.themeStylesVersion, state.prefs.themeStylesUrl));
register("panels", () => { if (state.openView) { const { view, packet } = state.openView; state.openView = null; panels.openView(view, packet); } refreshPanels(); });
register("settingsOptions", () => settings.syncOptions());
wire.onPacket(dispatch.packet);
wire.onStatus((status) => {
  state.connection = status;
  if (status === "open") wire.send({ type: "session.list" });
  shell.updateHeader(); shell.updateSidebar();
});
applyCodeWrap();
installCopyListener();
shell.installKeys();
initTheme(theme.renderThemesBody);
wire.connect();
shell.render();

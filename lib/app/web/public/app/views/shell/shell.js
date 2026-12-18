/** shell.js — Persistent shell, header, sidebar, usage, agent navigation, and keyboard shortcuts. */
import { state, writePref } from "../../state.js";
import { mountFiles } from "./files.js";
import { mountResources } from "./resources.js";
import { mountSidebarResize } from "./sidebar-resize.js";
let sidebarMode = "agents";
import { markdownNode } from "../../markdown-copy.js";

import { disclosureIcon, el, button, toast } from "../../dom.js";
import { brandWordmark } from "../../wordmark.js";
import { updateAppearanceSwitch } from "../../theme-service.js";
import { relativeTime, shortId, statusWord } from "../../text.js";
import { aggregateState, usageDetailLines } from "../../../format.js";
import { headerPresentation, projectChoices } from "../../logic/header.js";
import { agentDisplayName, agentFolderLabel, agentGroups, agentKey, agentRef, agentTree, agentTreeSome, canWorkIn, parentChoices, parentOf, sameAgent } from "../../logic/agents.js";
import { sessionGroups } from "../../logic/sessions.js";

/** Refs are owned by the view that mounts them, never by the data model. */
export const shellRefs = { app: document.querySelector("#app"), shellEl: null, sidebarEl: null, headerEl: null, scrollEl: null, transcriptContainer: null, jumpBtn: null, jumpTopBtn: null, composerEl: null };
/* --------------------------------------------------------------- elements */
/**
 * Build the wordmark: the real word stays in the DOM (copy/paste, find-in-page,
 * screen readers); its first letter is transparent and overlaid with an inline
 * SVG mark — the logo ring + prompt glyph in currentColor, so it tracks themes.
 * @param {string} [word="Omoya"]
 * @returns {HTMLElement} the `.wordmark` span.
 */

/**
 * Build the persistent shell once; later updates patch it in place. Rebuilding
 * the whole tree on every state change would reset scroll/focus and break the
 * inputs, so only the dynamic regions (header, sidebar lists, transcript) patch.
 * @returns {void}
 */
function buildShell() {
  shellRefs.app.replaceChildren();
  shellRefs.shellEl = el("div", "web-shell");
  shellRefs.sidebarEl = buildSidebar();
  const scrim = el("div", "sidebar-scrim");
  scrim.addEventListener("click", () => setSidebar(false));
  const main = el("main", "conversation");
  shellRefs.headerEl = buildHeader();
  shellRefs.scrollEl = el("div", "transcript-scroll");
  shellRefs.transcriptContainer = el("div", "transcript");
  shellRefs.transcriptContainer.setAttribute("role", "log");
  shellRefs.transcriptContainer.setAttribute("aria-live", "polite");
  shellRefs.transcriptContainer.setAttribute("aria-relevant", "additions");
  shellRefs.scrollEl.append(shellRefs.transcriptContainer);
  shellRefs.scrollEl.addEventListener("scroll", () => emit("transcript.jump"), { passive: true });
  shellRefs.jumpBtn = button("jump-bottom", null, () => { shellRefs.scrollEl.scrollTo({ top: shellRefs.scrollEl.scrollHeight, behavior: "smooth" }); }, { title: "Jump to latest", icon: "↓" });
  shellRefs.jumpBtn.hidden = true;
  shellRefs.jumpTopBtn = button("jump-top", null, () => { shellRefs.scrollEl.scrollTo({ top: 0, behavior: "smooth" }); }, { title: "Jump to oldest", icon: "↑" });
  shellRefs.jumpTopBtn.hidden = true;
  shellRefs.composerEl = emit("composer.build");
  const dock = el("div", "composer-dock");
  dock.append(shellRefs.composerEl);
  const jumpTopAnchor = el("div", "jump-top-anchor");
  jumpTopAnchor.append(shellRefs.jumpTopBtn);
  main.append(shellRefs.headerEl, jumpTopAnchor, shellRefs.scrollEl, dock, shellRefs.jumpBtn);
  shellRefs.shellEl.append(shellRefs.sidebarEl, scrim, main);
  shellRefs.app.append(shellRefs.shellEl);
  applyShell();
  mountSidebarResize(shellRefs.shellEl, shellRefs.sidebarEl);
}

/**
 * Open or close the sidebar, persisting the choice.
 * @param {boolean} open
 * @returns {void}
 */
function setSidebar(open) { state.sidebarOpen = open; writePref("omoya.web.sidebar", open ? "open" : "closed"); applyShell(); if (open) updateResources(); }
/**
 * Reflect `sidebarOpen` on the shell's class list.
 * @returns {void}
 */
function applyShell() { shellRefs.shellEl?.classList.toggle("sidebar-open", state.sidebarOpen); }

/**
 * Build the shell on first use and refresh every dynamic region.
 * @returns {void}
 */
function render() {
  if (!shellRefs.shellEl) buildShell();
  else { shellRefs.composerEl.replaceWith(shellRefs.composerEl = emit("composer.build")); }
  emit("transcript.render", true); updateHeader(); updateSidebar(); updateUsage(); updateToolData(); updateComposerActivity(); emit("composer.tools");
}

/* ----------------------------------------------------------------- header */
/**
 * Build the header: sidebar toggle, identity placeholder, connection state,
 * appearance switch, and the block viewer / palette / settings buttons.
 * @returns {HTMLElement} the `<header>` element.
 */
function buildHeader() {
  const head = el("header", "app-header");
  const toggle = button("icon-button", null, () => setSidebar(!state.sidebarOpen), { title: "Toggle sidebar", icon: "☰" });
  const identity = el("div", "identity");
  identity.id = "identity";
  const headerActions = el("div", "header-actions");
  const connection = el("span", "connection-state");
  connection.id = "connection-state";
  const appearance = el("div", "appearance-switch");
  appearance.setAttribute("role", "group");
  appearance.setAttribute("aria-label", "Appearance");
  for (const [mode, icon, label] of [["system", "◐", "Follow system appearance"], ["light", "☀", "Light appearance"], ["dark", "☾", "Dark appearance"]]) {
    const option = button("appearance-option", null, () => {
      writePref("omoya.web.namedThemeMode", mode);
      if (!["system", "light", "dark"].includes(emit("theme.selected"))) emit("theme.apply");
      else emit("theme.choose", mode);
      updateAppearanceSwitch();
      if (document.querySelector("#themes-panel")) emit("theme.body");
    }, { title: label, icon });
    option.dataset.mode = mode;
    appearance.append(option);
  }
  headerActions.append(
    connection,
    button("icon-button", null, () => emit("viewer.open"), { title: "Block viewer (Ctrl+O)", icon: "▤" }),
    button("icon-button palette-button", null, () => emit("palette.open"), { title: "Command palette (Ctrl/⌘+K)", icon: "⌘" }),
    button("icon-button", null, () => emit("settings.open"), { title: "Settings", icon: "⚙" }),
    appearance,
  );
  head.append(toggle, identity, headerActions);
  return head;
}

/**
 * Aggregate the state of every live agent (working > disconnected > idle), the
 * TUI's top-level summary. The viewed agent is included even if the sessions
 * list has not caught up yet.
 * @param {object[]} [all=agentList()] Reused flat agent list.
 * @returns {string} aggregate state, e.g. "working" | "idle" | "disconnected".
 */
function aggregateAgentState(all = agentList()) {
  if (state.agent && !all.some((item) => sameAgent(item, state.agent))) all.push(state.agent);
  return aggregateState(all.map((item) => item.busy ? "working" : item.state));
}

/**
 * Repaint the header: connection state/label, throttle countdown, agent name
 * and session badge, safe-mode badge, Stop/Send visibility, and the tab title.
 * @returns {void}
 */
function updateHeader() {
  const identity = document.querySelector("#identity");
  const connection = document.querySelector("#connection-state");
  if (!identity || !connection) return;
  // The TUI's top-level status summarizes every live agent, while the
  // composer only follows the viewed one.
  const online = state.connection === "open";
  const agents = agentList();
  const activity = aggregateAgentState(agents);
  const { label, wait, accessibleLabel, project } = headerPresentation({ isOnline: online, activity, throttledUntil: state.throttledUntil, projects: state.projects, now: Date.now() });
  connection.replaceChildren();
  const dot = el("i", `connection-dot${online ? " online" : ""} ${activity}`);
  connection.setAttribute("aria-label", accessibleLabel);
  connection.title = `${label}${wait} — ${agents.length || 1} agent(s)`;
  connection.append(dot, activity === "working" && online ? statusWord(label) : el("span", "state-label", label));
  if (agents.some((item) => item.waitingForUser) || state.agent?.waitingForUser) {
    const warning = el("span", "response-warning", "⚠️");
    warning.setAttribute("aria-hidden", "true");
    connection.append(warning);
    connection.setAttribute("aria-label", `${accessibleLabel}; an agent is waiting for your response`);
  }
  if (wait) connection.append(el("span", "state-label", wait));
  updateAppearanceSwitch();

  identity.replaceChildren();
  if (state.scope === "group") identity.append(button("project-name group-name", state.group, (event) => emit("menu.open", [event.currentTarget, projectMenuItems()]), { title: `Group view: ${state.group}`, icon: "🗂" }), el("span", "identity-separator", "/"));
  if (project) identity.append(button("project-name", project.name, (event) => emit("menu.open", [event.currentTarget, projectMenuItems()]), { title: `Project: ${project.path}`, icon: "📁" }), el("span", "identity-separator", "/"));
  const name = button("agent-name", state.agent?.name ?? "Omoya", () => emit("agent.rename"), { title: "Rename this agent" });
  const session = state.agent?.session;
  const logged = state.settings.sessionSave === true;
  const badge = button("session-badge" + (logged ? " saved" : " ghost"), logged ? shortId(session) : "Unlogged",
    () => emit("session.rename"),
    { title: `Session ${session} — ${logged ? "logged" : "not logged (memory only)"} · click to rename` });
  identity.append(name, badge);
  if (state.settings.safe) identity.append(button("mode-badge", "Read-only", () => emit("server", { type: "agent.can.write", on: true }), { title: "Safe mode: read-only tools only — click to allow writes" }));
  // Stop replaces Send for the viewed agent only; Enter keeps submitting.
  const viewedWorking = state.agent?.state === "working" || state.agent?.busy === true;
  if (document.querySelector(".composer-stop")) document.querySelector(".composer-stop").hidden = !viewedWorking;
  if (document.querySelector(".composer-send")) document.querySelector(".composer-send").hidden = viewedWorking;
  document.title = `${viewedWorking ? "● " : ""}${state.scope === "group" ? `${state.group} · ` : ""}${project ? `${project.name} · ` : ""}${state.agent?.name ?? "Omoya"} — Omoya`;
}

/** List project navigation and the locally authorized add action. */
function projectMenuItems() {
  return projectChoices(state.projects, state.canManageProjects, state.scope, state.group).map((choice) => {
    if (choice.separator || choice.heading) return choice;
    if (choice.view) return { ...choice, run: () => { location.href = choice.url; } };
    // Local clients manage each project here too (the same buttons as Settings › Projects).
    const project = state.projects.find((item) => item.path === choice.path);
    if (!choice.add) return { ...choice, ...(state.canManageProjects && project ? { actions: emit("project.actions", project) } : {}), run: () => {
      if (choice.current) return;
      if (choice.inView) emit("server", { type: "project.select", path: choice.path });
      else location.href = choice.url;
    } };
    return { label: choice.label, run: () => {
      const path = prompt("Project folder: absolute path or ~/…");
      if (path?.trim()) emit("server", { type: "project.add", path: path.trim() });
    } };
  });
}


/* ---------------------------------------------------------------- sidebar */
/**
 * Build the sidebar: brand, agent/session lists placeholder, and footer links.
 * @returns {HTMLElement} the `<aside>` element.
 */
function buildSidebar() {
  const aside = el("aside", "session-sidebar");
  aside.setAttribute("aria-label", "Project navigation");
  const top = el("div", "sidebar-top");
  const brand = el("strong", "app-brand");
  const version = el("span", "app-version");
  version.hidden = true;
  brand.append(brandWordmark(), version);
  top.append(brand, button("icon-button sidebar-close", null, () => setSidebar(false), { title: "Hide sidebar", icon: "⟨" }));
  const lists = el("div", "sidebar-lists");
  lists.id = "sidebar-lists";
  const footer = el("div", "sidebar-footer");
  footer.append(
    button("sidebar-link", "Endpoints", () => emit("login.open"), { icon: "⇄", title: "Sign in to or out of model endpoints" }),
    button("sidebar-link", "Themes", () => emit("themes.open"), { icon: "◐" }),
    button("sidebar-link", "Tools", () => emit("tools.open"), { icon: "⚒" }),
    button("sidebar-link", "Shortcuts", () => emit("help.open"), { icon: "?" }),
  );
  const modes = el("div", "sidebar-modes");
  modes.setAttribute("role", "group");
  modes.setAttribute("aria-label", "Sidebar view");
  for (const [mode, label] of [["agents", "Agents"], ["files", "Files"], ["links", "Links"], ["media", "Media"]]) {
    const choice = button("sidebar-link", label, () => {
      sidebarMode = mode;
      for (const item of modes.children) item.setAttribute("aria-pressed", String(item === choice));
      lists.replaceChildren();
      updateSidebar();
      lists.scrollTop = 0;
    });
    choice.setAttribute("aria-pressed", String(mode === sidebarMode));
    modes.append(choice);
  }
  aside.append(top, modes, lists, footer);
  return aside;
}

/**
 * Menu items for the Agents add dropdown.
 * @returns {Array<object>} Ways to add a saved, read-only, or unlogged agent.
 */
function agentAddItems() {
  return [
    { label: "Add agent…", detail: "Pick a project and model", run: () => emit("agent.add") },
    { label: "Add read-only agent", detail: "Keep this one running", run: () => emit("server", { type: "session.add", safe: true }) },
    { label: "Add unlogged agent", detail: "Nothing is written to disk", run: () => emit("server", { type: "session.add", anonymous: true }) },
    { label: "Add unlogged, read-only agent", run: () => emit("server", { type: "session.add", anonymous: true, safe: true }) },
  ];
}

/**
 * Repaint the sidebar lists: running agents tree and the filterable recent-sessions list.
 * @returns {void}
 */
function updateSidebar() {
  const version = shellRefs.sidebarEl?.querySelector(".app-version");
  if (version) {
    version.textContent = state.version ?? "";
    version.hidden = !state.version;
  }
  const lists = document.querySelector("#sidebar-lists");
  if (!lists) return;
  lists.setAttribute("aria-label", `${sidebarMode} sidebar`);
  if (sidebarMode === "links" || sidebarMode === "media") { mountResources(lists, sidebarMode, state); return; }
  if (sidebarMode === "files") { mountFiles(lists); return; }
  const hadFocus = document.activeElement?.classList.contains("session-search");
  lists.replaceChildren();
  const running = el("section", "sidebar-section");
  const runningHead = el("div", "section-head");
  runningHead.append(el("h1", null, "Agents"), button("icon-button tiny", null, (event) => emit("menu.open", [event.currentTarget, agentAddItems()]), { title: "Add agent options", icon: "＋" }));
  running.append(runningHead);
  acceptAgentDrop(runningHead, () => parentOfDragged() ? ["agent.parent", [draggedAgent, null]] : undefined);
  // A project view lists its own agents; multi-project views nest them under collapsible project headings.
  if (state.scope === "project" || !state.sessions.agents.length) running.append(agentTreeList(state.sessions.agents));
  else {
    for (const group of agentGroups({ agents: state.sessions.agents, projects: state.projects })) {
      running.append(projectSection({ ...group, lastModel: state.projects.find((project) => project.path === group.path)?.lastModel }, state.agentCollapsed, String(group.total), group.state, agentTreeList(group.items), true));
    }
  }
  const recent = el("section", "sidebar-section");
  const recentHead = el("div", "section-head");
  recentHead.append(el("h1", null, "Sessions"), el("span", "count", String(sessionGroups({ ...state.sessions, projects: state.projects, scope: state.scope, group: state.group }).reduce((total, group) => total + group.total, 0))));
  // The filter always shows: a few sessions per project still add up across projects.
  const search = el("input", "session-search");
  search.type = "search"; search.placeholder = "Search all sessions"; search.value = state.sessionFilter;
  search.setAttribute("aria-label", "Search all saved sessions");
  search.addEventListener("input", () => {
    state.sessionFilter = search.value;
    emit("server", { type: "session.list", query: state.sessionFilter, expanded: [...state.sessionExpanded] });
    updateSidebar();
  });
  recent.append(recentHead, search);
  if (hadFocus) queueMicrotask(() => { search.focus(); search.setSelectionRange(search.value.length, search.value.length); });
  const query = state.sessionFilter.trim();
  const groups = sessionGroups({ totals: state.sessions.totals, recent: state.sessions.recent, projects: state.projects, scope: state.scope, group: state.group, query });
  // A project view lists its own sessions; multi-project views give each project a collapsible section.
  if (state.scope === "project") recent.append(savedProjectList(groups[0] ?? { path: state.agent?.project, items: [] }, query));
  else {
    for (const group of groups) {
      if (query && !group.items.length) continue;
      recent.append(projectSection(group, state.sessionOpen, query ? `${group.items.length} / ${group.total}` : String(group.total), "idle", savedProjectList(group, query), false, false));
    }
    if (query && groups.every((group) => !group.items.length)) recent.append(el("p", "muted empty-row", "No matching sessions"));
  }
  lists.append(running, recent);
}

/** Status emoji ending a project heading; idle shows none. */
const PROJECT_STATUS_EMOJI = { working: "⏳", disconnected: "⚠️" };

/**
 * Build one collapsible project section of a sidebar list (agents or saved sessions).
 * @param {{name: string, path: string}} group - the project.
 * @param {Set<string>} collapsed - project paths collapsed in this list (updated on toggle).
 * @param {string} count - heading count text.
 * @param {string} status - aggregate agent state: "working" animates the heading; non-idle states end it with an emoji.
 * @param {HTMLElement} list - the section's rows.
 * @param {boolean} [canAddAgent=false] - show the one-click agent action, not on saved sessions.
 * @param {boolean} [defaultOpen=true] - initial disclosure state; the set tracks deviations.
 * @returns {HTMLElement} the `<details>`.
 */
function projectSection(group, collapsed, count, status, list, canAddAgent = false, defaultOpen = true) {
  const section = el("details", "project-sessions");
  section.open = defaultOpen !== collapsed.has(group.path);
  section.addEventListener("toggle", () => { if (section.open === defaultOpen) collapsed.delete(group.path); else collapsed.add(group.path); });
  const summary = el("summary", "project-sessions-head");
  summary.title = status === "idle" ? group.path : `${group.path} — ${status}`;
  const name = el("h2", "project-sessions-name");
  name.append(status === "working" ? statusWord(group.name) : document.createTextNode(group.name));
  const chevron = el("span", "disclosure-chevron");
  chevron.append(disclosureIcon());
  summary.append(chevron, name);
  // The emoji precedes the right-aligned count, so the count keeps its place as the status changes.
  const hasPendingResponse = group.items?.some((item) => agentTreeSome(item, (agent) => agent.waitingForUser));
  const emoji = PROJECT_STATUS_EMOJI[status];
  if (emoji) {
    const badge = el("span", "project-status", emoji);
    badge.setAttribute("role", "img");
    badge.setAttribute("aria-label", status);
    summary.append(badge);
  }
  if (hasPendingResponse) {
    const warning = el("span", "project-status response-warning", "⚠️");
    warning.setAttribute("role", "img");
    warning.setAttribute("aria-label", "Waiting for your response");
    summary.append(warning);
  }
  if (canAddAgent) {
    const add = button("icon-button tiny project-agent-add", null, (event) => {
      event.preventDefault();
      event.stopPropagation();
      emit("server", { type: "session.add", project: group.path, ...(group.lastModel ? { model: group.lastModel } : {}) });
    }, { title: `Add an agent to ${group.name} using its last model`, icon: "＋" });
    summary.append(add);
  }
  // Another project's heading, in either list, forks a copy into it; its own (among running agents) frees the agent.
  acceptAgentDrop(summary, () => draggedAgent.project !== group.path ? ["agent.fork", [draggedAgent, group.path]]
    : canAddAgent && parentOfDragged() ? ["agent.parent", [draggedAgent, null]] : undefined);
  projectDragSource(summary, group.path);
  summary.append(el("span", "count", count));
  section.append(summary, list);
  return section;
}

/**
 * Build a running-agent tree list.
 * @param {Array<object>} agents - root agent entries (children nest).
 * @returns {HTMLElement} the `<ul>`.
 */
function agentTreeList(agents) {
  const list = el("ul", "session-tree-list");
  list.append(...agents.map((a) => sessionAgent(a, 0)));
  if (!agents.length) list.append(el("li", "muted empty-row", "No running agents"));
  return list;
}

/**
 * Build one saved-session list; rows address their project (the all-projects view reaches every project).
 * @param {Array<object>} items - saved sessions (`{ id, project, preview?, agent?, mtime, messages, live? }`).
 * @param {string} query - active filter (selects the empty-list wording).
 * @returns {HTMLElement} the `<ul>`.
 */
function savedProjectList(group, query) {
  const list = recentList(group.items, query);
  if (!query && state.sessions.more?.[group.path]) {
    const row = el("li");
    const older = button("recent-item", "…", () => {
      state.sessionExpanded.add(group.path);
      emit("server", { type: "session.list", query: state.sessionFilter, expanded: [...state.sessionExpanded] });
    }, { title: "Show older saved sessions" });
    older.setAttribute("aria-label", "Show older saved sessions");
    row.append(older);
    list.append(row);
  }
  return list;
}

function recentList(items, query) {
  const list = el("ul", "recent-list");
  for (const item of items) {
    const where = item.project ? { project: item.project } : {};
    const li = el("li");
    const active = item.id === state.agent?.session && (!item.project || item.project === state.agent?.project);
    const row = el("div", "recent-row" + (active ? " active" : ""));
    const open = button("recent-item", null, () => emit("server", { type: "session.resume", id: item.id, ...where }), { title: [item.agent ? `Agent: ${item.agent}` : null, `Resume ${item.id}`].filter(Boolean).join("\n") });
    open.append(el("span", "recent-title", item.name || item.preview || item.id), el("span", "recent-meta", [relativeTime(item.mtime), `${item.messages ?? 0} msg`, item.name || item.preview ? shortId(item.id) : null].filter(Boolean).join(" · ")));
    if (item.name && item.preview) open.append(el("span", "recent-preview", item.preview));
    const rename = button("row-action", null, () => emit("session.rename", item), { title: `Rename session ${item.id}`, icon: "✎" });
    row.append(open, rename);
    row.append(button("row-action session-close", null, () => {
      const warning = item.live ? " This will also close the agent using it (stop its turn first if working)." : "";
      if (confirm(`Delete session “${item.preview || item.id}” permanently?${warning}`)) emit("server", { type: "session.delete", id: item.id, ...where });
    }, { title: `Delete session ${item.id}${item.live ? " and close its agent" : ""}`, icon: "×" }));
    li.append(row);
    list.append(li);
  }
  if (!items.length) list.append(el("li", "muted empty-row", query ? "No matching sessions" : "No saved sessions yet"));
  return list;
}

/** The agent being dragged in the sidebar; only meaningful while a drag carries AGENT_DRAG. */
let draggedAgent = null;
const AGENT_DRAG = "application/x-omoya-agent";
/** The path of the project heading being dragged onto an agent; only meaningful while a drag carries PROJECT_DRAG. */
let draggedProject = null;
const PROJECT_DRAG = "application/x-omoya-project";
/** The dragged agent's parent, shown here or not. */
const parentOfDragged = () => draggedAgent.parentId ?? parentOf(state.sessions.agents, draggedAgent);

/**
 * Let a sidebar element receive a dragged agent or project.
 * @param {HTMLElement} node
 * @param {() => [string, Array]|undefined} agentAction - the intent and its payload for dropping the dragged agent here
 *   (agent.parent or agent.fork); undefined when it cannot be dropped here.
 * @param {() => [string, Array]|undefined} [projectAction] - the same for the dragged project (agent.folder).
 * @returns {void}
 */
function acceptAgentDrop(node, agentAction, projectAction) {
  const target = (event) => {
    const types = [...event.dataTransfer?.types ?? []];
    if (draggedAgent && types.includes(AGENT_DRAG)) return agentAction();
    if (draggedProject && types.includes(PROJECT_DRAG)) return projectAction?.();
    return undefined;
  };
  const unmark = () => { node.classList.remove("agent-drop"); node.classList.remove("agent-drop-fork"); };
  node.addEventListener("dragover", (event) => {
    const action = target(event);
    if (!action) return;
    const fork = action[0] === "agent.fork";
    event.preventDefault();
    event.dataTransfer.dropEffect = fork ? "copy" : "move";
    node.classList.add("agent-drop");
    if (fork) node.classList.add("agent-drop-fork");
  });
  node.addEventListener("dragleave", (event) => { if (!node.contains(event.relatedTarget)) unmark(); });
  node.addEventListener("drop", (event) => {
    const action = target(event);
    unmark();
    if (!action) return;
    event.preventDefault();
    draggedAgent = draggedProject = null;
    emit(...action);
  });
}

/** Let a project heading be dragged onto an agent, which then works in that project. */
function projectDragSource(summary, path) {
  summary.draggable = true;
  summary.addEventListener("dragstart", (event) => {
    draggedProject = path;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(PROJECT_DRAG, path);
  });
  summary.addEventListener("dragend", () => { draggedProject = null; });
}

/** Let a sidebar agent row be dragged onto another agent (its new parent), a heading (independent), or another project's heading (fork). */
function agentDragSource(row, agent) {
  row.draggable = true;
  row.addEventListener("dragstart", (event) => {
    draggedAgent = agent;
    event.dataTransfer.effectAllowed = "copyMove";
    event.dataTransfer.setData(AGENT_DRAG, agent.id); // its own type only: the composer ignores it
    if (parentOfDragged()) row.closest(".sidebar-section")?.classList.add("agent-dragging");
  });
  row.addEventListener("dragend", () => {
    draggedAgent = null;
    document.querySelector(".agent-dragging")?.classList.remove("agent-dragging");
  });
  acceptAgentDrop(row, () => {
    const parent = parentChoices(state.sessions.agents, draggedAgent).find((item) => sameAgent(item, agent));
    return parent && ["agent.parent", [draggedAgent, parent]];
  }, () => canWorkIn(agent, draggedProject) ? ["agent.folder", [agent, draggedProject]] : undefined);
}

/**
 * Build one sidebar agent row (with recursive children).
 * @param {object} a - agent entry from the sessions packet (`{ id, name, state, children?, … }`).
 * @param {number} depth - tree depth, drives the `--tree-depth` indent.
 * @returns {HTMLElement} the `<li>`.
 */
function sessionAgent(a, depth) {
  const item = el("li", "session-tree");
  item.style.setProperty("--tree-depth", String(depth));
  const row = el("div", "session-row" + (a.active || sameAgent(a, state.agent) ? " active" : ""));
  const agentState = a.busy ? "working" : a.state ?? "idle";
  agentDragSource(row, a);
  const dot = el("i", "agent-dot " + agentState);
  dot.setAttribute("aria-hidden", "true");
  const select = button("session-item", null, () => emit("server", { type: "session.switch", ...agentRef(a) }), { title: a.description || agentDisplayName(a, state) });
  const text = el("span", "session-item-text");
  // Rows nest under their project heading (or a single project's list), so the bare name suffices,
  // except for a child working for another project's agent.
  const visiting = depth > 0 && a.parentProject && a.parentProject !== a.project;
  // Badges belong to the select button: beside it they squeeze it to nothing and swallow clicks.
  const line = el("span", "session-item-line");
  line.append(el("span", "session-item-meta", [a.folder ? `works in ${agentFolderLabel(a, state.projects)}` : null, a.model ? a.model : null, a.logged ? "saved" : "unlogged"].filter(Boolean).join(" · ")));
  text.append(el("span", "session-item-name", visiting ? agentDisplayName(a, state) : a.name || a.id), line);
  select.append(dot, text);
  const status = el("span", "agent-status " + agentState);
  status.setAttribute("aria-label", `Status: ${agentState}`);
  status.append(agentState === "working" ? statusWord("working") : document.createTextNode(agentState === "idle" ? "" : agentState));
  if (a.waitingForUser) {
    const warning = el("span", "response-warning", " ⚠️");
    warning.setAttribute("aria-hidden", "true");
    status.append(warning);
    status.setAttribute("aria-label", `Status: ${agentState}, waiting for your response`);
  }
  const fork = button("row-action", null, () => emit("server", { type: "session.fork", ...agentRef(a) }), { title: `Fork ${agentDisplayName(a, state)}'s session`, icon: "⑂" });
  const rename = button("row-action", null, () => emit("agent.rename", a), { title: `Rename ${agentDisplayName(a, state)}`, icon: "✎" });
  const close = button("row-action session-close", null, () => { if (!a.busy || confirm(`${agentDisplayName(a, state)} is working. Close it anyway?`)) emit("server", { type: "session.close", ...agentRef(a) }); }, { title: `Close ${agentDisplayName(a, state)}`, icon: "×" });
  line.append(status);
  const children = a.children ?? [];
  const teamWorking = children.some((child) => agentTreeSome(child, (agent) => agent.busy || agent.state === "working"));
  const teamWaiting = children.some((child) => agentTreeSome(child, (agent) => agent.waitingForUser));
  if (teamWorking || teamWaiting) {
    const team = el("span", "agent-status agent-team");
    const label = [teamWorking ? "Child agents working" : "", teamWaiting ? "A child agent is waiting for your response" : ""].filter(Boolean).join("; ");
    team.setAttribute("aria-label", label);
    team.title = label;
    team.append(teamWorking ? statusWord("Team") : document.createTextNode("Team"));
    if (teamWaiting) {
      const warning = el("span", "response-warning", " ⚠️");
      warning.setAttribute("aria-hidden", "true");
      team.append(warning);
    }
    line.append(team);
  }
  row.append(select, fork, rename, close);
  item.append(row);
  if (children.length) {
    const list = el("ul", "session-children");
    const key = agentKey(a);
    const toggle = button("agent-disclosure disclosure-chevron", null, () => {
      if (state.agentChildrenCollapsed.has(key)) state.agentChildrenCollapsed.delete(key);
      else state.agentChildrenCollapsed.add(key);
      reflectDisclosure();
    });
    toggle.append(disclosureIcon());
    function reflectDisclosure() {
      const expanded = !state.agentChildrenCollapsed.has(key);
      list.hidden = !expanded;
      toggle.setAttribute("aria-expanded", String(expanded));
      const label = `${expanded ? "Collapse" : "Expand"} children of ${agentDisplayName(a, state)}`;
      toggle.setAttribute("aria-label", label);
      toggle.title = label;
    }
    reflectDisclosure();
    row.prepend(toggle);
    list.append(...children.map((child) => sessionAgent(child, depth + 1)));
    item.append(list);
  }
  return item;
}



/* ------------------------------------------------------------ tool data */
/** Show the viewed agent's sticky tool messages, including its current notes. */
function updateToolData() {
  const toggle = document.querySelector("#tool-data-toggle");
  const details = document.querySelector("#tool-data-details");
  if (!toggle || !details) return;
  const messages = state.toolMessages.filter((item) => typeof item?.text === "string" && item.text.length);
  toggle.hidden = messages.length === 0;
  if (!messages.length) state.toolDataExpanded = false;
  toggle.textContent = `Tool data (${messages.length})`;
  toggle.setAttribute("aria-label", `Tool data, ${messages.length} ${messages.length === 1 ? "source" : "sources"}`);
  toggle.title = `${state.toolDataExpanded ? "Hide" : "Show"} tool data`;
  toggle.setAttribute("aria-expanded", String(state.toolDataExpanded));
  toggle.setAttribute("aria-controls", "tool-data-details");
  details.hidden = !state.toolDataExpanded;
  const signature = JSON.stringify(messages);
  if (state.toolDataExpanded && details.dataset.signature !== signature) {
    details.replaceChildren(...messages.map(({ name, text }) => {
      const section = el("section", "tool-data-section");
      section.append(el("h3", "tool-data-name", name), markdownNode("div", "md tool-data-text", text));
      return section;
    }));
    details.dataset.signature = signature;
  } else if (!state.toolDataExpanded) {
    details.replaceChildren();
    details.dataset.signature = "";
  }
}

/* ------------------------------------------------------------ usage meter */
// Cache display lines by popover node, not Agent or wire object identity.
const usageDetailsRendered = new WeakMap();

/**
 * Compact number for the meter: 12.3M / 10k / 9.9k / 999.
 * @param {number} n
 * @returns {string}
 */
const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n));
/**
 * Repaint the context-only meter and its expandable full usage details.
 * Plan quotas and provider metadata belong in the popover, not the toolbar.
 * @returns {void}
 */
function updateUsage() {
  const node = document.querySelector("#usage-status");
  if (!node) return;
  const used = Number(state.usage.used ?? 0);
  const available = Number(state.usage.available ?? 0);
  const percent = available > 0 ? Math.min(100, Math.round((used / available) * 100)) : null;
  node.replaceChildren();
  const ring = el("span", "meter-ring");
  ring.style.setProperty("--pct", String(percent ?? 0));
  ring.classList.toggle("high", (percent ?? 0) >= 80);
  node.append(ring, el("span", "meter-text", `${compact(used)}${available ? `/${compact(available)}` : ""}`));
  const details = document.querySelector("#usage-details");
  if (details) {
    details.hidden = !state.usageExpanded;
    if (state.usageExpanded) {
      const { used: contextUsed, available: contextTotal, approximate, plan, ...usage } = state.usage;
      const context = { used: contextUsed, total: contextTotal || null, approximate };
      const lines = usageDetailLines({ ...usage, context }, plan);
      const signature = lines.join("\n");
      if (usageDetailsRendered.get(details) !== signature) {
        details.replaceChildren(...lines.map((line) => el("div", "usage-detail-line", line)));
        usageDetailsRendered.set(details, signature);
      }
    } else {
      details.replaceChildren();
      usageDetailsRendered.delete(details);
    }
  }
  node.title = `${state.usageExpanded ? "Hide" : "Show"} usage details`;
  node.setAttribute("aria-expanded", String(state.usageExpanded));
  node.setAttribute("aria-controls", "usage-details");
  node.setAttribute("aria-label", `Context ${percent === null ? used : `${percent}%`} used; ${state.usageExpanded ? "hide" : "show"} usage details`);
}

/**
 * Reflect the viewed agent's busy state on the composer (working animation).
 * @returns {void}
 */
function updateComposerActivity() {
  shellRefs.composerEl?.classList.toggle("working", state.agent?.state === "working" || state.agent?.busy === true);
}

/**
 * Repaint the queued-messages strip above the composer.
 * @returns {void}
 */
function renderComposerQueue() {
  const node = document.querySelector("#composer-queue");
  if (!node) return;
  node.replaceChildren();
  if (!state.queuedMessages.length) return;
  const text = state.queuedMessages.length === 1 ? "1 queued" : `${state.queuedMessages.length} queued`;
  node.append(el("span", "queue-label", text), el("span", "composer-queue-preview", state.queuedMessages.join(" · ")));
  node.append(button("composer-unqueue", "Edit", () => emit("server", { type: "chat.unqueue" }), { title: "Remove queued messages and put them back in the editor (Alt+Shift+↑)" }));
}

/**
 * Flatten the sessions agent tree (depth-first) into a list.
 * @returns {object[]}
 */
function agentList() {
  return state.sessions.agents.flatMap(agentTree);
}

/**
 * Switch to the previous/next agent in the flattened list (wraps).
 * @param {number} direction - +1 next, -1 previous.
 * @returns {void}
 */
function navigateAgent(direction) {
  const agents = agentList();
  const currentIndex = agents.findIndex((item) => sameAgent(item, state.agent));
  if (agents.length < 2 || currentIndex < 0) return;
  emit("server", { type: "session.switch", ...agentRef(agents[(currentIndex + direction + agents.length) % agents.length]) });
}

/**
 * Switch to the viewed agent's parent, when it has one.
 * @returns {void}
 */
function navigateParentAgent() {
  const parent = parentOf(state.sessions.agents, state.agent);
  if (parent) emit("server", { type: "session.switch", ...agentRef(parent) });
}

function installKeys() {
  document.addEventListener("pointerdown", (event) => {
    if (state.usageExpanded && !event.target?.closest?.(".usage-anchor")) emit("usage.dismiss");
    if (state.toolDataExpanded && !event.target?.closest?.(".tool-data-anchor")) emit("toolData.dismiss");
  }, true);
  document.addEventListener("wheel", (event) => {
    if (state.usageExpanded && !event.target?.closest?.("#usage-details")) emit("usage.dismiss");
    if (state.toolDataExpanded && !event.target?.closest?.("#tool-data-details")) emit("toolData.dismiss");
  }, { passive: true, capture: true });
  document.addEventListener("keydown", (event) => {
  if (state.usageExpanded && (event.key === "Escape" || (!event.target?.closest?.("#usage-details") && !(event.target?.id === "usage-status" && ["Enter", " ", "Tab"].includes(event.key))))) {
    emit("usage.dismiss");
    if (event.key === "Escape") {
      event.preventDefault();
      if (event.target?.closest?.("#usage-details")) document.querySelector("#usage-status")?.focus();
      return;
    }
  }
  if (state.toolDataExpanded && (event.key === "Escape" || (!event.target?.closest?.("#tool-data-details") && !(event.target?.id === "tool-data-toggle" && ["Enter", " ", "Tab"].includes(event.key))))) {
    emit("toolData.dismiss");
    if (event.key === "Escape") {
      event.preventDefault();
      if (event.target?.closest?.("#tool-data-details")) document.querySelector("#tool-data-toggle")?.focus();
      return;
    }
  }
  const mod = event.metaKey || event.ctrlKey;
  const dialogOpen = Boolean(document.querySelector("dialog[open]"));
  if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") { event.preventDefault(); if (document.querySelector("#palette")) document.querySelector("#palette").close(); else emit("palette.open"); return; }
  // Ctrl+O toggles the block viewer like the TUI's ^O (⇧⌘O / Ctrl+Shift+O also opens it).
  if (event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "o") { event.preventDefault(); if (document.querySelector("#context-viewer")) emit("viewer.close"); else emit("viewer.open"); return; }
  if (mod && event.shiftKey && event.key.toLowerCase() === "o") { event.preventDefault(); emit("viewer.open"); return; }
  if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") { event.preventDefault(); setSidebar(!state.sidebarOpen); return; }
  if (event.altKey && event.shiftKey && !mod && event.key === "ArrowUp" && state.queuedMessages.length) { event.preventDefault(); emit("server", { type: "chat.unqueue" }); return; }
  if (event.key === "Escape" && !dialogOpen && !emit("composer.acOpen") && !document.querySelector(".popup-menu")) {
    if (state.agent?.state === "working" || state.agent?.busy === true) { event.preventDefault(); emit("server", { type: "chat.cancel" }); toast("Stopping…"); }
    return;
  }
  if (event.altKey && event.ctrlKey && !event.shiftKey && !event.metaKey && (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "ArrowUp")) {
    event.preventDefault();
    if (document.querySelector("#settings-panel")) return; // its controls act on the agent shown there
    if (event.key === "ArrowUp") navigateParentAgent();
    else navigateAgent(event.key === "ArrowRight" ? 1 : -1);
    return;
  }
  // Typing anywhere outside a field lands in the composer.
  if (!dialogOpen && !mod && !event.altKey && event.key.length === 1 && event.key !== " " && document.querySelector("form.composer textarea") && (!document.activeElement || document.activeElement === document.body) && window.getSelection()?.isCollapsed !== false) document.querySelector("form.composer textarea").focus();
  });
}

/** Refresh conversation resources without rebuilding agent or file navigation. */
export function updateResources() {
  if (state.sidebarOpen && (sidebarMode === "links" || sidebarMode === "media")) updateSidebar();
}

let emit = () => {};
export function mount(root, { emit: dispatch }) { shellRefs.app = root; emit = dispatch; }
export { el, button, relativeTime, shortId, statusWord, brandWordmark, buildShell, setSidebar, applyShell, render, buildHeader, aggregateAgentState, updateHeader, projectMenuItems, buildSidebar, agentAddItems, updateSidebar, recentList, sessionAgent, compact, updateUsage, updateToolData, updateComposerActivity, renderComposerQueue, agentList, navigateAgent, navigateParentAgent, installKeys };

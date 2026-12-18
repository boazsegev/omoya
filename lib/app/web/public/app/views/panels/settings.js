/** settings.js — The Settings dialog: tabbed pages over agent controls, saved options, endpoints, projects and the app. */
import { state } from "../../state.js";
import { el, button } from "../../dom.js";
import { selectedTheme } from "../../theme-service.js";
import { snapshotsEqual } from "../../logic/equal.js";
import { SETTINGS_TABS } from "../../logic/settings-tabs.js";
import { agentDisplayName, agentFolderLabel, agentKey, viewProjects } from "../../logic/agents.js";
import { openDialog, openFolderPicker, openLogin, openModelPicker, openParentPicker, projectActions } from "./panels.js";

let emit = () => {};

/* ---------------------------------------------------------- dialog state */
/** The page shown; survives repaints and reopening. */
let selectedTab = SETTINGS_TABS[0].id;
/** Unsaved field text by field identity: a repaint must never lose typing. */
const drafts = new Map();
/** Saves waiting for a pause in typing, by field identity: `{timer, save}`. */
const autosaves = new Map();
/** The pause in typing that saves an autosaved field, in milliseconds. */
const AUTOSAVE_DELAY = 500;
/** Endpoints whose advanced / per-model blocks the user expanded. */
const openDetails = new Set();
/** Updaters that patch the painted option rows without a repaint. */
let syncs = [];
/** A repaint is due but was held back by an edit or a press in progress. */
let stale = false;
let pressed = null;
/** Saves a field left by a press, once that press has finished. */
let afterPress = null;
/** Removing a focused field may blur it; that is not the user leaving it. */
let painting = false;
/** The agent and session the painted controls act on. */
let painted = null;
/** Project owning the transient edits and painted save controls. */
let paintedProject;
/** Numbers for save requests (their answers carry them back) and for element ids. */
let requests = 0;
let serial = 0;

const bodyNode = () => document.querySelector("#settings-panel .panel-body");
const closeSettings = () => document.querySelector("#settings-panel")?.close();
const server = (packet) => emit("server", packet);
const currentProject = () => state.agent?.project ?? null;

/* -------------------------------------------------------------- controls */
const section = (page, title, hint) => {
  const node = el("section", "settings-section");
  node.append(el("h3", null, title));
  if (hint) node.append(el("p", "muted small", hint));
  page.append(node);
  return node;
};
const row = (label, control, hint, hintId) => {
  const node = el("div", "settings-row");
  const text = el("div", "settings-label");
  text.append(el("span", null, label));
  if (hint) { const note = el("small", "muted", hint); if (hintId) note.id = hintId; text.append(note); }
  node.append(text, control);
  return node;
};
/** A closed-by-default block; its open state survives repaints. */
const details = (id, summary) => {
  const node = el("details", "settings-details");
  node.open = openDetails.has(id);
  node.addEventListener("toggle", () => { if (node.open) openDetails.add(id); else openDetails.delete(id); });
  node.append(el("summary", "muted small", summary));
  return node;
};

/**
 * One choice out of a few. Arrow keys move focus only: picking may reach the
 * server, so it takes a click, Space or Enter.
 * @param {string} label - group name for assistive technology.
 * @param {Array<[string, *]>} options - `[text, value]` pairs.
 * @param {(value: *) => void} onPick
 * @param {boolean} [disabled=false]
 * @returns {{group: HTMLElement, select: (value: *) => void}} `select` marks the current value.
 */
function choice(label, options, onPick, disabled = false) {
  const group = el("div", "segmented");
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", label);
  let selected;
  const segments = options.map(([text, value]) => {
    const node = button("segment", text, () => {
      if (value === selected) return;
      selected = value;
      onPick(value);
    });
    node.setAttribute("role", "radio");
    node.disabled = disabled;
    group.append(node);
    return { node, value };
  });
  group.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const at = segments.findIndex(({ node }) => node === document.activeElement);
    if (!step || at < 0) return;
    event.preventDefault();
    segments[(at + step + segments.length) % segments.length].node.focus();
  });
  const select = (current) => {
    selected = current;
    const known = segments.some(({ value }) => value === current);
    segments.forEach(({ node, value }, index) => {
      node.className = `segment${value === current ? " active" : ""}`;
      node.setAttribute("aria-checked", String(value === current));
      node.tabIndex = value === current || !known && index === 0 ? 0 : -1;
    });
  };
  return { group, select };
}
const segmented = (label, options, value, onPick, disabled) => {
  const { group, select } = choice(label, options, onPick, disabled);
  select(value);
  return group;
};

/** A one-line name field with a submit button; unchanged or blank text is not sent.
 * Sent text stays a draft until the saved text matches it, so a refusal never loses it. */
function textForm({ key, label, saved, action, onSave }) {
  const form = el("form", "inline-form");
  const input = el("input");
  if (drafts.get(key) === saved) drafts.delete(key);
  input.value = drafts.get(key) ?? saved;
  input.addEventListener("input", () => { if (input.value === saved) drafts.delete(key); else drafts.set(key, input.value); });
  input.setAttribute("aria-label", label);
  form.append(input, button("chip", action, null, { type: "submit" }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (text === saved || !text) return;
    drafts.set(key, text);
    onSave(text);
  });
  return form;
}

/* --------------------------------------------------------- number fields */
const round = (number) => Number(number.toPrecision(12));
/** How a stored number appears in a field, by option kind. */
const UNITS = {
  fraction: { text: "%", show: (value) => String(round(value * 100)), read: (number) => round(number / 100) },
  duration: { text: "seconds", show: (value) => String(round(value / 1000)), read: (number) => Math.round(number * 1000) },
  integer: { text: "", show: String, read: (number) => number },
};
/** Parse typed text for a `{kind, min, max}` spec.
 * @returns {number|null} the stored value; null when it is not a number in range.
 */
function numberRead(text, { kind = "integer", min = 0, max = Infinity }) {
  const plain = kind === "integer" ? text.replace(/[\s,_]/g, "") : text.trim();
  if (!(kind === "integer" ? /^\d+$/ : /^(?:\d+(?:\.\d*)?|\.\d+)$/).test(plain)) return null;
  const value = UNITS[kind].read(Number(plain));
  return value >= min && value <= max && (kind === "fraction" || Number.isSafeInteger(value)) ? value : null;
}
function numberError({ kind = "integer", min = 0, max = Infinity }, unit) {
  const { show } = UNITS[kind];
  const range = max >= Number.MAX_SAFE_INTEGER ? `${show(min)} or more` : `from ${show(min)} to ${show(max)}`;
  return `Enter a ${unit === "%" ? "percentage" : `${kind === "integer" ? "whole " : ""}number${unit ? ` of ${unit}` : ""}`}, ${range}.`;
}

/* ---------------------------------------------------------- saved fields */
const SOURCES = {
  run: { badge: "This run only" },
  project: { badge: "Set by this project", reset: "Remove the value from this project's settings" },
  user: { badge: "Personal setting", reset: "Remove the value from your user settings; this affects all your projects" },
};
const STATUS = { applying: "Applying…", saved: "Saved" };
const optionOf = (key) => state.settings.options?.[key] ?? {};
/** Send an edit and show its fields as pending until the answer with its id arrives. */
function commit(keys, packet) {
  if (paintedProject === currentProject()) request(keys, packet); // hello may precede the batched repaint
}
/** Send an edit whose packet names its own target, so it stays valid whatever is viewed. */
function request(keys, packet) {
  if (keys.every((key) => state.optionStatus[key]?.state === "applying" && snapshotsEqual(state.optionStatus[key].packet, packet))) return;
  const id = ++requests;
  state.optionStatus = { ...state.optionStatus, ...Object.fromEntries(keys.map((key) => [key, { id, state: "applying", draft: drafts.get(key), packet }])) };
  server({ ...packet, id });
  syncOptions();
}
/** Drop the shown outcome of an earlier edit: its field changed again. */
function forget(key) {
  if (!state.optionStatus[key] || state.optionStatus[key].state === "applying") return;
  const { [key]: _settled, ...rest } = state.optionStatus;
  state.optionStatus = rest;
  syncOptions();
}
const optionsSet = (change) => {
  const changed = Object.fromEntries(Object.entries(change).filter(([key, value]) => {
    const pending = state.optionStatus[key];
    return value !== optionOf(key).value || pending?.state === "applying" && pending.packet?.change?.[key] !== value;
  }));
  if (Object.keys(changed).length) commit(Object.keys(changed), { type: "settings.set", change: changed });
};
/** The line below a control: where an option's value is stored, reset, and the outcome of the last edit.
 * `target` finds the control that takes the focus when a used Reset goes away. */
function saveLine(key, label, target) {
  const node = el("div", "option-meta");
  const badge = el("span", "option-source");
  const reset = button("link-button", "Reset", () => {
    if (state.optionStatus[key]?.state === "applying") return; // a second click must not remove the next source
    drafts.delete(key);
    commit([key], { type: "settings.reset", key, source: optionOf(key).source });
  });
  reset.setAttribute("aria-label", `Reset ${label}`);
  const status = el("span", "option-status");
  status.setAttribute("role", "status");
  const note = el("small", "option-note");
  node.append(badge, reset, status, note);
  syncs.push(() => {
    const { source, value } = optionOf(key);
    badge.textContent = SOURCES[source]?.badge ?? "";
    const hint = SOURCES[source]?.reset;
    if (!hint && document.activeElement === reset) target?.()?.focus();
    reset.hidden = !hint;
    reset.title = hint ?? "";
    const outcome = state.optionStatus[key];
    status.className = `option-status${outcome?.state === "error" ? " failed" : ""}`;
    status.textContent = outcome?.state === "error" ? `Could not save: ${outcome.error}` : STATUS[outcome?.state] ?? "";
    note.textContent = value === null ? "The settings file holds an invalid value." : "";
  });
  return node;
}
const optionControl = (control, line) => { const node = el("div", "option-control"); node.append(control, line); return node; };

/**
 * A one-line text field that saves by itself: after a pause in typing, on Enter, and when left.
 * Its text is never rewritten under the caret; a refused save keeps it, with the reason below.
 * @param {object} view
 * @param {string} view.key - draft and outcome identity.
 * @param {string} view.label - accessible name.
 * @param {string} view.placeholder
 * @param {number} view.maxLength
 * @param {() => string} view.saved - the stored text.
 * @param {(text: string) => object} view.packet - the edit to send; it must name its own target.
 * @returns {HTMLElement}
 */
function autosaveField({ key, label, placeholder, maxLength, saved, packet }) {
  const input = el("input");
  input.type = "text"; input.autocomplete = "off"; input.placeholder = placeholder; input.maxLength = maxLength;
  input.setAttribute("aria-label", label);
  const save = () => {
    clearTimeout(autosaves.get(key)?.timer);
    autosaves.delete(key);
    if (!drafts.has(key)) return;
    const text = drafts.get(key).trim();
    const outcome = state.optionStatus[key];
    if (text === saved() && outcome?.state !== "applying") {
      drafts.delete(key);
      return;
    }
    request([key], packet(text));
  };
  input.addEventListener("input", () => {
    // Keep even text equal to the stored one: an earlier save may still be on its way.
    drafts.set(key, input.value);
    forget(key);
    clearTimeout(autosaves.get(key)?.timer);
    autosaves.set(key, { save, timer: setTimeout(save, AUTOSAVE_DELAY) });
  });
  input.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.isComposing) save(); });
  input.addEventListener("blur", () => {
    // Text already sent is not sent again; a refused one waits for new typing or Enter.
    if (!painting && drafts.has(key) && state.optionStatus[key]?.draft !== drafts.get(key)) save();
  });
  syncs.push(() => {
    const outcome = state.optionStatus[key];
    if (outcome?.state === "saved" && drafts.get(key) === outcome.draft) drafts.delete(key);
    if (document.activeElement !== input) input.value = drafts.get(key) ?? saved();
  });
  return optionControl(input, saveLine(key, label, () => input));
}

/** An on/off option shown as two named segments. */
function toggleRow(key, label, options, hint) {
  const { group, select } = choice(label, options, (value) => optionsSet({ [key]: value }));
  syncs.push(() => select(optionOf(key).value ?? true));
  return row(label, optionControl(group, saveLine(key, label, () => [...group.children].find((node) => node.tabIndex === 0))), hint);
}

/**
 * A number field: input, unit, optional presets, and the save line.
 * Enter or leaving the row saves; Escape restores the stored value.
 * @param {string} key - draft and outcome identity.
 * @param {string} label
 * @param {object} view
 * @param {() => {kind?: string, min?: number, max?: number}} view.spec - accepted numbers.
 * @param {() => *} view.value - stored value; anything but a number shows as blank.
 * @param {(value: number|null) => void} view.save - sends the edit; null (blank) only with `placeholder`.
 * @param {string} [view.name] - accessible name when `label` alone is ambiguous.
 * @param {string} [view.hint]
 * @param {string} [view.unit] - unit for plain counts; percentages and durations bring their own.
 * @param {string} [view.placeholder] - what blank means; without it a number is required.
 * @param {Array<[number, string]>} [view.presets] - `[stored value, text]` shortcuts, never the only choices.
 * @returns {HTMLElement}
 */
function numberRow(key, label, { spec, value, save, name = label, hint, unit, placeholder, presets }) {
  const project = currentProject();
  const kind = () => UNITS[spec().kind ?? "integer"];
  const unitText = () => unit ?? kind().text;
  const saved = () => typeof value() === "number" ? kind().show(value()) : "";
  const id = `setting-${++serial}`;
  const form = el("form", "option-form");
  const input = el("input");
  input.type = "text"; input.inputMode = "decimal"; input.enterKeyHint = "done"; input.autocomplete = "off";
  if (placeholder) input.placeholder = placeholder;
  input.setAttribute("aria-label", name);
  input.setAttribute("aria-describedby", `${id}-unit ${id}-error${hint ? ` ${id}-hint` : ""}`);
  const unitNode = el("span", "option-unit muted");
  unitNode.id = `${id}-unit`;
  const error = el("small", "field-error");
  error.id = `${id}-error`;
  error.setAttribute("role", "alert");
  const invalid = (text) => { error.textContent = text; input.setAttribute("aria-invalid", String(text !== "")); };
  /** @returns {number|null|undefined} the typed value; undefined after showing why it is refused. */
  const check = () => {
    const blank = placeholder && input.value.trim() === "";
    const number = blank ? null : numberRead(input.value, spec()) ?? undefined;
    invalid(number === undefined ? numberError(spec(), unitText()) + (placeholder ? ` Blank means ${placeholder}.` : "") : "");
    return number;
  };
  const submit = () => {
    if (project !== currentProject()) return;
    const number = check();
    if (number !== undefined && (number !== value() || state.optionStatus[key]?.state === "applying")) save(number);
  };
  input.addEventListener("input", () => {
    invalid("");
    if (input.value === saved() && state.optionStatus[key]?.state !== "applying") drafts.delete(key); else drafts.set(key, input.value);
    forget(key);
  });
  form.addEventListener("submit", (event) => { event.preventDefault(); submit(); });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !drafts.has(key)) return;
    event.preventDefault(); // the first Escape drops the edit, the next one closes the dialog
    drafts.delete(key);
    input.value = saved();
    invalid("");
    forget(key);
  });
  /** Save an edit that was not sent yet; a refused one waits for new typing or Enter. */
  const leave = () => { if (drafts.has(key) && state.optionStatus[key]?.draft !== drafts.get(key)) submit(); };
  form.append(input, unitNode);
  if (presets) {
    const select = el("select");
    select.setAttribute("aria-label", `${label} presets`);
    for (const [preset, text] of [["", "Presets…"], ...presets]) { const option = el("option", null, text); option.value = String(preset); select.append(option); }
    select.addEventListener("change", () => {
      if (select.value === "") return;
      input.value = kind().show(Number(select.value));
      drafts.set(key, input.value);
      select.value = "";
      submit();
    });
    form.append(select);
  }
  form.append(error);
  if (drafts.has(key)) { input.value = drafts.get(key); check(); } else invalid(""); // a repaint keeps refused text and its reason
  syncs.push(() => {
    const outcome = state.optionStatus[key];
    // Only the text that was saved stops being a draft; newer typing stays.
    if (outcome?.state === "saved" && drafts.get(key) === outcome.draft) drafts.delete(key);
    const text = drafts.get(key) ?? saved();
    if (input.value !== text) { input.value = text; invalid(""); }
    unitNode.textContent = unitText();
  });
  const control = optionControl(form, saveLine(key, label, () => input));
  control.addEventListener("focusout", (event) => {
    // Presets and Reset belong to the row; switching windows keeps the field focused.
    if (painting || event.relatedTarget && control.contains(event.relatedTarget) || event.target === document.activeElement) return;
    // Saving may move the layout under a press and swallow its click, and that click may discard this edit.
    if (pressed) afterPress = leave; else leave();
  });
  return row(label, control, hint, `${id}-hint`);
}
/** A number row over one Env option. */
const optionRow = (key, label, view) => numberRow(key, label, { ...view, spec: () => optionOf(key), value: () => optionOf(key).value, save: (value) => optionsSet({ [key]: value }) });

/**
 * Patch the painted options (values, sources, outcomes) in place.
 * @returns {void}
 */
function syncOptions() { for (const sync of syncs) sync(); }

/* ----------------------------------------------------------------- pages */
/**
 * The exit control's label: a requested exit turns into Crash now,
 * and a supervised app (restarts) restarts instead of exiting.
 * @returns {string} Button label.
 */
function appExitLabel() {
  return state.settings.exitRequested ? "Crash now" : state.settings.restarts ? "Restart app" : "Exit app";
}

/** A rename field. A draft that became the current name was saved: under its old name it must not return. */
function renameForm(kind, project, current, label, onSave) {
  const prefix = `${kind}:${project}:`;
  for (const [key, text] of drafts) if (key.startsWith(prefix) && text === current) drafts.delete(key);
  return textForm({ key: prefix + current, label, saved: current, action: "Rename", onSave });
}

function agentPage(page) {
  const { settings } = state;
  // Controls keep the agent they were painted for, whatever is viewed when they are used.
  const { id: agentId = "", project, session: sessionId } = state.agent ?? {};
  const home = project ? { project } : {};
  const agent = section(page, "Agent", "Applies to the agent you are viewing.");
  agent.append(row("Name", renameForm("agent", project, agentId, "Agent name",
    (name) => server({ type: "agent.rename", agentId, ...home, name })), "Shown in the sidebar and to linked agents"));
  agent.append(row("Model", button("chip wide-chip", settings.endpoint ? `${settings.endpoint}/${settings.model}` : "Choose…", () => openModelPicker(), { icon: "◇" })));
  const { parentId, parentProject } = state.agent ?? {};
  const parentLabel = parentId ? agentDisplayName({ id: parentId, project: parentProject }, state) : "None (independent)";
  agent.append(row("Parent", button("chip wide-chip", parentLabel, () => openParentPicker(state.agent), { icon: "↳" }), "Replies are also sent to the parent, which can message this agent; its own children move with it"));
  // Other projects are reachable from a multi-project view; a changed folder can be undone anywhere.
  if (state.agent && (state.agent.folder || viewProjects(state).length > 1)) {
    agent.append(row("Works in", button("chip wide-chip", agentFolderLabel(state.agent, state.projects) ?? "Its own project", () => openFolderPicker(state.agent), { icon: "▣" }),
      "Where it writes files. In another project it can still read its own, and keeps its own settings and session"));
  }
  const thinking = el("select");
  thinking.setAttribute("aria-label", "Thinking level");
  for (const level of state.prefs.thinkingLevels) { const option = el("option", null, level === "default" ? "default (provider)" : level); option.value = level; option.selected = level === settings.thinking; thinking.append(option); }
  thinking.addEventListener("change", () => server({ type: "agent.thinking", level: thinking.value }));
  agent.append(row("Thinking", thinking));
  agent.append(row("Tool access", segmented("Tool access", [["Read/write", false], ["Read-only", true]], settings.safe, (on) => server({ type: "agent.can.write", on: !on })), "Read-only runs only safe tools; the published tool list stays unchanged"));
  const permission = [["Allow", true], ["Deny", false], ["Ask", null]];
  agent.append(row("Allow to delegate", segmented("Allow to delegate", settings.worker ? permission.slice(0, 2) : permission, settings.can.delegate, (value) => server({ type: "agent.can.delegate", value })),
    settings.worker ? "Whether this linked (child) agent may create helper agents of its own" : "Whether this agent may spawn helper agents"));
  agent.append(row("Allow group request", segmented("Allow group request", permission, settings.can.request, (value) => server({ type: "agent.can.request", value }), settings.worker),
    settings.worker ? "Linked (child) agents cannot send requests to other agents; project resource reads remain available" : "Whether this agent may send requests to other agents; project resource reads need no request permission"));

  const session = section(page, "Session", settings.sessionSave === true ? `Saved as “${sessionId}”.` : "Unlogged — nothing is written to disk.");
  if (sessionId) session.append(row("Name", renameForm("session", project, sessionId, "Session name",
    (name) => server({ type: "session.rename", id: sessionId, ...home, name })), "Renames the session file"));
  session.append(row("Logging", segmented("Session logging", [["On", true], ["Off", false]], settings.sessionSave === true, (on) => server({ type: "context.save", on })), "On writes the whole conversation; off keeps it in memory only"));
  const folder = el("code", "settings-path");
  syncs.push(() => { folder.textContent = state.envSettings.sessions ?? ""; });
  session.append(row("Folder", folder, "Where sessions are saved; change it with “sessions” in a settings file"));
  const buttons = el("div", "button-row");
  buttons.append(
    button("chip", "Fork", () => server({ type: "session.fork" }), { icon: "⑂" }),
    button("chip", "Compact", () => server({ type: "chat.submit", text: "/context-compact" }), { icon: "⇲" }),
    button("chip danger", "Clear session", () => { if (confirm("Clear every message in this session and restart it?")) server({ type: "session.clear" }); }, { icon: "⌫" }),
  );
  session.append(buttons);
}

const folded = [["Collapsed", true], ["Expanded", false]];
function appearancePage(page) {
  const theme = section(page, "Theme", "Shared with the terminal UI.");
  theme.append(row("Theme", button("chip wide-chip", selectedTheme(), () => emit("themes.open"), { icon: "◐" })));
  const chat = section(page, "Conversation", "Every card can still be opened or closed on its own.");
  chat.append(
    toggleRow("web.collapse.thinking", "Thinking", folded, "How thinking blocks first appear"),
    toggleRow("web.collapse.tools", "Tool calls", folded, "How tool cards first appear; failed calls always open"),
  );
  section(page, "Composer").append(toggleRow("web.autocomplete", "Suggestions", [["On", true], ["Off", false]], "Offer commands, prompts and arguments while typing"));
}

const SHARED = "Saved values apply to all your projects, except those marked “Set by this project”.";
const RUNNING = "Running agents keep their limits until you select their model again.";
function contextPage(page) {
  const compaction = section(page, "Auto-compaction", `Summarizes a long conversation so it keeps fitting the model. The first limit reached starts it. ${SHARED} ${RUNNING}`);
  const compacts = () => optionOf("context.autocompact").value !== 0 || optionOf("context.autocompactMax").value !== 0;
  const auto = choice("Automatic compaction", [["On", true], ["Off", false]], (on) => {
    if (on === compacts()) return; // On again must not replace custom limits
    drafts.delete("context.autocompact"); drafts.delete("context.autocompactMax");
    optionsSet(on ? { "context.autocompact": 0.4, "context.autocompactMax": 200000 } : { "context.autocompact": 0, "context.autocompactMax": 0 });
  });
  syncs.push(() => auto.select(compacts()));
  compaction.append(
    row("Automatic compaction", auto.group, "Turning it on sets 40% and 200,000 tokens; off sets both limits to 0"),
    optionRow("context.autocompact", "Window threshold", { hint: "Share of the model's window; needs a known window size. 0 turns this limit off",
      presets: [[0, "Off"], ...[20, 30, 40, 50, 60, 70, 80, 90].map((percent) => [percent / 100, `${percent}%`])] }),
    optionRow("context.autocompactMax", "Token limit", { unit: "tokens", hint: "Works for every model. 0 turns this limit off",
      presets: [[0, "Off"], ...[50000, 100000, 200000, 500000, 1000000].map((tokens) => [tokens, `${tokens.toLocaleString()} tokens`])] }),
  );
  const guard = section(page, "Runaway guard", `Stops a run that fills too much of the model's window. Compaction does not reset these limits. ${RUNNING}`);
  guard.append(
    optionRow("context.turn", "One run", { hint: "Most of the window a single run may add" }),
    optionRow("context.cap", "Whole conversation", { hint: "Most of the window that may be in use; leave room to compact" }),
  );
}

function toolsPage(page) {
  const tools = section(page, "Tool calls", `${SHARED} ${RUNNING}`);
  tools.append(
    optionRow("tools.timeout", "Per tool call", { hint: "Time limit when the agent does not ask for another" }),
    optionRow("tools.timeoutLimit", "Longest allowed", { hint: "The most time an agent may ask for" }),
    optionRow("tools.concurrency", "Parallel reads", { unit: "calls", hint: "Read-only calls that run at the same time" }),
  );
  const web = section(page, "Web search and fetch");
  const advanced = details("tools:web", "Advanced: request rate");
  advanced.append(
    optionRow("web.limit.calls", "Requests", { unit: "requests", hint: "Most web requests in one period, shared by search and fetch" }),
    optionRow("web.limit.windowMs", "Period", { hint: "Length of that period" }),
  );
  web.append(advanced);
}

/** A number row over one limit of an endpoint (or `endpoint/model`); blank inherits. */
function policyRow(selector, policy, label, { read, ...view }) {
  const key = `policy:${selector}:${policy}`;
  return numberRow(key, label, { ...view, name: `${view.name} for ${selector}`,
    value: () => { const value = read()?.[policy]; return value === false ? 0 : value; },
    save: (value) => commit([key], { type: "endpoint.policy", selector, change: { [policy]: value } }) });
}
const maxActiveRow = (selector, label, read, hint) => policyRow(selector, "maxActive", label, { read, hint, name: "Max active", unit: "agents",
  spec: () => ({ kind: "integer", min: 0 }), placeholder: read()?.effective === undefined ? "inherit" : `inherit (${read().effective})` });

function endpointRow(name, endpoint, policy) {
  const item = el("li", "endpoint-row");
  const head = el("div", "endpoint-head");
  const text = el("div", "endpoint-text");
  const count = endpoint.models.length;
  const status = policy?.disabled ? "disabled — hidden, refuses requests" : endpoint.loginRequired ? "sign-in required" : `${count} model${count === 1 ? "" : "s"}${name === state.settings.endpoint ? " · in use" : ""}`;
  text.append(el("strong", null, name), el("small", "muted", status));
  if (endpoint.listError && !policy?.disabled) text.append(el("small", "muted", `Model list may be outdated: ${endpoint.listError}`));
  head.append(text);
  if (policy) head.append(segmented(`${name} endpoint`, [["Enabled", false], ["Disabled", true]], policy.disabled === true, (disabled) => commit([`policy:${name}:disabled`], { type: "endpoint.policy", selector: name, change: { disabled } })));
  if (endpoint.loginRequired) head.append(button("chip", "Sign in", () => openLogin(name)));
  if (state.endpoints.removable.includes(name)) head.append(button("chip danger", "Sign out", () => { if (confirm(`Remove endpoint "${name}" (its settings and stored credentials)?`)) server({ type: "endpoint.logout", name }); }));
  item.append(head);
  if (!policy) return item;
  item.append(saveLine(`policy:${name}:disabled`, `${name} endpoint`));
  const advanced = details(`endpoint:${name}`, "Limits");
  const live = () => state.endpoints.policies.find((entry) => entry.name === name);
  advanced.append(
    maxActiveRow(name, "Max active", live, "Agents running at once, per model; 0 excludes this endpoint"),
    policyRow(name, "timeout", "Request timeout", { read: live, name: "Request timeout", spec: () => ({ kind: "duration", min: 1, max: 86400000 }), placeholder: "provider default", hint: "Longest a single model request may take" }),
  );
  if (policy.models.length) {
    advanced.append(el("h4", null, `Max active per model (${policy.models.length})`));
    for (const model of [...policy.models].sort((a, b) => a.id.localeCompare(b.id))) advanced.append(maxActiveRow(`${name}/${model.id}`, model.id, () => live()?.models.find((entry) => entry.id === model.id)));
  }
  item.append(advanced);
  return item;
}

function modelsPage(page) {
  const endpoints = section(page, "Endpoints", "Model providers this machine can reach. Sign-ins and endpoint settings are shared with the terminal UI.");
  const list = el("ul", "endpoint-list");
  // Policies list every endpoint (disabled ones too); the published list adds sign-in state.
  const policies = new Map(state.endpoints.policies.map((policy) => [policy.name, policy]));
  const names = [...new Set([...state.endpoints.endpoints.map((endpoint) => endpoint.name), ...policies.keys()])].sort((a, b) => a.localeCompare(b));
  for (const name of names) list.append(endpointRow(name, state.endpoints.endpoints.find((item) => item.name === name) ?? { name, models: [] }, policies.get(name)));
  if (!names.length) list.append(el("li", "muted", "No endpoints configured yet."));
  endpoints.append(list, button("primary-button", "Sign in / add endpoint", () => openLogin(), { icon: "＋" }));

  const requests = section(page, "All endpoints", SHARED);
  requests.append(
    optionRow("maxActive", "Max active", { unit: "agents", hint: "Agents running at once per model, unless the endpoint or model sets its own" }),
    optionRow("retry.attempts", "Attempts", { unit: "tries", hint: "Tries for a failed model request, the first included" }),
  );
  const advanced = details("models:retry", "Advanced: retry delays");
  advanced.append(
    optionRow("retry.base", "First delay", { hint: "Wait before the first retry; each further wait doubles" }),
    optionRow("retry.max", "Longest delay", { hint: "Waits never grow beyond this" }),
  );
  requests.append(advanced);
}

const MCP_STATES = { idle: "ready; connects on first use", connecting: "connecting…", connected: "connected", "needs-sign-in": "sign-in required", failed: "connection failed; retries on next use", invalid: "invalid configuration" };
function mcpRow({ name, state: status }) {
  const config = state.envSettings.mcp?.[name] ?? {};
  const item = el("li", "endpoint-row mcp-row");
  const head = el("div", "endpoint-head");
  const text = el("div", "endpoint-text");
  text.append(el("strong", null, name), el("small", "muted", MCP_STATES[status] ?? status));
  // Arguments and URL queries may hold secrets: name the program or address only.
  const target = config.command ?? config.url?.split(/[?#]/)[0];
  if (target) text.append(el("code", "settings-path", target));
  head.append(text);
  if (status === "needs-sign-in" || config.oauth && status === "idle") {
    const signIn = button("chip", "Sign in", () => emit("mcp.login", name));
    signIn.setAttribute("aria-label", `Sign in to ${name}`);
    head.append(signIn);
  }
  if (state.canManageProjects) {
    const remove = button("chip danger", "Remove", () => {
      if (confirm(`Remove MCP server "${name}" from your settings? Agents in all your projects lose its tools.`)) commit([`mcp-remove:${name}`], { type: "mcp.remove", name });
    });
    remove.setAttribute("aria-label", `Remove ${name}`);
    head.append(remove);
  }
  item.append(head, saveLine(`mcp-remove:${name}`, name));
  return item;
}

const MCP_BLANK = Object.freeze({ kind: "url", name: "", url: "", oauth: false, command: "", args: "" });
/** The unsaved new server: every edit makes a new object, so a save clears only what it sent. */
let mcpDraft = MCP_BLANK;
let mcpSent = null;
function mcpForm() {
  const project = currentProject();
  const key = "mcp:add";
  const form = el("form", "login-form");
  const edit = (change) => { mcpDraft = { ...mcpDraft, ...change }; forget(key); };
  const field = (label, name, hint, { tag = "input", required = true, placeholder = "" } = {}) => {
    const wrap = el("label", "field");
    const input = el(tag);
    input.value = mcpDraft[name]; input.required = required; input.placeholder = placeholder;
    input.autocomplete = "off"; input.spellcheck = false; input.setAttribute("autocapitalize", "off");
    input.addEventListener("input", () => edit({ [name]: input.value }));
    wrap.append(el("span", null, label), input, el("small", "muted", hint));
    return wrap;
  };
  const target = el("div", "login-form");
  const { group, select } = choice("Server type", [["Web address", "url"], ["Local command", "command"]], (kind) => { edit({ kind }); paint(); });
  const paint = () => {
    select(mcpDraft.kind);
    if (mcpDraft.kind === "command") {
      const args = field("Arguments", "args", "One per line, without quotes", { tag: "textarea", required: false });
      target.replaceChildren(field("Command", "command", "Runs on this computer with your permissions, outside the agents' sandbox", { placeholder: "npx" }), args);
      return;
    }
    const signIn = el("label", "check-field");
    const box = el("input");
    box.type = "checkbox"; box.checked = mcpDraft.oauth;
    box.addEventListener("change", () => edit({ oauth: box.checked }));
    signIn.append(box, el("span", null, "Uses browser sign-in (OAuth)"));
    target.replaceChildren(field("Address", "url", "https, or http on this computer", { placeholder: "https://example.com/mcp" }), signIn);
  };
  paint();
  form.append(field("Name", "name", "Letters, digits, - and _; agents see it", { placeholder: "docs" }), group, target);
  const submit = button("primary-button", "Add server", null, { type: "submit", icon: "＋" });
  form.append(submit, saveLine(key, "new MCP server"));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (project !== currentProject() || state.optionStatus[key]?.state === "applying") return;
    const { kind, name, url, oauth, command, args } = mcpSent = mcpDraft;
    commit([key], { type: "mcp.add", name: name.trim(), ...(kind === "url" ? { url: url.trim(), oauth }
      : { command: command.trim(), args: args.split("\n").map((arg) => arg.trim()).filter(Boolean) }) });
  });
  syncs.push(() => {
    if (state.optionStatus[key]?.state !== "saved" || mcpDraft !== mcpSent) return;
    mcpDraft = { ...MCP_BLANK, kind: mcpDraft.kind };
    // Leaving the field lets the held-back repaint show the new server.
    if (form.contains(document.activeElement)) submit.focus();
    form.querySelector("input").value = "";
    paint();
  });
  return form;
}

function mcpPage(page) {
  const mcp = section(page, "MCP servers", "Extra tools for agents, from other programs and services. Saved for all your projects.");
  const servers = el("ul", "endpoint-list");
  for (const server of state.endpoints.mcp ?? []) servers.append(mcpRow(server));
  if (!state.endpoints.mcp?.length) servers.append(el("li", "muted", "No MCP servers yet."));
  mcp.append(servers);
  const add = section(page, "Add a server", "Agents in this project can use it from their next request; other open projects after a restart. Headers, keys and other options go under “mcp” in a settings file.");
  if (state.canManageProjects) add.append(mcpForm());
  else add.append(el("p", "muted small", "Adding and removing servers is available to local connections only."));
}

function projectsPage(page) {
  const projects = section(page, "Projects", state.canManageProjects
    ? "Folders this web app serves. Pinned projects are served every time the web app starts; ＋ adds one to a group (pinning it); × stops serving one. Descriptions save as you type."
    : "Folders this web app serves.");
  const list = el("ul", "project-list");
  for (const project of state.projects) {
    const item = el("li", "project-row" + (project.current ? " current" : ""));
    const text = el("div", "project-text");
    text.append(el("strong", null, `${project.name}${project.current ? " (this view)" : ""}`), el("code", "project-path", project.path));
    if (project.groups?.length) {
      const groups = el("span", "project-groups");
      for (const group of project.groups) groups.append(el("span", "project-group", group));
      text.append(groups);
    }
    const { path } = project;
    if (state.canManageProjects) text.append(autosaveField({ key: `project:${path}`, label: `Description for ${project.name}`, placeholder: "Add a description…", maxLength: 2048,
      saved: () => state.projects.find((entry) => entry.path === path)?.description ?? "",
      packet: (description) => ({ type: "project.description", path, description }) }));
    else if (project.description) text.append(el("small", "muted", project.description));
    item.append(text);
    if (state.canManageProjects) item.append(...projectActions(project));
    list.append(item);
  }
  if (!state.projects.length) list.append(el("li", "muted", "No projects are listed yet."));
  projects.append(list);
}

function appPage(page) {
  const restarts = state.settings.restarts === true;
  const exit = section(page, restarts ? "App restart" : "App exit", restarts
    ? "One minute after the last request completion, restart if all agents are idle; the supervisor relaunches the app in a fresh process. Crash now stops owned child processes and immediately aborts the app — it restarts as well — and unsaved changes may be lost."
    : "One minute after the last request completion, exit if all agents are idle. Crash now stops owned child processes and immediately aborts the app; unsaved changes may be lost.");
  if (state.canManageProjects) exit.append(button("chip danger app-exit-button", appExitLabel(), () => { closeSettings(); server({ type: "app.exit" }); }));
  else exit.append(el("p", "muted small", "App exit is available to local connections only."));
  const sessions = section(page, "Saved sessions", "Deleting sessions cannot be undone. You are asked to confirm first.");
  const buttons = el("div", "button-row");
  const remove = (label, text) => button("chip danger", label, () => { closeSettings(); server({ type: "chat.submit", text }); }, { icon: "⚠" });
  buttons.append(remove("Delete project sessions…", "/session-delete-project!"), remove("Delete all sessions…", "/session-delete-all!"));
  sessions.append(buttons);
}

const PAGES = { agent: agentPage, appearance: appearancePage, context: contextPage, tools: toolsPage, models: modelsPage, mcp: mcpPage, projects: projectsPage, app: appPage };

/* ---------------------------------------------------------------- dialog */
/** Tabs and their pages. Every page is painted; only the selected one shows. */
function tabbed(body) {
  const tabs = el("div", "settings-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Settings pages");
  tabs.setAttribute("aria-orientation", matchMedia("(max-width: 40rem)").matches ? "horizontal" : "vertical");
  const pages = el("div", "settings-pages");
  const entries = SETTINGS_TABS.map(({ id, label }) => {
    const tab = button("settings-tab", label, () => show(id));
    tab.id = `settings-tab-${id}`;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", `settings-page-${id}`);
    const page = el("div", "settings-page");
    page.id = `settings-page-${id}`;
    page.setAttribute("role", "tabpanel");
    page.setAttribute("aria-labelledby", tab.id);
    PAGES[id](page);
    return { id, tab, page };
  });
  const mark = () => {
    for (const { id, tab, page } of entries) {
      tab.setAttribute("aria-selected", String(id === selectedTab));
      tab.tabIndex = id === selectedTab ? 0 : -1;
      page.hidden = id !== selectedTab;
    }
  };
  const show = (id) => {
    selectedTab = id;
    mark();
    const { tab } = entries.find((entry) => entry.id === id);
    tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    tab.focus?.({ preventScroll: true });
    body.scrollTop = 0; // last: revealing the tab may scroll the body too
  };
  tabs.addEventListener("keydown", (event) => {
    const at = entries.findIndex(({ id }) => id === selectedTab);
    const last = entries.length - 1;
    const next = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    show(entries[(next + entries.length) % entries.length].id);
  });
  mark();
  tabs.append(...entries.map(({ tab }) => tab));
  pages.append(...entries.map(({ page }) => page));
  body.append(tabs, pages);
}

/** Find a control again after a repaint: same kind and name, same turn among its namesakes. */
const CONTROLS = "button, input, select, textarea, summary";
const nameOf = (node) => `${node.tagName} ${node.getAttribute("aria-label") ?? node.textContent}`;
const namesakes = (body, name) => [...body.querySelectorAll(CONTROLS)].filter((node) => nameOf(node) === name);

/** Discard transient edits at a project boundary or when reopening the dialog; autosaved text is sent first. */
function resetEdits() {
  for (const { save } of [...autosaves.values()]) save();
  drafts.clear();
  mcpDraft = MCP_BLANK;
  mcpSent = null;
  stale = false;
  pressed = null;
  afterPress = null;
}

/**
 * Open the settings dialog.
 * @param {string} [tab] - page id from SETTINGS_TABS; omitted keeps the last one used.
 * @returns {void}
 */
function openSettings(tab) {
  if (Object.hasOwn(PAGES, tab ?? "")) selectedTab = tab;
  resetEdits();
  painted = null;
  paintedProject = currentProject();
  state.optionStatus = {};
  openDialog({ id: "settings-panel", title: "Settings", wide: true });
  renderSettingsBody();
  document.querySelector(`#settings-tab-${selectedTab}`)?.focus();
  server({ type: "endpoint.list" }); // MCP and sign-in states move without a settings change
}

/**
 * Repaint the open settings dialog. While the user edits a field or holds a
 * press, only the option rows update; the repaint follows when they finish.
 * @returns {void}
 */
function renderSettingsBody() {
  const body = bodyNode();
  if (!body) return;
  const project = currentProject();
  if (paintedProject !== project) resetEdits();
  paintedProject = project;
  const focused = body.contains(document.activeElement) ? document.activeElement : null;
  const viewed = `${agentKey(state.agent)}\n${state.agent?.session}`;
  // Another agent's controls must never wait behind an edit.
  if (viewed === painted && body.childElementCount && (pressed || focused && /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName))) {
    stale = true;
    syncOptions();
    const exit = body.querySelector(".app-exit-button");
    if (exit) exit.textContent = appExitLabel();
    return;
  }
  stale = false;
  painted = viewed;
  const name = focused && nameOf(focused);
  const turn = focused ? namesakes(body, name).indexOf(focused) : -1;
  const scroll = body.scrollTop;
  syncs = [];
  painting = true;
  body.replaceChildren();
  painting = false;
  tabbed(body);
  syncOptions();
  body.scrollTop = scroll;
  if (turn >= 0) (namesakes(body, name)[turn] ?? body.querySelector(`#settings-tab-${selectedTab}`))?.focus({ preventScroll: true });
}

export { openSettings, renderSettingsBody, syncOptions };

export function mount(_root, { emit: dispatch }) {
  emit = dispatch;
  const inside = (event) => event.target.closest?.("#settings-panel .panel-body");
  const catchUp = () => { if (stale) renderSettingsBody(); };
  // Focus may move to another field of this dialog; look once it has settled.
  document.addEventListener?.("focusout", (event) => { if (inside(event)) queueMicrotask(catchUp); });
  // A repaint between press and release would replace the pressed button and swallow its click.
  document.addEventListener?.("pointerdown", (event) => { if (inside(event)) pressed = { project: currentProject() }; }, true);
  for (const type of ["pointerup", "pointercancel"]) document.addEventListener?.(type, () => {
    const press = pressed;
    if (press) setTimeout(() => {
      if (pressed !== press) return; // a boundary reset or newer press owns the dialog now
      pressed = null;
      const save = afterPress;
      afterPress = null;
      if (press.project === currentProject()) save?.();
      catchUp();
    }, 0);
  }, true);
}

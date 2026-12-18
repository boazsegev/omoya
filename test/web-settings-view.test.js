// The browser's Settings dialog: tabs, option rows, drafts, held-back repaints and packet handling.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { session } from "../lib/app/web/public/app/orchestrators/session.js";
import { endpoints } from "../lib/app/web/public/app/orchestrators/endpoints.js";
import { SETTINGS_TABS } from "../lib/app/web/public/app/logic/settings-tabs.js";

/** Just enough DOM: a tree, listeners, focus and the few selectors the view uses. */
function node(tag, text = "") {
  return {
    tagName: tag.toUpperCase(), ownText: text, className: "", children: [], listeners: {}, style: {}, dataset: {}, attributes: {}, hidden: false, value: "", scrollTop: 0,
    get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(""); },
    set textContent(value) { this.ownText = value; this.children = []; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = [...children]; },
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); },
    setAttribute(key, value) { this.attributes[key] = String(value); },
    getAttribute(key) { return this.attributes[key] ?? null; },
    removeAttribute(key) { delete this.attributes[key]; },
    contains(other) { return walk(this).includes(other); },
    querySelectorAll(selector) { return walk(this).slice(1).filter((entry) => selector.split(", ").some((part) => matches(entry, part))); },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
    closest() { return body.contains(this) ? body : null; },
    focus() { globalThis.document.activeElement = this; },
    fire(type, event = {}) { for (const handler of this.listeners[type] ?? []) handler({ target: this, preventDefault() {}, ...event }); },
    get childElementCount() { return this.children.length; },
  };
}
const walk = (entry) => [entry, ...entry.children.flatMap(walk)];
const matches = (entry, part) => part[0] === "#" ? entry.id === part.slice(1) : part[0] === "." ? entry.className.split(" ").includes(part.slice(1)) : entry.tagName === part.toUpperCase();

const saved = Object.fromEntries(["document", "matchMedia"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
let body = node("div"), state, view, defaults;
const events = [];
const listeners = {};
const documentFire = async (type, target) => { for (const handler of listeners[type] ?? []) handler({ target }); await new Promise((resolve) => setTimeout(resolve, 2)); };

beforeAll(async () => {
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.document = {
    activeElement: null,
    querySelector: (selector) => selector === "#settings-panel .panel-body" ? body : null,
    createElement: (tag) => node(tag), createTextNode: (value) => node("text", value),
    addEventListener: (type, handler) => { (listeners[type] ??= []).push(handler); },
  };
  ({ state } = await import("../lib/app/web/public/app/state.js"));
  view = await import("../lib/app/web/public/app/views/panels/settings.js");
  defaults = { ...state };
  view.mount(null, { emit: (channel, packet) => events.push([channel, packet]) });
});
afterAll(() => {
  Object.assign(state, defaults);
  view.mount(null, { emit() {} });
  for (const [name, descriptor] of Object.entries(saved)) if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
});
const OPTIONS = {
  "context.autocompact": { kind: "fraction", min: 0, max: 0.99, value: 0.43, source: "user" },
  "context.autocompactMax": { kind: "integer", min: 0, max: Number.MAX_SAFE_INTEGER, value: 234009, source: "project" },
  "tools.timeout": { kind: "duration", min: 1000, max: 86400000, value: 120000 },
  "context.cap": { kind: "fraction", min: 0.01, max: 1, value: 0.7, source: "run" },
  "context.turn": { kind: "fraction", min: 0.01, max: 1, value: null, source: "user" },
};
beforeEach(() => {
  events.length = 0;
  body = node("div");
  globalThis.document.activeElement = null;
  Object.assign(state, { agent: { id: "a", project: "p", name: "a" }, settings: { ...defaults.settings, options: structuredClone(OPTIONS) }, endpoints: { ...defaults.endpoints }, optionStatus: {} });
  view.renderSettingsBody();
});

const rowOf = (label) => body.querySelectorAll(".settings-row").find((entry) => entry.children[0].children[0].textContent === label);
const field = (label) => rowOf(label).querySelector("input");
const type = (input, value) => { input.value = value; input.focus(); input.fire("input"); };
const submit = (label) => rowOf(label).querySelector("form").fire("submit");
const resetOf = (label) => rowOf(label).querySelector(".link-button");
const lastSet = () => events.at(-1);

test("auto-compaction shows the stored limits, accepts custom ones and keeps presets as shortcuts", () => {
  expect(field("Token limit").value).toBe("234009");
  expect(field("Window threshold").value).toBe("43");
  type(field("Token limit"), "345,678");
  submit("Token limit");
  expect(lastSet()).toEqual(["server", { type: "settings.set", id: expect.any(Number), change: { "context.autocompactMax": 345678 } }]);
  const presets = rowOf("Token limit").querySelector("select");
  presets.value = "50000";
  presets.fire("change");
  expect(field("Token limit").value).toBe("50000");
  expect(lastSet()).toEqual(["server", { type: "settings.set", id: expect.any(Number), change: { "context.autocompactMax": 50000 } }]);
  type(field("Window threshold"), "12.5");
  submit("Window threshold");
  expect(lastSet()).toEqual(["server", { type: "settings.set", id: expect.any(Number), change: { "context.autocompact": 0.125 } }]);
  state.optionStatus = Object.fromEntries(Object.keys(OPTIONS).map((key) => [key, { state: "saved", draft: key.endsWith("Max") ? "50000" : "12.5" }]));
  view.syncOptions();
});

test("choice controls skip repeated selections but allow reverting an in-flight choice", () => {
  const buttons = rowOf("Tool access").querySelectorAll("button");
  buttons[0].fire("click");
  expect(events).toHaveLength(0);
  buttons[1].fire("click");
  buttons[1].fire("click");
  expect(events).toHaveLength(1);
  buttons[0].fire("click");
  expect(events).toHaveLength(2);
});

test("unchanged numeric values and repeated pending submits do not send settings", () => {
  submit("Token limit");
  expect(events).toHaveLength(0);
  type(field("Token limit"), "234,009");
  submit("Token limit");
  expect(events).toHaveLength(0);
  type(field("Token limit"), "345678");
  submit("Token limit");
  submit("Token limit");
  expect(events).toHaveLength(1);
  type(field("Token limit"), "234009");
  submit("Token limit");
  expect(events).toHaveLength(2); // reverting an in-flight edit must still be sent
});

test("a value out of range is refused beside its field and the typing is kept", () => {
  type(field("Token limit"), "-1");
  submit("Token limit");
  expect(events).toHaveLength(0);
  expect(field("Token limit").value).toBe("-1");
  expect(field("Token limit").getAttribute("aria-invalid")).toBe("true");
  expect(rowOf("Token limit").querySelector(".field-error").textContent).toBe("Enter a whole number of tokens, 0 or more.");
  type(field("Token limit"), "234009"); // back to the stored text: no draft, no error
  expect(rowOf("Token limit").querySelector(".field-error").textContent).toBe("");
});

/** Move the focus out of a field, as the browser reports it to the row. */
const leave = (label, relatedTarget = null) => {
  const target = field(label);
  globalThis.document.activeElement = relatedTarget;
  rowOf(label).querySelector(".option-control").fire("focusout", { target, relatedTarget });
};

test("leaving a number field saves its edit once, and only when it changed", () => {
  expect(rowOf("Token limit").querySelectorAll("button").map((entry) => entry.textContent)).toEqual(["Reset"]);
  leave("Token limit");
  expect(events).toHaveLength(0);
  type(field("Token limit"), "7000");
  rowOf("Token limit").querySelector(".option-control").fire("focusout", { target: field("Token limit"), relatedTarget: null }); // another window
  leave("Token limit", resetOf("Token limit"));
  expect(events).toHaveLength(0);
  leave("Token limit");
  expect(lastSet()[1].change).toEqual({ "context.autocompactMax": 7000 });
  leave("Token limit");
  session.packets["settings.result"]({ state, invalidate: () => view.syncOptions() }, { id: lastSet()[1].id, error: "disk full" });
  leave("Token limit"); // a refused edit is not sent again by itself
  expect(events).toHaveLength(1);
  type(field("Token limit"), "nope");
  leave("Token limit");
  expect(events).toHaveLength(1);
  expect(field("Token limit").value).toBe("nope");
  expect(field("Token limit").getAttribute("aria-invalid")).toBe("true");
  type(field("Token limit"), "234009");
});

test("Escape restores the stored number first, then may close the dialog", () => {
  let prevented = 0;
  const escape = () => field("Token limit").fire("keydown", { key: "Escape", preventDefault() { prevented++; } });
  type(field("Token limit"), "7000");
  escape();
  expect(field("Token limit").value).toBe("234009");
  escape();
  expect(prevented).toBe(1);
  leave("Token limit");
  expect(events).toHaveLength(0);
});

test("a press that leaves a field finishes before the save, and Reset discards the edit", async () => {
  type(field("Token limit"), "7000");
  await documentFire("pointerdown", field("Per tool call"));
  leave("Token limit");
  expect(events).toHaveLength(0);
  await documentFire("pointerup", field("Per tool call"));
  expect(lastSet()[1].change).toEqual({ "context.autocompactMax": 7000 });
  state.optionStatus = {};
  events.length = 0;
  type(field("Token limit"), "8000");
  const reset = resetOf("Token limit");
  await documentFire("pointerdown", reset);
  leave("Token limit"); // some browsers do not focus a pressed button
  reset.fire("click");
  await documentFire("pointerup", reset);
  expect(events.map(([, packet]) => packet.type)).toEqual(["settings.reset"]);
});

test("durations are edited in seconds", () => {
  expect(field("Per tool call").value).toBe("120");
  type(field("Per tool call"), "1.5");
  submit("Per tool call");
  expect(lastSet()[1].change).toEqual({ "tools.timeout": 1500 });
  state.optionStatus = { "tools.timeout": { state: "saved", draft: "1.5" } };
  view.syncOptions();
});

test("rows say where a value is stored, and when it is invalid", () => {
  expect(rowOf("Token limit").querySelector(".option-source").textContent).toBe("Set by this project");
  expect(rowOf("Window threshold").querySelector(".option-source").textContent).toBe("Personal setting");
  expect(resetOf("Per tool call").hidden).toBe(true); // nothing stored, nothing to reset
  expect(rowOf("Whole conversation").querySelector(".option-source").textContent).toBe("This run only");
  expect(resetOf("Whole conversation").hidden).toBe(true);
  expect(rowOf("One run").querySelector(".option-note").textContent).toContain("invalid value");
  resetOf("Token limit").fire("click");
  expect(lastSet()).toEqual(["server", { type: "settings.reset", id: expect.any(Number), key: "context.autocompactMax", source: "project" }]);
  const asked = events.length;
  resetOf("Token limit").fire("click"); // still pending: a double click must not reset the source below
  expect(events).toHaveLength(asked);
});

test("saving shows progress, then the outcome; a failure keeps the typed value", () => {
  const status = () => rowOf("Token limit").querySelector(".option-status").textContent;
  const ctx = { state, invalidate: () => view.syncOptions() };
  const answer = (error, id = lastSet()[1].id) => session.packets["settings.result"](ctx, { id, ...(error ? { error } : {}) });
  type(field("Token limit"), "7000");
  submit("Token limit");
  expect(status()).toBe("Applying…");
  answer("disk full");
  expect(status()).toBe("Could not save: disk full");
  expect(field("Token limit").value).toBe("7000");
  submit("Token limit");
  state.settings.options["context.autocompactMax"].value = 7000;
  type(field("Token limit"), "8000"); // newer typing outlives the older answer
  answer();
  expect(field("Token limit").value).toBe("8000");
  type(field("Token limit"), "7000");
  expect(field("Token limit").value).toBe("7000");
});

test("picking the current choice changes nothing, so custom limits survive a click on On", () => {
  const [on, off] = rowOf("Automatic compaction").querySelectorAll(".segment");
  on.fire("click");
  expect(events).toHaveLength(0);
  off.fire("click");
  expect(lastSet()[1].change).toEqual({ "context.autocompact": 0, "context.autocompactMax": 0 });
});

test("an older answer never settles a newer edit of the same field", () => {
  const ctx = { state, invalidate: () => view.syncOptions() };
  type(field("Token limit"), "7000");
  submit("Token limit");
  const first = lastSet()[1].id;
  type(field("Token limit"), "8000");
  submit("Token limit");
  state.settings.options["context.autocompactMax"].value = 7000;
  session.packets["settings.result"](ctx, { id: first });
  expect(field("Token limit").value).toBe("8000");
  expect(rowOf("Token limit").querySelector(".option-status").textContent).toBe("Applying…");
  session.packets["settings.result"](ctx, { id: lastSet()[1].id, error: "disk full" });
  expect(field("Token limit").value).toBe("8000");
  type(field("Token limit"), "7000");
});

test("endpoint limits keep their text until saved and can be blanked to inherit", () => {
  const ctx = { state, invalidate: () => view.syncOptions() };
  state.endpoints = { ...state.endpoints, policies: [{ name: "one", disabled: false, timeout: 5000, models: [] }] };
  view.renderSettingsBody();
  expect(field("Request timeout").value).toBe("5");
  type(field("Request timeout"), "9");
  submit("Request timeout");
  expect(lastSet()).toEqual(["server", { type: "endpoint.policy", id: expect.any(Number), selector: "one", change: { timeout: 9000 } }]);
  globalThis.document.activeElement = null;
  view.renderSettingsBody(); // an unrelated repaint before the answer
  expect(field("Request timeout").value).toBe("9");
  session.packets["settings.result"](ctx, { id: lastSet()[1].id, error: "disk full" });
  expect(rowOf("Request timeout").querySelector(".option-status").textContent).toContain("disk full");
  expect(field("Request timeout").value).toBe("9");
  type(field("Request timeout"), "");
  submit("Request timeout");
  expect(lastSet()[1].change).toEqual({ timeout: null });
  session.packets["settings.result"](ctx, { id: lastSet()[1].id });
});

test("refused text keeps its reason through a repaint, and a refused rename keeps its text", () => {
  type(field("Token limit"), "nope");
  submit("Token limit");
  type(field("Name"), "taken");
  submit("Name");
  globalThis.document.activeElement = null;
  view.renderSettingsBody();
  expect(rowOf("Token limit").querySelector(".field-error").textContent).toContain("whole number of tokens");
  expect(field("Name").value).toBe("taken");
  type(field("Token limit"), "234009");
  type(field("Name"), "a");
});

test("switching agents repaints at once, even while a field of the old agent is edited", () => {
  const before = field("Name");
  type(before, "renamed");
  state.agent = { id: "b", project: "p", name: "b" };
  submit("Name"); // sent before the repaint: still the agent it was painted for
  expect(lastSet()[1]).toMatchObject({ type: "agent.rename", agentId: "a", name: "renamed" });
  view.renderSettingsBody();
  expect(field("Name")).not.toBe(before);
  expect(field("Name").value).toBe("b");
});

test("consecutive renames follow the new name, and an old draft never returns", () => {
  const invalidations = [];
  const ctx = { state, invalidate: (name) => invalidations.push(name) };
  const renamed = (id) => { session.packets.agent(ctx, { type: "agent", agent: { ...state.agent, id, name: id } }); view.renderSettingsBody(); };
  type(field("Name"), "b"); submit("Name"); renamed("b");
  expect(invalidations).toContain("panels");
  type(field("Name"), "a"); submit("Name");
  expect(lastSet()[1]).toEqual({ type: "agent.rename", agentId: "b", project: "p", name: "a" });
  renamed("a");
  expect(field("Name").value).toBe("a");
});

test("a session rename names the session it was painted for", () => {
  state.agent = { ...state.agent, session: "one" };
  view.renderSettingsBody();
  const row = body.querySelectorAll(".settings-row").filter((entry) => entry.children[0].children[0].textContent === "Name")[1];
  state.agent = { ...state.agent, session: "two" };
  row.querySelector("input").value = "renamed";
  row.querySelector("form").fire("submit");
  expect(lastSet()[1]).toEqual({ type: "session.rename", id: "one", project: "p", name: "renamed" });
});

test("one page shows at a time and arrow keys move between tabs", () => {
  const tabs = () => body.querySelectorAll(".settings-tab");
  const shown = () => body.querySelectorAll(".settings-page").filter((page) => !page.hidden).map((page) => page.id);
  const key = (name) => body.querySelector(".settings-tabs").fire("keydown", { key: name });
  expect(tabs().map((tab) => tab.textContent)).toEqual(SETTINGS_TABS.map((tab) => tab.label));
  tabs()[2].fire("click");
  expect(shown()).toEqual(["settings-page-context"]);
  expect(tabs().map((tab) => tab.getAttribute("aria-selected")).indexOf("true")).toBe(2);
  key("ArrowDown");
  expect(shown()).toEqual(["settings-page-tools"]);
  key("End");
  expect(shown()).toEqual(["settings-page-app"]);
  key("ArrowDown"); // wraps
  expect(shown()).toEqual(["settings-page-agent"]);
  expect(globalThis.document.activeElement).toBe(tabs()[0]);
  tabs()[2].fire("click");
  view.renderSettingsBody(); // a repaint keeps the page and the focus
  expect(shown()).toEqual(["settings-page-context"]);
  expect(globalThis.document.activeElement).toBe(tabs()[2]);
});

test("a repaint waits for the edited field, then keeps its unsaved text", async () => {
  const input = field("Token limit");
  type(input, "999");
  state.settings.options["context.autocompact"].value = 0.6;
  view.renderSettingsBody();
  expect(field("Token limit")).toBe(input); // still the same node under the caret
  expect(field("Window threshold").value).toBe("60"); // other rows are patched in place
  globalThis.document.activeElement = null;
  await documentFire("focusout", input);
  expect(field("Token limit")).not.toBe(input);
  expect(field("Token limit").value).toBe("999");
  type(field("Token limit"), "234009");
});

test("a repaint waits for a press to finish, so its click is not lost", async () => {
  const pressed = resetOf("Token limit");
  await documentFire("pointerdown", pressed);
  view.renderSettingsBody();
  expect(resetOf("Token limit")).toBe(pressed);
  await documentFire("pointerup", pressed);
  expect(resetOf("Token limit")).not.toBe(pressed);
});

test("MCP servers keep their status and offer sign-in only when needed", () => {
  const invalidations = [];
  endpoints.packets.endpoints({ state, invalidate: (name) => invalidations.push(name) }, { mcp: [{ name: "docs", state: "needs-sign-in" }, { name: "files", state: "connected" }] });
  expect(invalidations).toContain("panels");
  view.renderSettingsBody();
  const [docs, files] = body.querySelectorAll(".mcp-row");
  expect(docs.textContent).toContain("sign-in required");
  expect(files.querySelectorAll("button").filter((node) => !node.hidden)).toHaveLength(0);
  docs.querySelector("button").fire("click");
  expect(events.at(-1)).toEqual(["mcp.login", "docs"]);
});

test("a new MCP server keeps its text until saved, then the form empties", () => {
  Object.assign(state, { canManageProjects: true, endpoints: { ...state.endpoints, mcp: [] }, envSettings: {} });
  view.renderSettingsBody();
  const form = () => body.querySelectorAll("form").at(-1);
  const input = (index) => form().querySelectorAll("input, textarea")[index];
  form().querySelectorAll(".segment")[1].fire("click");
  type(input(0), "files"); type(input(1), "npx");
  input(2).value = "-y\n some server \n"; input(2).fire("input");
  form().fire("submit");
  const packet = lastSet()[1];
  expect(packet).toEqual({ type: "mcp.add", id: packet.id, name: "files", command: "npx", args: ["-y", "some server"] });
  session.packets["settings.result"]({ state, invalidate() {} }, { id: packet.id, error: "refused" });
  globalThis.document.activeElement = null;
  view.renderSettingsBody();
  expect(form().textContent).toContain("refused");
  expect(input(1).value).toBe("npx");
  form().fire("submit");
  session.packets["settings.result"]({ state, invalidate() {} }, { id: lastSet()[1].id });
  view.syncOptions();
  expect([input(0).value, input(1).value]).toEqual(["", ""]);
  state.canManageProjects = false;
});

test("a project description saves by itself, without a button or moving the caret", async () => {
  const { projects, canManageProjects } = state;
  const ctx = { state, invalidate: () => view.syncOptions() };
  const describe = (description) => { state.projects = [{ name: "demo", path: "/demo", description, pinned: true, groups: [] }, { name: "other", path: "/other", groups: [] }]; };
  const input = () => body.querySelector(".project-row").querySelector("input");
  const status = () => body.querySelector(".project-row").querySelector(".option-status").textContent;
  const packet = (description) => ["server", { type: "project.description", id: expect.any(Number), path: "/demo", description }];
  const blur = () => { globalThis.document.activeElement = null; input().fire("blur"); };
  try {
    state.canManageProjects = true;
    describe("old");
    view.renderSettingsBody();
    expect(input().value).toBe("old");
    expect(body.querySelector(".project-row").textContent).not.toContain("Save");
    blur();
    expect(events).toHaveLength(0);
    type(input(), "old");
    input().fire("keydown", { key: "Enter" });
    expect(events).toHaveLength(0); // an equal-value input notification is not an edit
    type(input(), "new");
    type(input(), "new ");
    expect(events).toHaveLength(0); // still typing
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(events).toEqual([packet("new")]);
    expect(status()).toBe("Applying…");
    input().fire("keydown", { key: "Enter" });
    expect(events).toHaveLength(1); // do not resend an in-flight value
    describe("new");
    view.renderSettingsBody();
    session.packets["settings.result"](ctx, { id: lastSet()[1].id });
    expect(status()).toBe("Saved");
    expect(input().value).toBe("new "); // the next word follows the space
    blur();
    expect(events).toHaveLength(1);
    type(input(), "");
    blur(); // leaving saves at once, and blank clears
    expect(events.slice(1)).toEqual([packet("")]);
    session.packets["settings.result"](ctx, { id: lastSet()[1].id, error: "disk full" });
    expect(status()).toBe("Could not save: disk full");
    expect(input().value).toBe("");
    blur();
    expect(events).toHaveLength(2);
    input().fire("keydown", { key: "Enter" }); // tries again
    expect(events.slice(2)).toEqual([packet("")]);
    type(input(), "last words");
    helloAgent("elsewhere");
    view.renderSettingsBody(); // another project is viewed before the pause ends
    expect(events.slice(3)).toEqual([packet("last words")]);
  } finally {
    Object.assign(state, { projects, canManageProjects });
  }
});

test("an MCP server that supports sign-in offers it before first use", () => {
  Object.assign(state, { endpoints: { ...state.endpoints, mcp: [{ name: "docs", state: "idle" }] }, envSettings: { mcp: { docs: { url: "https://example.com/mcp?key=secret", oauth: {} } } } });
  view.renderSettingsBody();
  const [docs] = body.querySelectorAll(".mcp-row");
  expect(docs.textContent).toContain("https://example.com/mcp");
  expect(docs.textContent).not.toContain("secret");
  expect(docs.querySelectorAll("button").filter((node) => !node.hidden && node.textContent === "Sign in")).toHaveLength(1);
});

test("changed options refresh the open dialog; unrelated plugin settings do not", () => {
  const invalidations = [];
  const ctx = { state: { settings: {}, envSettings: {}, prefs: {}, blocks: [] }, invalidate: (name) => invalidations.push(name) };
  const packet = (plugin, value) => ({ type: "settings", settings: { plugin }, options: { "context.cap": { value } } });
  session.packets.settings(ctx, packet(1, 0.5));
  invalidations.length = 0;
  session.packets.settings(ctx, packet(2, 0.5));
  expect(invalidations).not.toContain("settingsOptions");
  session.packets.settings(ctx, packet(2, 0.6));
  expect(invalidations).toContain("settingsOptions");
});

test("a reconnect drops pending saves whose answer was lost and keeps settled outcomes", () => {
  const ctx = { state: { ...state, agent: null, blocks: [], settings: {}, envSettings: {}, prefs: {}, optionStatus: { a: { state: "applying" }, b: { state: "error", error: "no" } } }, invalidate() {}, showThrottle() {}, setHistory() {}, send() {} };
  session.packets.hello(ctx, { type: "hello", agent: null });
  expect(ctx.state.optionStatus).toEqual({ b: { state: "error", error: "no" } });
});

// Packet invalidations are painted explicitly, just as the browser batches them.
const settingsContext = () => ({ state, invalidate() {}, showThrottle() {}, setHistory() {}, send() {} });
const helloAgent = (project, id = "a") => session.packets.hello(settingsContext(), { type: "hello", agent: { id, project, name: id } });
const receiveTokenLimit = (value) => session.packets.settings(settingsContext(), {
  ...state.settings, type: "settings", settings: state.envSettings,
  options: { ...state.settings.options, "context.autocompactMax": { ...OPTIONS["context.autocompactMax"], value } },
});
const discardNumber = (label) => field(label)?.fire("keydown", { key: "Escape" });
const mcpAddForm = () => body.querySelector("#settings-page-mcp").querySelector("form");
const mcpInputs = () => mcpAddForm().querySelectorAll("input, textarea");
const discardMcp = () => {
  mcpAddForm().querySelectorAll(".segment")[0].fire("click");
  for (const input of mcpInputs()) {
    if (input.type === "checkbox") { input.checked = false; input.fire("change"); }
    else { input.value = ""; input.fire("input"); }
  }
  state.canManageProjects = false;
};

test("hello to another project replaces a numeric draft before the next submit", () => {
  try {
    type(field("Token limit"), "777777");
    helloAgent("other"); // same agent id: the project is the identity boundary
    receiveTokenLimit(123456);
    view.renderSettingsBody(); // project removal can switch while Settings still owns focus
    expect(field("Token limit").value).toBe("123456");
    submit("Token limit");
    expect(events).toHaveLength(0); // initialization is not an edit
    type(field("Token limit"), "123457");
    submit("Token limit");
    expect(lastSet()[1].change).toEqual({ "context.autocompactMax": 123457 });
  } finally {
    discardNumber("Token limit");
  }
});

for (const outcome of ["saved", "error"]) {
  test(`hello to another project drops a ${outcome} save outcome and ignores its late answer`, () => {
    try {
      type(field("Token limit"), "777777");
      submit("Token limit");
      const id = lastSet()[1].id;
      session.packets["settings.result"](settingsContext(), { id, ...(outcome === "error" ? { error: "project A refused" } : {}) });
      expect(state.optionStatus["context.autocompactMax"].state).toBe(outcome);
      helloAgent("other");
      receiveTokenLimit(123456);
      view.renderSettingsBody();
      expect(state.optionStatus).toEqual({});
      expect(rowOf("Token limit").querySelector(".option-status").textContent).toBe("");
      type(field("Token limit"), "654321");
      submit("Token limit");
      session.packets["settings.result"](settingsContext(), { id, error: "late project A answer" });
      view.syncOptions();
      expect(field("Token limit").value).toBe("654321");
      expect(rowOf("Token limit").querySelector(".option-status").textContent).toBe("Applying…");
    } finally {
      discardNumber("Token limit");
    }
  });
}

test("hello within one project retains numeric typing and settled save outcomes", () => {
  try {
    type(field("Token limit"), "777777");
    helloAgent("p", "b");
    receiveTokenLimit(123456);
    view.renderSettingsBody();
    expect(field("Token limit").value).toBe("777777");
    submit("Token limit");
    session.packets["settings.result"](settingsContext(), { id: lastSet()[1].id, error: "disk full" });
    helloAgent("p", "c");
    view.renderSettingsBody();
    expect(field("Token limit").value).toBe("777777");
    expect(rowOf("Token limit").querySelector(".option-status").textContent).toBe("Could not save: disk full");
  } finally {
    discardNumber("Token limit");
  }
});

test("hello to another project discards endpoint and per-model drafts for matching selectors", () => {
  const policies = (timeout, maxActive) => ({ policies: [{ name: "one", timeout, models: [{ id: "fast", maxActive }] }] });
  endpoints.packets.endpoints(settingsContext(), policies(5000, 2));
  view.renderSettingsBody();
  try {
    type(field("Request timeout"), "9");
    type(field("fast"), "7");
    helloAgent("p", "b");
    view.renderSettingsBody();
    expect(field("Request timeout").value).toBe("9");
    expect(field("fast").value).toBe("7");
    helloAgent("other", "b");
    endpoints.packets.endpoints(settingsContext(), policies(13000, 3));
    view.renderSettingsBody();
    expect(field("Request timeout").value).toBe("13");
    expect(field("fast").value).toBe("3");
    submit("Request timeout");
    expect(events).toHaveLength(0);
    type(field("Request timeout"), "14");
    submit("Request timeout");
    expect(lastSet()[1]).toMatchObject({ type: "endpoint.policy", selector: "one", change: { timeout: 14000 } });
  } finally {
    discardNumber("Request timeout");
    discardNumber("fast");
  }
});

test("hello to another project clears every MCP draft field but a same-project switch keeps them", () => {
  state.canManageProjects = true;
  view.renderSettingsBody();
  try {
    mcpAddForm().querySelectorAll(".segment")[1].fire("click");
    type(mcpInputs()[0], "project-a-files");
    type(mcpInputs()[1], "project-a-command");
    type(mcpInputs()[2], "project-a-argument");
    helloAgent("p", "b");
    view.renderSettingsBody();
    expect(mcpInputs().map((input) => input.value)).toEqual(["project-a-files", "project-a-command", "project-a-argument"]);
    mcpAddForm().querySelectorAll(".segment")[0].fire("click");
    type(mcpInputs()[1], "https://example.com/project-a");
    mcpInputs()[2].checked = true;
    mcpInputs()[2].fire("change");
    helloAgent("other", "b");
    view.renderSettingsBody();
    expect(mcpInputs().slice(0, 2).map((input) => input.value)).toEqual(["", ""]);
    expect(mcpInputs()[2].type).toBe("checkbox");
    expect(mcpInputs()[2].checked).toBe(false);
    mcpAddForm().querySelectorAll(".segment")[1].fire("click");
    expect(mcpInputs().map((input) => input.value)).toEqual(["", "", ""]);
  } finally {
    discardMcp();
  }
});

test("an MCP save sent before hello cannot carry its text into another project or clear newer text", () => {
  state.canManageProjects = true;
  view.renderSettingsBody();
  try {
    mcpAddForm().querySelectorAll(".segment")[0].fire("click");
    type(mcpInputs()[0], "project-a-docs");
    type(mcpInputs()[1], "https://example.com/project-a");
    mcpAddForm().fire("submit");
    const id = lastSet()[1].id;
    helloAgent("other");
    view.renderSettingsBody();
    expect(mcpInputs().slice(0, 2).map((input) => input.value)).toEqual(["", ""]);
    type(mcpInputs()[0], "project-b-docs");
    type(mcpInputs()[1], "https://example.com/project-b");
    session.packets["settings.result"](settingsContext(), { id });
    view.syncOptions();
    expect(mcpInputs().slice(0, 2).map((input) => input.value)).toEqual(["project-b-docs", "https://example.com/project-b"]);
    mcpAddForm().fire("submit");
    expect(lastSet()[1]).toMatchObject({ type: "mcp.add", name: "project-b-docs", url: "https://example.com/project-b" });
  } finally {
    discardMcp();
  }
});

test("hello blocks an old numeric form before the project repaint", () => {
  try {
    type(field("Token limit"), "777777");
    helloAgent("other");
    receiveTokenLimit(123456);
    submit("Token limit"); // the old form is still mounted until the batched repaint
    leave("Token limit");
    expect(events).toHaveLength(0);
    view.renderSettingsBody();
    expect(field("Token limit").value).toBe("123456");
  } finally {
    discardNumber("Token limit");
  }
});

test("hello blocks an old MCP form before the project repaint", () => {
  state.canManageProjects = true;
  view.renderSettingsBody();
  try {
    mcpAddForm().querySelectorAll(".segment")[0].fire("click");
    type(mcpInputs()[0], "project-a-docs");
    type(mcpInputs()[1], "https://example.com/project-a");
    helloAgent("other");
    mcpAddForm().fire("submit");
    expect(events).toHaveLength(0);
    view.renderSettingsBody();
    expect(mcpInputs().slice(0, 2).map((input) => input.value)).toEqual(["", ""]);
  } finally {
    discardMcp();
  }
});

for (const project of ["other", "p"]) {
  test(`a queued pointer release before repaint ${project === "p" ? "keeps a same-project save" : "cancels an old-project save"}`, async () => {
    type(field("Token limit"), "777777");
    const target = field("Per tool call");
    await documentFire("pointerdown", target);
    leave("Token limit");
    const released = documentFire("pointerup", target);
    try {
      helloAgent(project, "b");
      receiveTokenLimit(123456);
      await released; // hello -> queued pointer callback -> repaint, in that order
      if (project === "p") {
        expect(events).toHaveLength(1);
        expect(lastSet()[1].change).toEqual({ "context.autocompactMax": 777777 });
      } else expect(events).toHaveLength(0);
      view.renderSettingsBody();
      expect(field("Token limit").value).toBe(project === "p" ? "777777" : "123456");
    } finally {
      discardNumber("Token limit");
      await documentFire("pointerup", target);
    }
  });
}

for (const queuedRelease of [false, true]) {
  test(`hello to another project cancels a deferred save ${queuedRelease ? "after release is queued" : "before release"}`, async () => {
    type(field("Token limit"), "777777");
    const target = field("Per tool call");
    await documentFire("pointerdown", target);
    leave("Token limit");
    expect(events).toHaveLength(0);
    const released = queuedRelease ? documentFire("pointerup", target) : null;
    try {
      helloAgent("other");
      receiveTokenLimit(123456);
      view.renderSettingsBody();
      type(field("Token limit"), "654321"); // the old closure must not save either project's edit
      await (released ?? documentFire("pointerup", target));
      expect(events).toHaveLength(0);
      expect(field("Token limit").value).toBe("654321");
    } finally {
      discardNumber("Token limit");
      await documentFire("pointerup", target);
    }
  });
}

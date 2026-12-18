// Moving agents under a parent through the web server, and by drag and drop in the sidebar.
import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { serve } from "../lib/app/web/server.js";
import { parseClientMessage } from "../lib/app/web/protocol.js";
import { agentTree, parentChoices } from "../lib/app/web/public/app/logic/agents.js";
import Env from "../lib/env.js";
import { testEnv } from "./fakes.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 15));
async function connect(web, path) {
  const socket = new WebSocket(`ws://127.0.0.1:${web.port}${path}`, { headers: { Origin: `http://127.0.0.1:${web.port}`, Host: `127.0.0.1:${web.port}` } });
  const received = [];
  socket.onmessage = (event) => received.push(JSON.parse(event.data));
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const wait = async (match) => {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) { const found = received.findLast(match); if (found) return found; await tick(); }
    throw new Error(`no matching packet among ${received.map((packet) => packet.type).join(", ")}`);
  };
  return { wait, send: (packet) => { received.length = 0; socket.send(JSON.stringify(packet)); }, close: () => socket.close() };
}
const shape = (agents) => agents.map((agent) => agent.children.length ? [agent.id, shape(agent.children)] : agent.id);
const trees = (expected) => (packet) => packet.type === "sessions" && packet.agents && JSON.stringify(shape(packet.agents)) === JSON.stringify(expected);

test("agent.parent validates its fields", () => {
  const parse = (packet) => parseClientMessage(JSON.stringify({ type: "agent.parent", ...packet }));
  expect(parse({ agentId: "a", parentId: null })).toEqual({ type: "agent.parent", agentId: "a", parentId: null });
  expect(parse({ agentId: "a", project: "/p", parentId: "b", parentProject: "/q" })).toEqual({ type: "agent.parent", agentId: "a", project: "/p", parentId: "b", parentProject: "/q" });
  for (const packet of [{ agentId: "a" }, { parentId: "b" }, { agentId: "a", parentId: "b", parentProject: "" }]) expect(() => parse(packet)).toThrow(TypeError);
});

test("agents move under agents of their own or another shown project; each view shows its own projects", async () => {
  const env = await testEnv();
  const web = await serve({ port: 0, env, session: { kind: "anonymous" }, envOptions: { settingsDir: env._settingsDir, settings: { providers: { p: { provider: "test", url: "test://script" } } } } });
  const path = `${env.folder}/second`;
  mkdirSync(path);
  // The server opens an isolated Env for the added project; keep hold of it.
  const { open } = Env;
  let all, second, other;
  Env.open = async function (...args) { other = await open.apply(this, args); return other; };
  try {
    all = await connect(web, "/ws");
    await all.wait((m) => m.type === "hello");
    all.send({ type: "project.add", path });
    await all.wait((m) => m.type === "hello" && m.agent.project === path);
    const [lead] = env.agents();
    const [law] = other.agents();
    lead.name = "lead"; law.name = "law";
    const writer = await env.agentCreate({ name: "writer", contextId: false });
    second = await connect(web, "/second/ws");
    await second.wait((m) => m.type === "hello");

    // Same project, then a child of another project joins below: a mixed tree of three.
    all.send({ type: "agent.parent", agentId: "writer", project: env.folder, parentId: "lead" });
    await all.wait(trees([["lead", ["writer"]], "law"]));
    all.send({ type: "agent.parent", agentId: "law", project: path, parentId: "writer", parentProject: env.folder });
    const mixed = await all.wait(trees([["lead", [["writer", ["law"]]]]]));
    expect(law.parent).toBe(writer);
    expect(mixed.agents.flatMap(agentTree).find((agent) => agent.id === "law")).toMatchObject({ project: path, parentId: "writer", parentProject: env.folder });

    // The second project's own view still lists its agent and may free it, but cannot reach the other project's agents.
    second.send({ type: "session.list" });
    expect((await second.wait(trees(["law"]))).agents[0].parentProject).toBe(env.folder);
    second.send({ type: "agent.parent", agentId: "law", parentId: "lead", parentProject: env.folder });
    expect((await second.wait((m) => m.type === "error")).message).toBe("unknown parent agent");
    expect(law.parent).toBe(writer);
    second.send({ type: "agent.parent", agentId: "law", parentId: null });
    await all.wait(trees([["lead", ["writer"]], "law"]));

    // Refusals reach the view that asked, also through another project.
    all.send({ type: "agent.parent", agentId: "lead", project: env.folder, parentId: "writer" });
    expect((await all.wait((m) => m.type === "error")).message).toContain("already works under");
    all.send({ type: "agent.parent", agentId: "lead", project: env.folder, parentId: "gone", parentProject: path });
    expect((await all.wait((m) => m.type === "error")).message).toBe("unknown parent agent");

    // A worker becoming independent refreshes the settings of whoever views it.
    const worker = await lead.childCreate({ name: "helper", contextId: false });
    all.send({ type: "session.switch", agentId: "helper", project: env.folder });
    expect((await all.wait((m) => m.type === "settings")).worker).toBe(true);
    all.send({ type: "agent.can.delegate", value: true });
    await all.wait((m) => m.type === "settings" && m.can.delegate === true);
    all.send({ type: "agent.parent", agentId: "helper", project: env.folder, parentId: null });
    expect(await all.wait((m) => m.type === "settings" && m.worker === false)).toMatchObject({ can: { delegate: true, request: false } });
    expect(worker.parent).toBeUndefined();
  } finally {
    Env.open = open;
    all?.close(); second?.close();
    await web.stop();
    await env.close();
  }
});

test("session.fork with toProject copies an agent into another shown project and views it there", async () => {
  expect(parseClientMessage(JSON.stringify({ type: "session.fork", agentId: "a", project: "/p", toProject: "/q" }))).toEqual({ type: "session.fork", agentId: "a", project: "/p", toProject: "/q" });
  expect(() => parseClientMessage(JSON.stringify({ type: "session.fork", toProject: "" }))).toThrow(TypeError);
  const env = await testEnv();
  const web = await serve({ port: 0, env, session: { kind: "anonymous" }, envOptions: { settingsDir: env._settingsDir, settings: { providers: { p: { provider: "test", url: "test://script" } } } } });
  const path = `${env.folder}/second`;
  mkdirSync(path);
  const { open } = Env;
  let all, second, other;
  Env.open = async function (...args) { other = await open.apply(this, args); return other; };
  try {
    all = await connect(web, "/ws");
    await all.wait((m) => m.type === "hello");
    all.send({ type: "project.add", path });
    await all.wait((m) => m.type === "hello" && m.agent.project === path);
    const [lead] = env.agents();
    lead.name = "lead";
    lead.context.append({ type: 2, content: [{ type: "text", text: "lesson" }] });

    // The view shows the second project; its fork of the first project's agent lands and opens there.
    all.send({ type: "session.fork", agentId: "lead", project: env.folder, toProject: path });
    const hello = await all.wait((m) => m.type === "hello");
    const copy = other.agents().find((agent) => agent.name === hello.agent.id);
    expect(copy.env).toBe(other);
    expect(copy.folder).toBe(other.folder);
    expect(JSON.stringify(copy.context.messages())).toContain("lesson");
    expect(env.agents()).toEqual([lead]);

    // From the second project's view into the first: the view moves there.
    copy.name = "copy";
    all.send({ type: "session.fork", agentId: "copy", project: path, toProject: env.folder });
    expect((await all.wait((m) => m.type === "hello")).agent.project).toBe(env.folder);
    expect(env.agents()).toHaveLength(2);

    // The first project's agent works in the second one, is shown so, and returns.
    all.send({ type: "agent.folder", agentId: "lead", project: env.folder, path });
    const away = await all.wait((m) => m.type === "sessions" && m.agents?.flatMap(agentTree).some((agent) => agent.id === "lead" && agent.folder));
    expect(away.agents.flatMap(agentTree).find((agent) => agent.id === "lead")).toMatchObject({ project: env.folder, folder: path });
    expect(lead.folder).toBe(path);
    all.send({ type: "agent.folder", agentId: "lead", project: env.folder, path: "/nowhere" });
    expect((await all.wait((m) => m.type === "error")).message).toBe("unknown project");
    // A view of the other project reaches the agent too.
    all.send({ type: "session.switch", agentId: "copy", project: path });
    await all.wait((m) => m.type === "hello" && m.agent.id === "copy");
    all.send({ type: "agent.folder", agentId: "lead", project: env.folder, path: null });
    await all.wait((m) => m.type === "sessions" && m.agents?.flatMap(agentTree).some((agent) => agent.id === "lead" && !agent.folder));
    expect(lead.folder).toBe(env.folder);
    all.send({ type: "session.switch", agentId: "lead", project: env.folder });
    await all.wait((m) => m.type === "hello" && m.agent.id === "lead");

    // A refused fork leaves the view alone, and a single-project view reaches no other project.
    all.send({ type: "session.fork", agentId: "gone", project: path, toProject: path });
    expect((await all.wait((m) => m.type === "error")).message).toBe("unknown agent");
    all.send({ type: "session.list" });
    expect((await all.wait((m) => m.type === "sessions" && m.agents)).agents.flatMap(agentTree).find((agent) => agent.active).project).toBe(env.folder);
    second = await connect(web, "/second/ws");
    await second.wait((m) => m.type === "hello");
    second.send({ type: "session.fork", toProject: env.folder });
    expect((await second.wait((m) => m.type === "error")).message).toBe("unknown project");
    second.send({ type: "agent.folder", agentId: "copy", path: env.folder });
    expect((await second.wait((m) => m.type === "error")).message).toBe("unknown project");
    expect(copy.folder).toBe(other.folder);
    expect(env.agents()).toHaveLength(2);
  } finally {
    Env.open = open;
    all?.close(); second?.close();
    await web.stop();
    await env.close();
  }
});

function node(tag, text = "") {
  const classes = new Set();
  return {
    tagName: tag.toUpperCase(), className: "", textContent: text, children: [], listeners: {}, style: { setProperty() {} }, classes,
    classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name) },
    append(...children) { this.children.push(...children); }, prepend(...children) { this.children.unshift(...children); },
    replaceChildren(...children) { this.children = [...children]; },
    setAttribute() {}, addEventListener(type, listener) { this.listeners[type] = listener; },
    contains() { return false; }, closest() { return null; },
  };
}
const walk = (item) => [item, ...(item.children ?? []).flatMap(walk)];
/** Install browser globals; returns the function restoring the previous ones. */
function browser(globals) {
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  Object.assign(globalThis, globals);
  return () => { for (const [key, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; };
}
const page = (find = () => null) => ({ addEventListener() {}, activeElement: null, querySelector: find,
  createElement: (tag) => node(tag), createElementNS: (_namespace, tag) => node(tag), createTextNode: (text) => node("text", text) });

test("dragging sidebar rows nests agents, headings free them, and invalid targets refuse the drop", async () => {
  const lists = node("div");
  const restore = browser({ matchMedia: () => ({ matches: false }), document: page((selector) => selector === "#sidebar-lists" ? lists : null) });
  const { state } = await import("../lib/app/web/public/app/state.js");
  const { mount, updateSidebar } = await import("../lib/app/web/public/app/views/shell/shell.js");
  const before = { projects: state.projects, sessions: state.sessions, scope: state.scope, agent: state.agent };
  const law = { id: "law", project: "/beta", parentId: "writer", parentProject: "/alpha", children: [] };
  const writer = { id: "writer", project: "/alpha", parentId: "lead", parentProject: "/alpha", children: [law] };
  const lead = { id: "lead", project: "/alpha", parentId: null, parentProject: null, children: [writer] };
  const solo = { id: "solo", project: "/beta", parentId: null, parentProject: null, children: [] };
  const intents = [];
  try {
    state.scope = "all"; state.agent = null;
    state.projects = [{ name: "Alpha", path: "/alpha" }, { name: "Beta", path: "/beta" }, { name: "Gamma", path: "/gamma" }];
    state.sessions = { totals: {}, recent: [], agents: [lead, solo] };
    mount(null, { emit: (type, payload) => intents.push([type, payload]) });
    updateSidebar();
    const row = (name) => walk(lists).find((item) => item.className.split(" ")[0] === "session-row" && walk(item).some((part) => part.className === "session-item-name" && part.textContent === name));
    const heading = (name) => walk(lists).find((item) => item.className === "project-sessions-head" && walk(item).some((part) => part.textContent === name));
    expect(row("law")).toBeUndefined();
    const lawRow = row("Beta/law"); // a guest names its project
    const drag = (from, to) => {
      const data = new Map();
      const dataTransfer = { setData: (type, value) => data.set(type, value), get types() { return [...data.keys()]; } };
      intents.length = 0;
      from.listeners.dragstart({ dataTransfer });
      expect(dataTransfer.types).toEqual([from.className === "project-sessions-head" ? "application/x-omoya-project" : "application/x-omoya-agent"]);
      let accepted = false;
      to.listeners.dragover({ dataTransfer, preventDefault() { accepted = true; } });
      expect(to.classes.has("agent-drop")).toBe(accepted);
      to.listeners.drop({ dataTransfer, preventDefault() {} });
      from.listeners.dragend({});
      expect(to.classes.has("agent-drop")).toBe(false);
      expect(intents.length).toBe(accepted ? 1 : 0);
      return intents[0];
    };
    expect(drag(row("solo"), row("writer"))).toEqual(["agent.parent", [solo, writer]]);
    expect(drag(row("writer"), row("solo"))).toEqual(["agent.parent", [writer, solo]]);
    expect(drag(row("lead"), row("writer"))).toBeUndefined(); // its descendant
    expect(drag(row("lead"), row("lead"))).toBeUndefined();
    expect(drag(lawRow, row("writer"))).toBeUndefined(); // already there
    const agentsHead = walk(lists).find((item) => item.className === "section-head");
    expect(drag(lawRow, agentsHead)).toEqual(["agent.parent", [law, null]]);
    expect(drag(lawRow, heading("Beta"))).toEqual(["agent.parent", [law, null]]);
    // Another project's heading forks a copy, among running agents or saved sessions (which list idle projects too).
    expect(drag(lawRow, heading("Alpha"))).toEqual(["agent.fork", [law, "/alpha"]]);
    expect(drag(row("solo"), heading("Gamma"))).toEqual(["agent.fork", [solo, "/gamma"]]);
    expect(drag(row("solo"), heading("Beta"))).toBeUndefined(); // already independent there
    // A project dropped on an agent becomes its folder; not its current folder, or another heading.
    expect(drag(heading("Beta"), row("lead"))).toEqual(["agent.folder", [lead, "/beta"]]);
    expect(drag(heading("Alpha"), row("lead"))).toBeUndefined();
    expect(drag(heading("Beta"), heading("Alpha"))).toBeUndefined();
    lead.folder = "/beta";
    expect(drag(heading("Beta"), row("lead"))).toBeUndefined();
    expect(drag(heading("Alpha"), row("lead"))).toEqual(["agent.folder", [lead, "/alpha"]]);
    delete lead.folder;
    expect(drag(row("solo"), agentsHead)).toBeUndefined();
    let accepted = false;
    row("writer").listeners.dragover({ dataTransfer: { types: ["Files"] }, preventDefault() { accepted = true; } });
    expect(accepted).toBe(false);
    expect(parentChoices(state.sessions.agents, writer).map((agent) => agent.id)).toEqual(["solo"]);
  } finally {
    Object.assign(state, before);
    mount(null, { emit() {} });
    restore();
  }
});

test("moving an agent sends its new parent; crossing projects asks first", async () => {
  const sent = [], asked = [];
  let answer = false;
  const restore = browser({ matchMedia: () => ({ matches: false }), document: page(), confirm: (text) => { asked.push(text); return answer; } });
  const { state } = await import("../lib/app/web/public/app/state.js");
  const panels = await import("../lib/app/web/public/app/views/panels/panels.js");
  const { projects } = state;
  try {
    state.projects = [{ name: "Alpha", path: "/alpha" }, { name: "Beta", path: "/beta" }];
    panels.mount(null, { emit: (_type, packet) => sent.push(packet) });
    const lead = { id: "lead", project: "/alpha" }, writer = { id: "writer", project: "/alpha" }, law = { id: "law", project: "/beta" };
    panels.moveAgent(writer, lead);
    panels.moveAgent(law, null);
    expect(asked).toEqual([]);
    panels.moveAgent(law, lead);
    expect(asked[0]).toContain("“law” (Beta) under “lead” (Alpha)");
    answer = true;
    panels.moveAgent(law, lead);
    expect(sent).toEqual([
      { type: "agent.parent", agentId: "writer", project: "/alpha", parentId: "lead", parentProject: "/alpha" },
      { type: "agent.parent", agentId: "law", project: "/beta", parentId: null },
      { type: "agent.parent", agentId: "law", project: "/beta", parentId: "lead", parentProject: "/alpha" },
    ]);
    sent.length = asked.length = 0;
    answer = false;
    panels.forkAgent(writer, "/beta");
    expect(asked[0]).toContain("“writer” (Alpha) into Beta");
    expect(sent).toEqual([]);
    answer = true;
    panels.forkAgent(writer, "/beta");
    expect(sent).toEqual([{ type: "session.fork", agentId: "writer", project: "/alpha", toProject: "/beta" }]);
    sent.length = asked.length = 0;
    panels.setAgentFolder(writer, "/beta");
    expect(asked[0]).toContain("“writer” work in Beta");
    panels.setAgentFolder(writer, "/alpha"); // returning home needs no question
    expect(asked).toHaveLength(1);
    expect(sent).toEqual([
      { type: "agent.folder", agentId: "writer", project: "/alpha", path: "/beta" },
      { type: "agent.folder", agentId: "writer", project: "/alpha", path: null },
    ]);
  } finally {
    state.projects = projects;
    panels.mount(null, { emit() {} });
    restore();
  }
});

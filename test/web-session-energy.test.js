import { expect, spyOn, test } from "bun:test";
import Agent from "../lib/agent.js";
import { createWorkspace } from "../lib/app/web/workspace.js";
import { createSavedSessionCache, sessionMatches } from "../lib/app/web/saved-sessions.js";
import { parseClientMessage } from "../lib/app/web/protocol.js";
import { savedSessionPatch } from "../lib/app/web/public/app/logic/sessions.js";
import { session } from "../lib/app/web/public/app/orchestrators/session.js";
import { testEnv } from "./fakes.js";

const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); };

test("saved cache coalesces readers, bounds initial preview work, and retries failures", async () => {
  const limits = [];
  const cache = createSavedSessionCache(async (limit) => { limits.push(limit); return [{ id: "one" }]; });
  await Promise.all([cache.read(), cache.read(), cache.read()]);
  expect(limits).toEqual([11]);
  await cache.read({ all: true });
  await cache.read({ all: true });
  expect(limits).toEqual([11, Infinity]);
  cache.invalidate();
  await cache.read();
  expect(limits).toEqual([11, Infinity, 11]);
  let failures = 0;
  const retry = createSavedSessionCache(async () => { if (failures++ === 0) throw new Error("transient"); return []; });
  await expect(retry.read()).rejects.toThrow("transient");
  expect(await retry.read()).toEqual([]);
});

test("sidebar serves latest ten, searches older named sessions, and never scans on request start or settings", async () => {
  const env = await testEnv();
  const records = Array.from({ length: 24 }, (_, index) => ({ id: `session-${index}`, name: index === 23 ? "Ancient release" : "Recent", preview: "conversation", mtime: 1000 - index }));
  const lookup = spyOn(Agent.Context, "listAsync").mockImplementation(async ({ limit }) => Object.assign(records.slice(0, limit), { total: records.length }));
  const workspace = await createWorkspace({ session: { kind: "anonymous" } }, { env, options: {} });
  const sent = [];
  const ws = { readyState: WebSocket.OPEN, send: (json) => sent.push(JSON.parse(json)) };
  try {
    await workspace.open(ws);
    await settle();
    const initial = sent.findLast((packet) => Array.isArray(packet.recent));
    expect(initial.recent.map((item) => item.id)).toEqual(records.slice(0, 10).map((item) => item.id));
    expect(initial.more[env.folder]).toBe(true);
    expect(initial.totals[env.folder]).toBe(24);
    expect(lookup.mock.calls.map(([options]) => options.limit)).toEqual([11]);
    sent.length = 0;
    const agent = env.agents()[0];
    agent._emit(Agent.EVENT.REQUEST_START, {});
    await workspace.message(ws, JSON.stringify({ type: "agent.thinking", level: "default" }));
    await workspace.message(ws, JSON.stringify({ type: "agent.rename", name: "renamed" }));
    await settle();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(sent.some((packet) => packet.type === "sessions" && packet.agents)).toBe(true);
    expect(sent.some((packet) => Array.isArray(packet.recent))).toBe(false);
    agent._emit(Agent.EVENT.REQUEST_DONE, {});
    await settle();
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(sent.findLast((packet) => Array.isArray(packet.recent)).project).toBe(env.folder);
    await workspace.message(ws, JSON.stringify({ type: "session.list", query: "ANCIENT release" }));
    expect(sent.findLast((packet) => Array.isArray(packet.recent)).recent.map((item) => item.id)).toEqual(["session-23"]);
    expect(lookup.mock.calls.at(-1)[0].limit).toBe(Infinity);
    await workspace.message(ws, JSON.stringify({ type: "session.list", query: "", expanded: [env.folder] }));
    expect(sent.findLast((packet) => Array.isArray(packet.recent)).recent).toHaveLength(24);
    expect(lookup).toHaveBeenCalledTimes(3);
    await workspace.message(ws, JSON.stringify({ type: "session.add", anonymous: true }));
    await settle();
    expect(lookup).toHaveBeenCalledTimes(4);
    records.unshift({ id: "external-new", name: "Saved elsewhere", mtime: 2000 });
    await workspace.message(ws, JSON.stringify({ type: "session.list" }));
    expect(sent.findLast((packet) => Array.isArray(packet.recent)).recent[0].id).toBe("external-new");
    expect(lookup).toHaveBeenCalledTimes(5);
  } finally { workspace.stop(); lookup.mockRestore(); for (const agent of env.agents()) await agent.close(); }
});

test("remote session refresh reads and patches only the affected visible project", async () => {
  const env = await testEnv();
  const calls = [];
  const registry = {
    list: () => [{ path: env.folder, name: "here", current: true, url: "/" }],
    visible: (path) => path === "/other",
    agents: () => [],
    saved: async (_group, _options, project) => { calls.push(project); return [{ project: project ?? env.folder, recent: [], more: false }]; },
  };
  const workspace = await createWorkspace({ session: { kind: "anonymous" } }, { env, options: {} }, registry);
  const sent = [];
  const ws = { data: { multi: true }, readyState: WebSocket.OPEN, send: (json) => sent.push(JSON.parse(json)) };
  try {
    await workspace.open(ws);
    calls.length = 0;
    sent.length = 0;
    workspace.broadcastSessions({ remote: true, project: "/other" });
    await settle();
    expect(calls).toEqual(["/other"]);
    expect(sent.find((packet) => packet.recent)?.project).toBe("/other");
    workspace.broadcastSessions({ remote: true, project: "/hidden" });
    await settle();
    expect(calls).toEqual(["/other"]);
  } finally { workspace.stop(); for (const agent of env.agents()) await agent.close(); }
});

test("browser merges project patches, ignores stale search, and keeps saved rows during agent-only busy updates", () => {
  const current = { agents: [], recent: [{ id: "a", project: "/a" }, { id: "b", project: "/b" }], more: { "/a": true, "/b": false } };
  expect(savedSessionPatch(current, { project: "/a", recent: [], more: { "/a": false }, query: "" }, "")).toEqual({ recent: [{ id: "b", project: "/b" }], more: { "/a": false, "/b": false } });
  expect(savedSessionPatch(current, { recent: [], query: "old" }, "new").recent).toBe(current.recent);
  const ctx = { state: { sessions: current, agent: { id: "live", project: "/a" }, sessionFilter: "" }, invalidate() {} };
  session.packets.sessions(ctx, { agents: [{ id: "live", project: "/a", state: "working" }] });
  expect(ctx.state.sessions.recent).toBe(current.recent);
  expect(ctx.state.agent.busy).toBe(true);
  session.packets.sessions(ctx, { agents: [{ id: "live", project: "/a", state: "idle" }] });
  expect(ctx.state.agent.busy).toBe(false);
});

test("session list validates bounded queries and project expansion; search includes names", () => {
  expect(parseClientMessage(JSON.stringify({ type: "session.list", query: "old", expanded: ["/a"] }))).toEqual({ type: "session.list", query: "old", expanded: ["/a"] });
  expect(() => parseClientMessage(JSON.stringify({ type: "session.list", query: "x".repeat(513) }))).toThrow("invalid query");
  expect(() => parseClientMessage(JSON.stringify({ type: "session.list", expanded: [null] }))).toThrow("invalid project");
  expect(sessionMatches({ id: "old", name: "Release archive" }, "ARCHIVE old")).toBe(true);
});

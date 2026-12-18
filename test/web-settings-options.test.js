// Editable web settings: normalized readouts, sources, validation, saving and the agent's own limits.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Env from "../lib/env.js";
import "../lib/agent.js";
import { createWorkspace } from "../lib/app/web/workspace.js";
import { SETTINGS_OPTIONS, settingsOptions, settingsOptionReset, settingsOptionsSet } from "../lib/app/web/settings-options.js";
import { endpointPolicies, endpointPolicySet } from "../lib/app/shared/endpoint-policy.js";

class Wire { static provider = {}; static async models() { return {}; } }
async function openEnv({ user = {}, project = {}, settings } = {}) {
  const root = mkdtempSync("./ai-tmp/web-settings-options-");
  for (const dir of ["package", "settings", "project"]) mkdirSync(join(root, dir));
  writeFileSync(join(root, "package", "catalog.json"), JSON.stringify({ providers: { one: { provider: "wire", url: "http://one", models: { a: null } } } }));
  writeFileSync(join(root, "settings", "settings.json"), JSON.stringify(user));
  if (Object.keys(project).length) writeFileSync(join(root, "project", "ai-settings.json"), JSON.stringify(project));
  const env = await Env.open(join(root, "project"), { dir: join(root, "package"), settingsDir: join(root, "settings"), providers: { wire: Wire }, ...(settings ? { settings } : {}) });
  await env.ready();
  const saved = async (file) => { await env.settingsFlush(); const path = join(root, file); return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined; };
  return { env, root, saved };
}
const options = (env) => settingsOptions(env, env.settings.toJSON?.() ?? env.settings);

test("option values are normalized to what the settings mean", async () => {
  const { env } = await openEnv({ user: { context: { cap: 85, autocompact: true, turn: "nope" }, tools: { timeout: "2m" }, retry: { base: "bad" }, maxActive: false, web: { collapse: { tools: false } } } });
  try {
    const read = options(env);
    expect(Object.keys(read)).toEqual(Object.keys(SETTINGS_OPTIONS));
    expect(read["context.cap"]).toMatchObject({ value: 0.85, source: "user", kind: "fraction" });
    expect(read["context.autocompact"].value).toBe(0.4);
    expect(read["context.turn"].value).toBeNull(); // unusable, never shown as if it applied
    expect(read["tools.timeout"].value).toBe(120_000);
    expect(read["retry.base"].value).toBeNull();
    expect(read["maxActive"].value).toBe(0);
    expect(read["web.collapse.tools"].value).toBe(false);
    expect(read["web.collapse.thinking"]).toMatchObject({ value: true });
    expect(read["web.collapse.thinking"].source).toBeUndefined();
  } finally { await env.close(); }
});

test("a project value is edited and reset in the project file, revealing the personal value", async () => {
  const { env, saved } = await openEnv({ user: { context: { cap: 0.8 } }, project: { context: { cap: 0.5 } } });
  try {
    expect(options(env)["context.cap"]).toMatchObject({ value: 0.5, source: "project" });
    settingsOptionsSet(env, { "context.cap": 0.6 });
    expect((await saved("project/ai-settings.json")).context.cap).toBe(0.6);
    expect((await saved("settings/settings.json")).context.cap).toBe(0.8);
    settingsOptionReset(env, "context.cap", "project");
    expect(options(env)["context.cap"]).toMatchObject({ value: 0.8, source: "user" });
    // A repeated or outdated reset never removes the source below.
    expect(() => settingsOptionReset(env, "context.cap", "project")).toThrow(/changed meanwhile/);
    expect(env.settings.context.cap).toBe(0.8);
    settingsOptionReset(env, "context.cap", "user");
    expect(options(env)["context.cap"]).toMatchObject({ value: 0.9 });
    expect(options(env)["context.cap"].source).toBeUndefined();
    settingsOptionsSet(env, { "context.turn": 0.3 });
    expect((await saved("settings/settings.json")).context).toEqual({ turn: 0.3 });
  } finally { await env.close(); }
});

test("a value given at startup is reported as this run's and never saved", async () => {
  const { env, saved } = await openEnv({ user: { tools: { concurrency: 5 } }, settings: { tools: { concurrency: 7 } } });
  try {
    expect(options(env)["tools.concurrency"]).toMatchObject({ value: 7, source: "run" });
    settingsOptionsSet(env, { "tools.concurrency": 2 });
    expect(options(env)["tools.concurrency"]).toMatchObject({ value: 2, source: "run" });
    expect(() => settingsOptionReset(env, "tools.concurrency", "run")).toThrow(/changed meanwhile/);
    // Dropped through the API, the path still belongs to the run: edits stay unsaved and say so.
    delete env.settings.tools.concurrency;
    expect(options(env)["tools.concurrency"]).toMatchObject({ value: 5, source: "run" });
    settingsOptionsSet(env, { "tools.concurrency": 3 });
    expect((await saved("settings/settings.json")).tools.concurrency).toBe(5);
  } finally { await env.close(); }
});

test("one invalid value refuses the whole change", async () => {
  const { env } = await openEnv();
  try {
    for (const bad of [{ env: "x" }, { "tools.folders": 1 }, { constructor: 1 }, { "context.cap": null }, { "context.cap": 0 }, { "context.autocompact": 1 }, { "context.autocompactMax": 1.5 },
      { "tools.timeout": "2m" }, { "tools.timeout": 86_400_001 }, { "tools.concurrency": 0 }, { "web.autocomplete": 1 }, { maxActive: -1 }]) {
      expect(() => settingsOptionsSet(env, { "context.turn": 0.2, ...bad })).toThrow(TypeError);
    }
    expect(env.settings.context.turn).toBe(0.4);
  } finally { await env.close(); }
});

test("settings.set answers after saving, and reports refusals and write failures", async () => {
  const { env, saved } = await openEnv({ user: { providers: { one: { timeout: "90s" } } } });
  const workspace = await createWorkspace({ session: { kind: "anonymous" } }, { env, options: {} });
  const packets = [];
  const ws = { readyState: WebSocket.OPEN, data: { local: true }, send: (data) => packets.push(JSON.parse(data)) };
  let id = 0;
  const ask = async (packet) => { await workspace.message(ws, JSON.stringify({ ...packet, id: ++id })); return packets.findLast((entry) => entry.type === "settings.result"); };
  const set = (change) => ask({ type: "settings.set", change });
  const latest = () => packets.findLast((packet) => packet.type === "settings").options;
  try {
    await workspace.open(ws);
    await workspace.message(ws, JSON.stringify({ type: "endpoint.list" }));
    expect(packets.findLast((packet) => packet.type === "endpoints").policies.find((entry) => entry.name === "one").timeout).toBe(90_000);
    expect(await set({ "context.cap": 0.7 })).toEqual({ type: "settings.result", id: 1 });
    expect((await saved("settings/settings.json")).context.cap).toBe(0.7);
    expect(latest()["context.cap"]).toMatchObject({ value: 0.7, source: "user" });
    expect(await set({ "context.cap": 7 })).toEqual({ type: "settings.result", id: 2, error: expect.stringContaining("context.cap") });
    expect(env.settings.context.cap).toBe(0.7);
    expect(await ask({ type: "settings.reset", key: "context.cap", source: "project" })).toMatchObject({ id: 3, error: expect.stringContaining("nothing was removed") });
    expect(await ask({ type: "settings.reset", key: "context.cap", source: "user" })).toEqual({ type: "settings.result", id: 4 });
    expect(latest()["context.cap"].source).toBeUndefined();
    expect(await ask({ type: "endpoint.policy", selector: "one", change: { timeout: 5000 } })).toEqual({ type: "settings.result", id: 5 });
    expect(await ask({ type: "endpoint.policy", selector: "gone", change: { timeout: 5000 } })).toMatchObject({ id: 6, error: expect.stringContaining("unknown endpoint") });
    env.settingsFlush = () => Promise.reject(new Error("disk full"));
    expect(await set({ "context.cap": 0.6 })).toMatchObject({ error: "disk full" });
  } finally { delete env.settingsFlush; workspace.stop(); await env.close(); }
});

test("MCP servers are added and removed by local connections only", async () => {
  const { env, saved } = await openEnv();
  const workspace = await createWorkspace({ session: { kind: "anonymous" } }, { env, options: {} });
  const connect = async (local) => {
    const packets = [];
    const ws = { readyState: WebSocket.OPEN, data: { local }, send: (data) => packets.push(JSON.parse(data)) };
    await workspace.open(ws);
    return { packets, ask: async (packet) => { await workspace.message(ws, JSON.stringify({ id: 1, ...packet })); return packets.findLast((entry) => entry.type === "settings.result"); } };
  };
  const stored = async () => (await saved("settings/settings.json"))?.mcp;
  try {
    const remote = await connect(false), local = await connect(true);
    const files = { type: "mcp.add", name: "files", command: "server", args: ["--root", "a b"] };
    expect((await remote.ask(files)).error).toContain("local connection");
    expect(env.settings.mcp.files).toBeUndefined();
    expect(await local.ask(files)).toEqual({ type: "settings.result", id: 1 });
    expect(await local.ask({ type: "mcp.add", name: "docs", url: "https://example.com/mcp", oauth: true })).toEqual({ type: "settings.result", id: 1 });
    expect(await stored()).toEqual({ files: { command: "server", args: ["--root", "a b"] }, docs: { url: "https://example.com/mcp", oauth: {} } });
    expect(local.packets.findLast((packet) => packet.type === "endpoints").mcp).toEqual([{ name: "files", state: "idle" }, { name: "docs", state: "idle" }]);
    expect((await env.tools()).has("mcp-files")).toBe(true);
    expect((await local.ask(files)).error).toContain("already exists");
    expect((await local.ask({ type: "mcp.add", name: "plain", url: "http://example.com" })).error).toContain("https");
    expect((await remote.ask({ type: "mcp.remove", name: "files" })).error).toContain("local connection");
    for (const name of ["files", "docs"]) expect(await local.ask({ type: "mcp.remove", name })).toEqual({ type: "settings.result", id: 1 });
    expect(await stored()).toBeUndefined();
    expect([...(await env.tools()).keys()].filter((name) => name.startsWith("mcp"))).toEqual([]);
  } finally { workspace.stop(); await env.close(); }
});

test("a startup MCP server cannot be removed, and unsafe names are refused", async () => {
  const { env } = await openEnv({ settings: { mcp: { given: { command: "server" } } } });
  try {
    expect(() => env.mcpRemove("given")).toThrow(/startup/);
    expect(env.settings.mcp.given.command).toBe("server");
    expect(() => env.mcpRemove("gone")).toThrow(/unknown/);
    for (const name of ["", "a b", "__proto__", "x".repeat(61)]) expect(() => env.mcpAdd(name, { command: "server" }), name).toThrow(TypeError);
  } finally { await env.close(); }
});

test("counts their readers refuse are shown as invalid, not as working limits", async () => {
  const { env } = await openEnv({ user: { tools: { concurrency: "4" }, context: { autocompactMax: "9000" }, maxActive: "2", web: { limit: { calls: "3", windowMs: "1m" } }, retry: { attempts: "4" } } });
  try {
    const read = options(env);
    for (const key of ["tools.concurrency", "context.autocompactMax", "maxActive", "web.limit.calls", "web.limit.windowMs"]) expect(read[key].value, key).toBeNull();
    expect(read["retry.attempts"].value).toBe(4); // this reader accepts numeric text
  } finally { await env.close(); }
});

test("an endpoint's request timeout is stored and returned to the provider default", async () => {
  const { env, saved } = await openEnv({ user: { providers: { one: { timeout: "90s" } } } });
  const timeout = () => endpointPolicies(env).find((entry) => entry.name === "one").timeout;
  try {
    expect(timeout()).toBe("90s");
    endpointPolicySet(env, "one", { timeout: 5000 });
    expect((await saved("settings/settings.json")).providers.one).toEqual({ timeout: 5000 });
    endpointPolicySet(env, "one", { timeout: undefined });
    expect(timeout()).toBeUndefined();
    for (const bad of [0, 1.5, "5s", 86_400_001]) expect(() => endpointPolicySet(env, "one", { timeout: bad })).toThrow(/timeout/);
    expect(() => endpointPolicySet(env, "one/a", { timeout: 5000 })).toThrow(/not a model/);
  } finally { await env.close(); }
});

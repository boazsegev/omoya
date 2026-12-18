import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import Env from "../lib/env.js";
import { serve } from "../lib/app/web/server.js";

const OLD = "2026-01-01T00:00:00.000Z";
const RECENT = "2026-02-01T00:00:00.000Z";
const NEWEST = "2026-03-01T00:00:00.000Z";

async function fixture(run) {
  const base = await mkdtemp("./ai-tmp/web-startup-");
  const paths = ["launch", "second", "third"].map((name) => resolve(base, name));
  for (const path of paths) await mkdir(path);
  const options = {
    dir: resolve(base, "data"), settingsDir: resolve(base, "settings"),
    settings: { providers: { p: { provider: "openai", url: "http://startup.invalid", models: { m: {}, n: {} } } } },
    init: { providers: false, tools: false, detect: false, models: false },
  };
  await Env.ready();
  let env;
  let web;
  const sockets = [];
  const start = async (extra = {}) => {
    env = await Env.open(paths[0], options);
    web = await serve({ port: 0, env, envOptions: options, session: { kind: "anonymous" }, ...extra });
  };
  const stop = async () => {
    for (const socket of sockets.splice(0)) socket.close();
    await web?.stop();
    web = undefined;
    await env?.close();
    env = undefined;
  };
  const connect = (path = "/ws") => new Promise((done, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${web.port}${path}`, { headers: { Origin: `http://127.0.0.1:${web.port}` } });
    sockets.push(socket);
    const timer = setTimeout(() => reject(new Error("startup hello timed out")), 4000);
    socket.onerror = () => { clearTimeout(timer); reject(new Error("startup socket failed")); };
    socket.onmessage = (event) => {
      const packet = JSON.parse(event.data);
      if (packet.type === "hello") { clearTimeout(timer); done({ socket, hello: packet }); }
      if (packet.type === "error") { clearTimeout(timer); reject(new Error(packet.message)); }
    };
  });
  const pin = (index, models = {}, groups = {}) => { Env.settings.projects[paths[index]] = { models, groups }; };
  try { await run({ paths, options, pin, start, stop, connect, env: () => env }); }
  finally {
    await stop();
    for (const path of paths) delete Env.settings.projects[path];
    await Env.settingsFlush();
    await rm(base, { recursive: true, force: true });
  }
}

test("Web restarts in the project with the newest persisted model use, even for an unavailable model", async () => {
  await fixture(async ({ paths, pin, start, stop, connect }) => {
    pin(0, { "p/m": OLD });
    pin(1, { "p/m": OLD, "removed/model": NEWEST });
    pin(2, { "p/m": RECENT });
    await Env.settingsFlush();
    await start();
    expect((await connect()).hello.agent.project).toBe(paths[1]);
    await stop();
    await start();
    expect((await connect()).hello.agent.project).toBe(paths[1]);
    // Real model selection in another project updates the existing persisted history.
    await connect("/third/ws");
    await Env.settingsFlush();
    await stop();
    await start();
    expect((await connect()).hello.agent.project).toBe(paths[2]);
  });
});

test("Web startup uses project-local history rather than shared global model history or a live agent", async () => {
  await fixture(async ({ paths, pin, start, connect, env }) => {
    pin(0, { "p/m": OLD });
    pin(1, { "p/n": NEWEST });
    pin(2, { "p/m": RECENT });
    await start();
    await env().agentCreate({ model: "p/m", contextId: false });
    // Establish the intended project-local ordering after the agent's model selection.
    pin(0, { "p/m": OLD });
    expect((await connect()).hello.agent.project).toBe(paths[1]);
  });
});

test("Web group startup chooses the newest member; a project URL still opens its own project", async () => {
  await fixture(async ({ paths, pin, start, connect }) => {
    pin(0, { "p/m": OLD }, { work: true });
    pin(1, { "p/m": RECENT }, { work: true });
    pin(2, { "p/m": NEWEST });
    await start();
    const grouped = (await connect("/group:work/ws")).hello;
    expect(grouped).toMatchObject({ scope: "group", group: "work", agent: { project: paths[1] } });
    expect((await connect("/launch/ws")).hello).toMatchObject({ scope: "project", agent: { project: paths[0] } });
  });
});

test("Web startup keeps explicit saved-session resumes ahead of project history", async () => {
  await fixture(async ({ paths, pin, start, connect, env }) => {
    pin(0, { "p/m": OLD });
    pin(1, { "p/m": NEWEST });
    await start();
    const saved = await env().agentCreate({ model: "p/m", contextId: "startup-resume" });
    saved.context.append({ type: 2, content: [{ type: "text", text: "Resume this conversation" }] });
    await saved.context.flush();
    await saved.close();
    pin(0, { "p/m": OLD });
    const hello = (await connect("/ws?resume=startup-resume")).hello;
    expect(hello.agent).toMatchObject({ project: paths[0], session: "startup-resume" });
  });
});

test("Web startup keeps an explicit launch-session request in the launch project", async () => {
  await fixture(async ({ paths, pin, start, connect }) => {
    pin(0, { "p/m": OLD });
    pin(1, { "p/m": NEWEST });
    await start({ session: { kind: "new", id: "named-startup" } });
    expect((await connect()).hello.agent).toMatchObject({ project: paths[0], session: "named-startup" });
  });
});

test("Web startup ignores invalid history and falls back to a live project, then the launch project", async () => {
  await fixture(async ({ paths, pin, start, connect }) => {
    pin(0);
    pin(1, { "p/m": "not a timestamp", malformed: NEWEST, "p/n": 123 });
    await start();
    await connect("/second/ws");
    // Opening an agent records a model use; remove it to exercise the legacy live-agent fallback.
    pin(1, { "p/m": "invalid" });
    expect((await connect()).hello.agent.project).toBe(paths[1]);
  });
  await fixture(async ({ paths, pin, start, connect }) => {
    pin(1, { "p/m": "not a timestamp", malformed: NEWEST });
    await start();
    expect((await connect()).hello.agent.project).toBe(paths[0]);
  });
});

test("Web startup timestamp ties keep served-project order and compare timestamps chronologically", async () => {
  await fixture(async ({ paths, pin, start, connect }) => {
    pin(0, { "p/m": RECENT });
    pin(1, { "p/m": RECENT });
    // Lexicographically newer, but actually one hour earlier than RECENT.
    pin(2, { "p/m": "2026-02-01T01:00:00+02:00" });
    await start();
    expect((await connect()).hello.agent.project).toBe(paths[0]);
  });
});

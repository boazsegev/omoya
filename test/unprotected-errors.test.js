import { afterEach, describe, expect, spyOn, test } from "bun:test";
import fs, { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Agent } from "../lib/agent.js";
import Env from "../lib/env.js";
import Sandbox from "../lib/sandbox.js";
import { serve } from "../lib/app/web/server.js";
import { runJobAgent } from "../lib/jobs/agent-execution.js";
import { errorLog, errorLogHold } from "../lib/unprotected.js";
import { TEXT, TOOLCALL, USER, scriptedIO, testEnv } from "./fakes.js";

const cleanup = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

/** Capture reports instead of printing them. */
function reports() {
  const lines = [];
  const release = errorLogHold((summary) => lines.push(summary));
  const spy = spyOn(fs, "writeSync").mockImplementation(() => 0);
  cleanup.push(() => { release(); spy.mockRestore(); });
  return lines;
}
async function agentNew(env, script = [[{ type: "start" }, ...TEXT(0, "ok"), { type: "done" }]]) {
  const agent = await Agent.create({ env, model: "p/m", context: [], createIO: () => scriptedIO(script) });
  cleanup.push(() => agent.closed ? undefined : agent.close().catch(() => {}));
  return agent;
}
const settled = () => new Promise((done) => setTimeout(done, 20));

describe("event listeners", () => {
  test("a failing Agent listener neither stops the turn nor other listeners", async () => {
    const logged = reports();
    const agent = await agentNew(await testEnv());
    let seen = 0;
    agent.onEvent(Agent.EVENT.TEXT_DELTA, () => { throw new Error("sync listener"); });
    agent.onEvent(Agent.EVENT.TEXT_DELTA, () => { seen++; });
    agent.onEvent(Agent.EVENT.REQUEST_DONE, async () => { throw new Error("async listener"); });
    expect((await agent.send(USER("hi"))).type).toBe("done");
    await settled();
    expect(seen).toBeGreaterThan(0);
    expect(logged.some((line) => line.includes("sync listener"))).toBe(true);
    expect(logged.some((line) => line.includes("async listener"))).toBe(true);
  });

  test("a failing Env listener does not stop the others", async () => {
    const logged = reports();
    const env = await testEnv();
    let seen = 0;
    const handles = [
      env.onEvent(Env.EVENT.MODELS_CHANGED, () => { throw new Error("env listener"); }),
      env.onEvent(Env.EVENT.MODELS_CHANGED, () => { seen++; }),
    ];
    cleanup.push(() => { for (const handle of handles) env.offEvent(handle); });
    env._emitEvent(Env.EVENT.MODELS_CHANGED, {});
    expect(seen).toBe(1);
    expect(logged.join("\n")).toContain("env listener");
  });

  test("throwing from TOOL_EXECUTE still refuses the call", async () => {
    reports();
    const env = await testEnv();
    let ran = false;
    env.toolAdd("probe-veto", () => { ran = true; return "ran"; }, { description: "probe", inputSchema: { type: "object", properties: {} } });
    const agent = await agentNew(env, [
      [{ type: "start" }, ...TOOLCALL(0, "c1", "probe-veto", {}), { type: "done" }],
      [{ type: "start" }, ...TEXT(0, "ok"), { type: "done" }],
    ]);
    agent.onEvent(Agent.EVENT.TOOL_EXECUTE, () => { throw new Error("vetoed"); });
    expect((await agent.send(USER("hi"))).type).toBe("done");
    expect(ran).toBe(false);
    expect(JSON.stringify([...agent.context])).toContain("vetoed");
  });
});

test("a job that asks a question is blocked and stops there", async () => {
  const env = await testEnv();
  let requests = 0;
  const createIO = () => scriptedIO([
    [{ type: "start" }, ...TOOLCALL(0, "q1", "question", { questions: [] }), { type: "done" }],
    [{ type: "start" }, ...TEXT(0, "carried on"), { type: "done" }],
  ], { onRequest: () => { requests++; } });
  const result = await runJobAgent({ prompt: "go" }, { env, selectModel: async () => "p/m", effectiveTimeout: () => 0,
    createAgent: (settings) => Agent.create({ ...settings, env, contextId: undefined, context: [], createIO }) });
  expect(result).toMatchObject({ outcome: "blocked", code: "JOBS_INTERACTION_BLOCKED" });
  expect(requests).toBe(1);
});

test("a failed stdout check still completes a background process", async () => {
  const agent = await agentNew(await testEnv());
  const folder = mkdtempSync(resolve("ai-tmp-unprotected-"));
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "out");
  let fd;
  const { id } = await Sandbox.backgroundStart(agent, { command: "sleep 1.3", cwd: process.cwd(), env: {},
    stdoutOpen: () => ({ fd: fd = openSync(path, "w"), path }) });
  closeSync(fd);
  expect(await Sandbox.backgroundJoin(agent, id, 5000)).toContain("Could not confirm the stdout saved");
});

test("a browser whose agent cannot be created gets an error and the server stays up", async () => {
  const logged = reports();
  const env = await testEnv();
  env.agentCreate = async () => { throw new Error("no agent today"); };
  const web = await serve({ port: 0, env });
  cleanup.push(() => web.stop());
  const socket = new WebSocket(`ws://127.0.0.1:${web.port}/ws`, { headers: { Origin: `http://127.0.0.1:${web.port}` } });
  cleanup.push(() => socket.close());
  const message = await new Promise((done) => {
    socket.onmessage = ({ data }) => { const packet = JSON.parse(data); if (packet.type === "error") done(packet.message); };
  });
  expect(message).toContain("no agent today");
  expect(logged.join("\n")).toContain("web socket open");
  expect((await fetch(web.url)).status).toBe(200);
});

describe("catch-all", () => {
  test("a process survives, reports verbosely and leaks neither argv nor object fields", async () => {
    const folder = mkdtempSync(resolve("ai-tmp-unprotected-"));
    cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
    const script = join(folder, "child.js");
    writeFileSync(script, `
      import { errorsCatchAll } from ${JSON.stringify(resolve("lib/unprotected.js"))};
      errorsCatchAll();
      setTimeout(() => { throw Object.assign(new Error("from timer", { cause: new Error("root reason") }), { code: "EPROBE" }); }, 1);
      setTimeout(() => { Promise.reject(new AggregateError([new Error("inner failure")], "from promise")); }, 10);
      setTimeout(() => { Promise.reject({ token: "field-secret" }); }, 20);
      for (let i = 0; i < 5; i++) setTimeout(() => { throw new Error("repeated"); }, 30 + i);
      setTimeout(() => { console.log("alive"); process.exit(0); }, 150);
    `);
    const child = Bun.spawn([process.execPath, script, "--token", "argv-secret"], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect([out.trim(), code]).toEqual(["alive", 0]);
    for (const text of ["UNPROTECTED ERROR DETECTED: uncaught exception", "from timer", "code=EPROBE", "root reason", "child.js",
      "UNPROTECTED ERROR DETECTED: unhandled promise rejection", "from promise", "inner failure", "token", "(4 times in a row)"]) expect(err).toContain(text);
    expect(err).not.toContain("secret");
    expect(err).not.toContain("(3 times in a row)");
  });

  test("held reports reach the notice at once and stderr on release", () => {
    const written = [], notices = [];
    const spy = spyOn(fs, "writeSync").mockImplementation((fd, text) => { written.push(text); return 0; });
    cleanup.push(() => spy.mockRestore());
    const release = errorLogHold((text) => notices.push(text));
    errorLog("held probe", new Error("full screen"));
    expect(notices[0]).toContain("held probe: full screen");
    release(); release();
    expect(notices).toHaveLength(1);
  });

  test("every long-running entry point installs it", async () => {
    for (const name of ["app", "agent", "jobs", "daemon-jobs.js"]) {
      expect(await Bun.file(`bin/scripts/${name}`).text()).toMatch(/^errorsCatchAll\(\);$/m);
    }
  });
});

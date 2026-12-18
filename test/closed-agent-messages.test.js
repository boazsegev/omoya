// Messages that reach a closing Agent are refused softly: an unobserved
// rejection would end the whole process, and every project with it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Agent } from "../lib/agent.js";
import { createAgentAdapter } from "../lib/app/tui/agent-adapter.js";
import { worker_close } from "../tools/worker-close.js";
import { worker_message } from "../tools/worker-message.js";
import { TEXT, USER, scriptedIO, testEnv } from "./fakes.js";

const reply = [{ type: "start" }, ...TEXT(0, "finished"), { type: "done" }];
const talker = (env, name) => Agent.create({ env, name, model: "p/m", context: [], createIO: () => scriptedIO([reply]) });
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let unhandled;
const record = (error) => unhandled.push(error);
beforeEach(() => { unhandled = []; process.on("unhandledRejection", record); });
afterEach(() => { process.off("unhandledRejection", record); });

/** Hold an Agent in its closing state, as a turn still in flight does, until released. */
function closeHeld(agent) {
  let release;
  agent._runPromise = new Promise((resolve) => { release = resolve; });
  const closed = agent.close();
  return async () => { agent._runPromise = null; release(); await closed; };
}

test("worker-message reports a closing worker and still reaches the others", async () => {
  const env = await testEnv();
  const [boss, closing, open] = await Promise.all(["boss", "closing", "open"].map((name) => talker(env, name)));
  boss.childAdd(closing); boss.childAdd(open);
  const release = closeHeld(closing);
  const { result } = await worker_message({ to: ["closing", "open"], prompt: "go" }, { agent: boss });
  expect(result).toBe("closing: not sent, worker is closed\nopen: queued");
  await settle();
  expect(unhandled).toEqual([]);
  expect(JSON.stringify(open.context.messages())).toContain("go");
  await release();
  await env.close();
});

test("worker-close accepts a busy worker that is already closing", async () => {
  const env = await testEnv();
  const [boss, worker] = await Promise.all(["boss", "worker"].map((name) => talker(env, name)));
  boss.childAdd(worker);
  const release = closeHeld(worker);
  worker._running = true;
  const closing = worker_close({ workers: ["worker"] }, { agent: boss });
  await settle();
  worker._running = false;
  await release();
  expect(await closing).toBe("worker: closed");
  expect(unhandled).toEqual([]);
  await env.close();
});

test("a worker finishing while its parent closes keeps its reply", async () => {
  const env = await testEnv();
  const [boss, worker] = await Promise.all(["boss", "worker"].map((name) => talker(env, name)));
  boss.childAdd(worker);
  const release = closeHeld(boss);
  expect((await worker.send(USER("work"))).type).toBe("done");
  await settle();
  expect(unhandled).toEqual([]);
  expect(JSON.stringify(worker.context.messages())).toContain("finished");
  await release();
  await env.close();
});

test("TUI submissions to a closing agent fail as task messages", async () => {
  const env = await testEnv();
  const agent = await talker(env, "viewed");
  const adapter = createAgentAdapter(agent);
  const release = closeHeld(agent);
  const context = { send: () => {}, signal: new AbortController().signal };
  await expect(adapter.enqueueEffect("later").run(context)).rejects.toThrow("agent is closed");
  expect((await adapter.submitEffect("now").run(context)).type).toBe("agent.turn.failed");
  await settle();
  expect(unhandled).toEqual([]);
  await release();
  await env.close();
});

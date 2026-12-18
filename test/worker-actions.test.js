import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import Env from "../lib/env.js";
import { Agent } from "../lib/agent.js";
import { worker_create, toolDescription } from "../tools/worker-create.js";
import { worker_message } from "../tools/worker-message.js";
import { worker_close } from "../tools/worker-close.js";
import { worker_status } from "../tools/worker-status.js";

async function setup(permission = true, cwd) {
  const folder = cwd ?? mkdtempSync("./ai-tmp/worker-env-");
  const env = await Env.open(folder, { dir: folder, settingsDir: folder, settings: {
    maxActive: 4, providers: { ep: { provider: "test", models: { m: { maxActive: 3 } } } },
  }, sessionsDir: join(folder, "sessions"), init: { providers: false, tools: false, detect: false, models: false } });
  await env.ready(); // capacity is the catalog's (Agent's modelInfo)
  const manager = await Agent.create({ env, model: "ep/m", ...(permission === null ? {} : { can: { delegate: permission } }), createIO: () => ({ state: "idle" }) });
  const create = env.agentCreate.bind(env);
  env.agentCreate = async (options) => {
    const child = await create({ ...options, createIO: () => ({ state: "idle", write: async () => ({ type: "done" }) }) });
    child.send = function send(message) { this.parent?._childTouch(this); this._pending.push(message); return Promise.resolve({ type: "done" }); };
    return child;
  };
  return { env, manager, context: { agent: manager } };
}

describe("worker actions", () => {
  test("creates distinct workers with the same prompt and independent options", async () => {
    const { manager, context } = await setup();
    const output = await worker_create({ prompt: "review", workers: [{ name: "one", safe: true, thinking: "high" }, { name: "two", model: "ep/m" }] }, context);
    expect(output.result).toContain("one (ep/m): started");
    expect(output.display).toContain("**Workers created**");
    expect(output.display).toContain("- `one` (ep/m): started");
    expect(output.display).toContain("**First prompt (sent to each)**\n\nreview");
    expect(manager.children.map((w) => w.name)).toEqual(["two", "one"]);
    expect(manager.children.find((worker) => worker.name === "one").can.write).toBe(false);
    expect(manager.children.find((worker) => worker.name === "one").thinking).toBe("high");
    expect(manager.children.map((w) => w.pending.at(-1).content[0].text)).toEqual(["review", "review"]);
  });
  test("inherits the parent's live logging preference for each worker's independent session", async () => {
    const root = mkdtempSync("ai-tmp/worker-logging-");
    try {
      const { env, manager, context } = await setup(true, root);
      manager.context.save = true;
      await worker_create({ workers: [{ name: "logged" }] }, context);
      const logged = manager.children.find((worker) => worker.name === "logged");
      expect(logged.context.save).toBe(true);
      expect(logged.context.id).not.toBe(manager.context.id);
      logged.context.append({ type: 2, content: [{ type: "text", text: "logged task" }] });
      logged.context.flush();
      expect(existsSync(logged.context.file)).toBe(true);
      manager.context.save = false;
      await worker_create({ workers: [{ name: "private" }] }, context);
      const privateWorker = manager.children.find((worker) => worker.name === "private");
      expect(privateWorker.context.save).toBe(false);
      privateWorker.context.append({ type: 2, content: [{ type: "text", text: "private task" }] });
      privateWorker.context.flush();
      expect(existsSync(privateWorker.context.file)).toBe(false);
      await Promise.all([manager.close(), logged.close(), privateWorker.close()]);
      await env.close();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test("scopes individual workers to existing subfolders, without changing their siblings", async () => {
    const root = mkdtempSync("ai-tmp/worker-scope-");
    try {
      mkdirSync(join(root, "area"));
      const { env, manager, context } = await setup(true, root);
      await worker_create({ prompt: "review", workers: [{ name: "scoped", subfolder: "area" }, { name: "default" }] }, context);
      expect(manager.children).toHaveLength(2);
      expect(manager.children.find((worker) => worker.name === "default").folder).toBe(resolve(env.folder));
      expect(manager.children.find((worker) => worker.name === "scoped").folder).toBe(resolve(env.folder, "area"));
      expect(env.folder).toBe(resolve(root));
      expect(manager.children.find((worker) => worker.name === "scoped").context.messages().some((message) => JSON.stringify(message).includes("Your assigned working folder"))).toBe(true);
    } finally {
      const env = Env.envs[resolve(root)];
      if (env) {
        await Promise.all(env.agents().map((agent) => agent.close()));
        await env.close();
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
  for (const subfolder of [undefined, "", ".", "/", "./", false, null, "  ", "././", ".\\"]) {
    test(`treats root alias ${JSON.stringify(subfolder)} exactly like an omitted subfolder`, async () => {
      const root = mkdtempSync("ai-tmp/worker-root-");
      const { env, manager, context } = await setup(true, root);
      try {
        mkdirSync(join(root, "area"));
        manager.folder = "area";
        const aliased = Object.freeze({ name: "aliased", subfolder });
        await worker_create({ workers: [aliased, { name: "omitted" }] }, context);
        expect(manager.children.map((child) => child.folder)).toEqual([resolve(root, "area"), resolve(root, "area")]);
        for (const child of manager.children) {
          expect(child.context.messages().some((message) => JSON.stringify(message).includes("Your assigned working folder"))).toBe(false);
        }
        expect(aliased.subfolder).toBe(subfolder);
      } finally {
        await Promise.all(env.agents().map((agent) => agent.close()));
        await env.close();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
  test("rejects wider worker folders before registering any of a batch", async () => {
    const root = mkdtempSync("ai-tmp/worker-parent-scope-");
    try {
      mkdirSync(join(root, "area/nested"), { recursive: true });
      mkdirSync(join(root, "sibling"));
      const { env, manager, context } = await setup(true, root);
      manager.folder = "area";
      symlinkSync(resolve(root, "sibling"), join(root, "area/escape"));
      await expect(worker_create({ workers: [{ name: "ok", subfolder: "nested" }, { name: "wide", subfolder: "escape" }] }, context)).rejects.toThrow(/leader folder/);
      await expect(worker_create({ workers: [{ name: "wide", subfolder: "sibling" }] }, context)).rejects.toThrow(/Agent.folder:/); // relative to the leader's folder, not the project
      expect(manager.children).toHaveLength(0);
      await worker_create({ workers: [{ name: "nested", subfolder: "nested" }, { name: "inherited" }] }, context);
      expect(manager.children).toHaveLength(2);
      expect(manager.children.find((worker) => worker.name === "inherited").folder).toBe(resolve(root, "area"));
      expect(manager.children.find((worker) => worker.name === "nested").folder).toBe(resolve(root, "area/nested"));
      expect(env.folder).toBe(resolve(root));
      const separate = mkdtempSync("ai-tmp/worker-disjoint-");
      manager.folder = resolve(separate);
      mkdirSync(join(separate, "src"));
      await worker_create({ workers: [{ name: "in-disjoint-folder" }, { name: "in-disjoint-subfolder", subfolder: "src" }] }, context);
      expect(manager.children.find((worker) => worker.name === "in-disjoint-subfolder").folder).toBe(resolve(separate, "src"));
      expect(manager.children.find((worker) => worker.name === "in-disjoint-folder").folder).toBe(resolve(separate));
      rmSync(separate, { recursive: true, force: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test("publishes a concise string subfolder schema (root aliases stay accepted at runtime)", () => {
    const schema = toolDescription()["worker-create"].inputSchema.properties.workers.items.properties.subfolder;
    expect(schema.type).toBe("string");
    expect(schema.description).not.toContain("false");
  });
  test("rejects invalid worker scopes and rolls back when a later subfolder is missing or escapes via symlink", async () => {
    const root = mkdtempSync("ai-tmp/worker-scope-");
    const outside = mkdtempSync("ai-tmp/worker-outside-");
    try {
      mkdirSync(join(root, "area"));
      writeFileSync(join(root, "file"), "not a folder");
      symlinkSync(resolve(outside), join(root, "escape"));
      const { env, manager, context } = await setup(true, root);
      const events = [];
      env.onEvent(Env.EVENT.AGENT_ADDED, ({ agent }) => events.push(agent.name));
      for (const subfolder of ["../area", "area/../area", "./../area", "./area/..", "area\\..\\area", `${String.fromCharCode(47)}tmp`, "//", "C:\\area", "\\\\server\\share", 3, 0, true, [], {}]) {
        await expect(worker_create({ prompt: "go", workers: [{ name: "invalid", subfolder }] }, context)).rejects.toThrow(/subfolder/);
        expect(manager.children).toHaveLength(0);
      }
      for (const subfolder of ["missing", "file", "escape"]) {
        await expect(worker_create({ prompt: "go", workers: [{ name: "valid", subfolder: "area" }, { name: "invalid", subfolder }] }, context)).rejects.toThrow(/Agent.folder:/);
        expect(manager.children).toHaveLength(0);
      }
      expect(events).toEqual([]); // preflight rejects the batch before any child registers
      expect(env.agents()).toEqual([manager]);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
  test("prevalidates names and models before creation", async () => {
    const { manager, context } = await setup();
    await expect(worker_create({ prompt: "go", workers: [{ name: "a" }, { name: "a" }] }, context)).rejects.toThrow(/occurs twice/);
    await expect(worker_create({ prompt: "go", workers: [{ name: "a" }, { name: "b", model: "ep/missing" }] }, context)).rejects.toThrow(/unknown model/);
    expect(manager.children).toHaveLength(0);
  });
  test("missing or empty prompt creates idle workers for a separate message call", async () => {
    const { manager, context } = await setup();
    const schema = toolDescription()["worker-create"].inputSchema;
    expect(schema.required).toEqual(["workers"]);
    expect(schema.properties.prompt.minLength).toBeUndefined();
    const standby = await worker_create({ workers: [{ name: "standby" }] }, context);
    expect(standby.result).toBe("standby (ep/m): idle; send a task with worker-message");
    expect(standby.display).toBe("**Worker created**\n\n- `standby` (ep/m): idle");
    const standbyWorker = manager.children.find((worker) => worker.name === "standby");
    expect(standbyWorker.busy).toBe(false);
    expect(standbyWorker.pending).toHaveLength(0);
    expect((await worker_create({ prompt: "", workers: [{ name: "another" }] }, context)).result).toBe("another (ep/m): idle; send a task with worker-message");
    await worker_message({ to: ["standby", "another"], prompt: "start" }, context);
    expect(manager.children.map((worker) => worker.pending.at(-1).content[0].text)).toEqual(["start", "start"]);
  });
  test("creation rolls back all workers before sending prompts if any creation fails", async () => {
    const { env, manager, context } = await setup();
    const create = env.agentCreate;
    env.agentCreate = function (options) { if (options.name === "broken") throw new Error("creation refused"); return create(options); };
    await expect(worker_create({ prompt: "start", workers: [{ name: "ok" }, { name: "broken" }] }, context)).rejects.toThrow(/No workers created/);
    expect(manager.children).toHaveLength(0);
  });
  test("permission is required for creation; status remains read-only", async () => {
    const { manager, context } = await setup(false);
    expect(worker_status({}, context)).toContain("Models");
    await expect(worker_create({ prompt: "go", workers: [{ name: "a" }] }, context)).rejects.toThrow("delegation unavailable, please continue without workers");
    const pending = await setup(null);
    await expect(worker_create({ workers: [{ name: "a" }] }, pending.context)).rejects.toThrow("delegation unavailable, please continue without workers");
    let asked;
    await expect(worker_create({ workers: [{ name: "a" }] }, { ...pending.context, question: { ask: async () => [{ labels: ["Deny"] }] } })).rejects.toThrow("delegation unavailable, please continue without workers");
    expect(pending.manager.can.delegate).toBe(false);
    pending.manager.can.delegate = undefined;
    await expect(worker_create({ workers: [{ name: "a" }] }, { ...pending.context, question: { ask: async () => [] } })).rejects.toThrow("delegation unavailable, please continue without workers");
    pending.manager.can.delegate = undefined;
    await expect(worker_create({ workers: [{ name: "a" }] }, { ...pending.context, question: { ask: async () => [{ text: "No, thanks." }] } })).rejects.toThrow("delegation unavailable, please continue without workers");
    pending.manager.can.delegate = undefined;
    await worker_create({ prompt: "go", workers: [{ name: "a" }] }, { ...pending.context, question: { ask: async ([question]) => { asked = question; return [{ labels: ["Allow"] }]; } } });
    expect(asked.details).toContain("a: ep/m");
    expect(pending.manager.can.delegate).toBe(true);
  });
  for (const permission of [false, undefined]) test(`existing workers can be messaged and closed without asking when delegate is ${permission}`, async () => {
    const { manager, context } = await setup();
    await worker_create({ workers: [{ name: "a" }] }, context);
    manager.can.delegate = permission;
    let asked = 0;
    const asking = { ...context, question: { ask: async () => { asked++; return []; } } };
    expect((await worker_message({ to: ["a"], prompt: "continue" }, asking)).result).toBe("a: queued");
    expect(manager.children[0].pending.at(-1).content[0].text).toBe("continue");
    expect(await worker_close({ workers: ["a"] }, asking)).toBe("a: closed");
    expect(asked).toBe(0);
    expect(manager.can.delegate).toBe(permission);
  });
  test("messages target one, many or snapshot of all; reject ambiguity", async () => {
    const { manager, context } = await setup();
    await worker_create({ prompt: "initial", workers: [{ name: "a" }, { name: "b" }] }, context);
    await worker_message({ to: ["a"], prompt: "private" }, context);
    expect(manager.children.find((worker) => worker.name === "a").pending.at(-1).content[0].text).toBe("private");
    expect(manager.children.find((worker) => worker.name === "b").pending.at(-1).content[0].text).toBe("initial");
    const handoff = await worker_message({ to: ["*"], prompt: "/handoff" }, context);
    expect(handoff.result).toBe("a: queued\nb: queued");
    expect(handoff.display).toBe("**Message → `a`, `b`**\n\n/handoff");
    await expect(worker_message({ to: ["*", "a"], prompt: "x" }, context)).rejects.toThrow(/alone/);
    await expect(worker_message({ to: ["absent"], prompt: "x" }, context)).rejects.toThrow(/No workers match/);
    expect((await worker_message({ to: ["/^a$/"], prompt: "pattern" }, context)).result).toBe("a: queued");
    expect((await worker_message({ to: ["/^(a|b)$/"], prompt: "pattern" }, context)).result).toBe("a: queued\nb: queued");
    await expect(worker_message({ to: ["/[/"], prompt: "x" }, context)).rejects.toThrow(/invalid worker pattern/);
  });
  test("status lists only models with positive availability in explicit and default sections", () => {
    const models = new Map([
      ["ep/free", { available: 2 }],
      ["ep/full", { available: 0 }],
      ["ep/over", { available: -1 }],
      ["ep/unlimited", { available: Infinity }],
    ]);
    const context = { agent: { children: [], env: { models: () => models, prompts: () => new Map() } } };
    const expected = "Models\n    ep/free (available: 2)\n    ep/unlimited (available: Infinity)";
    expect(worker_status({ models: true }, context)).toBe(expected);
    expect(worker_status({}, context)).toContain(expected);
    expect(worker_status({}, context)).not.toContain("ep/full");
    expect(worker_status({}, context)).not.toContain("ep/over");
    models.delete("ep/free");
    models.delete("ep/unlimited");
    expect(worker_status({ models: true }, context)).toBe("No workers or models.");
    expect(worker_status({}, context)).not.toContain("Models");
  });
  test("status emits only populated requested headings; close handles busy work", async () => {
    const { manager, context } = await setup();
    expect(worker_status({ workers: true }, context)).toBe("No workers or models.");
    await worker_create({ prompt: "go", workers: [{ name: "a" }, { name: "b" }] }, context);
    const busyWorker = manager.children.find((worker) => worker.name === "a");
    const idleWorker = manager.children.find((worker) => worker.name === "b");
    Object.defineProperty(busyWorker, "busy", { value: true });
    expect(worker_status({ workers: true }, context)).toBe("Busy Workers\n    a (ep/m)\nIdle Workers\n    b (ep/m)");
    expect(worker_status({ models: true }, context)).toBe("Models\n    ep/m (available: 2)");
    const commands = worker_status({ commands: true }, context);
    expect(commands.split("\n").slice(0, 2)).toEqual(["Commands (start a worker-message with one)", "    /compact [focus] — compact the worker's context before it continues"]);
    for (const name of context.agent.env.prompts().keys()) expect(commands).toContain(`    /${name} [text] — `);
    expect(worker_status({ workers: true }, context)).not.toContain("Commands");
    expect(worker_status({}, context)).toContain("Models");
    expect(worker_status({ workers: false, models: false }, context)).toContain("Busy Workers");
    const closed = await worker_close({ workers: ["*"] }, context);
    expect(closed.split("\n").sort()).toEqual(["a: closed", "b: closed"]);
    expect(busyWorker.pending.at(-1).content[0].text).toBe("/handoff");
    expect(idleWorker.pending.at(-1).content[0].text).toBe("go");
  });
});

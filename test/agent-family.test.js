// Moving live agents between parents: Agent.childAdd / childRemove.
import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "../lib/agent.js";
import { TEXT, USER, scriptedIO, testEnv } from "./fakes.js";

const reply = (text) => [{ type: "start" }, ...TEXT(0, text), { type: "done" }];
const talker = (env, name, text, options = {}) => Agent.create({ env, name, model: "p/m", context: [], createIO: () => scriptedIO([reply(text)]), ...options });
const settle = async (...agents) => { for (let i = 0; i < 20; i++) { await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 2)); if (!agents.some((agent) => agent.busy)) return; } };
const said = (agent) => JSON.stringify(agent.context.messages());

describe("agent families", () => {
  test("a child moves with its own children, and replies reach the new parent only", async () => {
    const env = await testEnv();
    const [case1, writer, research] = await Promise.all([talker(env, "case", "noted"), talker(env, "writer", "drafted"), talker(env, "research", "found it")]);
    const events = [];
    writer.onEvent(Agent.EVENT.PARENT_CHANGED, (data) => events.push(data));
    expect(writer.childAdd(research)).toBe(research);
    expect(writer.childAdd(research)).toBe(research);
    case1.childAdd(writer);
    expect(case1.children).toEqual([writer]);
    expect(writer.children).toEqual([research]);
    expect(events).toEqual([expect.objectContaining({ parent: case1, previous: undefined })]);

    await research.send(USER("look"));
    await settle(research, writer, case1);
    expect(said(writer)).toContain("found it");
    case1.childAdd(research); // straight from one parent to another
    expect(writer.children).toEqual([]);
    expect(research.parent).toBe(case1);
    await env.close();
  });

  test("refuses itself, ancestors, a sibling's name, and a closing agent, changing nothing", async () => {
    const env = await testEnv();
    const [top, middle, bottom, other] = await Promise.all(["top", "middle", "bottom", "other"].map((name) => Agent.create({ env, name })));
    top.childAdd(middle); middle.childAdd(bottom);
    expect(() => top.childAdd(top)).toThrow(TypeError);
    expect(() => bottom.childAdd(top)).toThrow(/already works under/);
    expect(() => top.childAdd({})).toThrow(TypeError);
    const same = await other.childCreate({ name: "middle" });
    expect(() => top.childAdd(same)).toThrow(/already has a child named "middle"/);
    top.childAdd(other);
    expect(() => { other.name = "middle"; }).toThrow(/already named/);
    expect(other.name).toBe("other");

    top.childRemove(middle);
    expect(middle.children).toEqual([bottom]);
    expect(top.childRemove(middle)).toBe(false);

    await bottom.close();
    expect(() => top.childAdd(bottom)).toThrow(/closing/);
    await top.close();
    expect(() => top.childAdd(middle)).toThrow(/closing/);
    await env.close();
  });

  test("a working agent can move; its reply goes to the parent it has when it finishes", async () => {
    const env = await testEnv();
    const [first, second] = await Promise.all([talker(env, "first", "noted"), talker(env, "second", "noted")]);
    const run = async (name, before, after) => {
      const started = Promise.withResolvers(), finish = Promise.withResolvers();
      const agent = await talker(env, name, `${name} answer`, { createIO: () => scriptedIO([reply(`${name} answer`)], { onRequest: () => { started.resolve(); return finish.promise; } }) });
      before?.childAdd(agent);
      const turn = agent.send(USER("question"));
      await started.promise;
      expect(agent.busy).toBe(true);
      if (after) after.childAdd(agent); else before.childRemove(agent);
      finish.resolve();
      await turn;
      await settle(agent, first, second);
      expect(said(agent)).toContain(`${name} answer`);
    };
    await run("joining", undefined, first);
    await run("switching", first, second);
    await run("leaving", first, undefined);
    expect(said(first)).toContain("joining answer");
    expect(said(second)).toContain("switching answer");
    expect(said(first)).not.toContain("switching answer");
    expect(said(first) + said(second)).not.toContain("leaving answer");
    await env.close();
  });

  test("permissions stay what they were when an agent joins or leaves a tree", async () => {
    const env = await testEnv();
    const root = await Agent.create({ env, name: "lead", can: { write: true, delegate: true, request: true } });
    const reader = await Agent.create({ env, name: "reader", can: { write: false } });
    const permissions = ({ can: { write, delegate, request, interact } }) => ({ write, delegate, request, interact });

    const before = permissions(root);
    reader.childAdd(root);
    expect(root.worker).toBe(false);
    expect(permissions(root)).toEqual(before);
    reader.childRemove(root);
    expect(permissions(root)).toEqual(before);

    const worker = await reader.childCreate({ name: "worker", can: { write: true } });
    expect(worker.worker).toBe(true);
    worker.can.delegate = true;
    const limited = permissions(worker);
    expect(limited).toEqual({ write: false, delegate: true, request: false, interact: false });
    reader.childRemove(worker);
    expect(worker.worker).toBe(false);
    expect(permissions(worker)).toEqual(limited);
    root.childAdd(worker);
    expect(permissions(worker)).toEqual(limited);
    worker.can.write = true; // now its own to change
    expect(worker.can.write).toBe(true);
    await env.close();
  });

  test("agents of different projects form one tree, each keeping its Env and folder", async () => {
    const env = await testEnv(), other = await testEnv();
    const parent = await talker(env, "case", "ok"), child = await talker(other, "case", "the law says");
    mkdirSync(join(other.folder, "deep"), { recursive: true });
    parent.childAdd(child);
    expect(child.env).toBe(other);
    child.folder = "deep"; // not confined to the parent's folder
    expect(child.folder).toBe(realpathSync(join(other.folder, "deep")));
    child.folder = undefined;
    expect(realpathSync(child.folder)).toBe(realpathSync(other.folder));
    await child.send(USER("research"));
    await settle(child, parent);
    expect(said(parent)).toContain("the law says");
    const changes = [];
    child.onEvent(Agent.EVENT.PARENT_CHANGED, (data) => changes.push([data.previous, data.parent]));
    await parent.close();
    expect(changes).toEqual([[parent, undefined]]);
    expect(child.parent).toBeUndefined();
    expect(child.closed).toBe(false);
    await env.close(); await other.close();
  });

  test("a member that is allowed to can direct children it was given", async () => {
    const { worker_message } = await import("../tools/worker-message.js");
    const env = await testEnv();
    const boss = await Agent.create({ env, name: "boss", can: { delegate: true } });
    const helper = await talker(env, "helper", "done");
    boss.childAdd(helper);
    expect(JSON.stringify(await worker_message({ to: ["helper"], prompt: "go" }, { agent: boss }))).toContain("helper: queued");
    await settle(helper);
    expect(said(helper)).toContain("go");
    await env.close();
  });
});

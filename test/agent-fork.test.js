import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { conversationCreate } from "../lib/app/host/conversation.js";
import Agent from "../lib/agent.js";
import Context from "../lib/context.js";
import Env from "../lib/env.js";

async function withAgent(run) {
  const dir = mkdtempSync("./ai-tmp/fork-direct-");
  const env = await Env.open(dir, { dir, settingsDir: dir,
    settings: { providers: { p: { provider: "test", url: "test://script" } } },
    init: { providers: false, tools: false, detect: false, models: false } });
  const source = await Agent.create({ env, model: "p/m", contextId: false });
  try { await run(source, env); }
  finally {
    await Promise.all(env.agents().map((agent) => agent.close()));
    await env.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("Agent.fork creates an independent Agent at a context boundary without closing the source", async () => {
  await withAgent(async (source, env) => {
    source.context.append(Context.messageUser("first"));
    source.context.append({ type: Context.MessageType.Assistant, content: [{ type: "text", text: "second" }] });
    source.thinking = "high";
    const branch = await source.fork({ through: 1 });
    expect(env.agents()).toContain(source);
    expect(env.agents()).toContain(branch);
    expect(branch).not.toBe(source);
    expect(source.closed).toBe(false);
    expect(branch.parent).toBeUndefined();
    expect(!source.context.id).toBe(true);
    expect(branch.context.id).toBeTruthy();
    expect(branch.context.uuid).not.toBe(source.context.uuid);
    expect(branch.context.messages()).toEqual(source.context.messages().slice(0, 1));
    expect(branch.thinking).toBe(source.thinking);
    expect(branch.name).not.toBe(source.name);
    expect(branch.pending).toEqual([]);
    branch.context.at(0).content[0].text = "branch only";
    expect(source.context.at(0).content[0].text).toBe("first");
    source.context.append(Context.messageUser("third"));
    expect(branch.context.length).toBe(1);
    await branch.close();
    expect(source.closed).toBe(false);
  });
});

test("Agent.folder changes at any time without touching the conversation, and is restored for known projects", async () => {
  await withAgent(async (source, env) => {
    const other = realpathSync(mkdtempSync("./ai-tmp/folder-move-"));
    const adopt = (settings, options) => env.agentCreate({ model: "p/m", ...options, context: new Context({ id: false, save: false, settings }) });
    try {
      const worker = await source.childCreate({ name: "helper", contextId: false });
      Object.defineProperty(source, "busy", { value: true, configurable: true });
      source.folder = other;
      delete source.busy;
      expect(source.folder).toBe(other);
      expect(source.env).toBe(env);
      expect(source.context.length).toBe(0);
      expect(source.context.settings.folder).toBe(other);
      expect(worker.folder).toBe(env.folder);
      worker.folder = other;
      expect(worker.folder).toBe(other);
      expect(() => (source.folder = "missing")).toThrow(/does not exist/);
      expect(source.folder).toBe(other);

      // A fork and a new conversation keep the folder.
      expect((await source.fork()).folder).toBe(other);
      const fresh = await conversationCreate(source, { kind: "new", id: false });
      expect(fresh.folder).toBe(other);
      expect(fresh.context.length).toBe(0);

      // An arbitrary stored path is ignored; a saved project is restored, unless the caller chose a folder.
      const { settings } = source.context;
      expect((await adopt(settings)).folder).toBe(env.folder);
      Env.settings.projects[other] = {};
      expect((await adopt(settings)).folder).toBe(other);
      expect((await adopt(settings, { folder: env.folder })).folder).toBe(env.folder);

      // A saved session reopens in its own folder, not the viewed agent's.
      const saved = await env.agentCreate({ model: "p/m", contextId: "saved" });
      saved.folder = other;
      saved.context.append(Context.messageUser("hi"));
      await saved.close();
      const home = await env.agentCreate({ model: "p/m", contextId: "home" });
      home.context.append(Context.messageUser("hi"));
      await home.close();
      expect((await conversationCreate(worker, { kind: "resume", id: "home" })).folder).toBe(env.folder);
      source.folder = env.folder;
      expect(source.context.settings.folder).toBeUndefined();
      expect((await conversationCreate(source, { kind: "resume", id: "saved" })).folder).toBe(other);
    } finally { delete Env.settings.projects[other]; rmSync(other, { recursive: true, force: true }); }
  });
});

test("Agent.fork rejects invalid boundaries and source ids, preserving the source", async () => {
  await withAgent(async (source) => {
    source.context.append(Context.messageUser("one"));
    await expect(source.fork({ through: -1 })).rejects.toThrow(/boundary/);
    await expect(source.fork({ through: 2 })).rejects.toThrow(/boundary/);
    await expect(source.fork({ id: "bad/name" })).rejects.toThrow(/invalid session/);
    expect(source.closed).toBe(false);
    expect(source.env.agents()).toEqual([source]);
  });
});

test("Agent.fork into another project's Env follows that project and leaves the source alone", async () => {
  await withAgent(async (source, env) => {
    const dir = mkdtempSync("./ai-tmp/fork-target-");
    writeFileSync(`${dir}/AGENTS.md`, "TARGET RULES");
    const target = await Env.open(dir, { dir: env.folder, settingsDir: dir,
      settings: { providers: { q: { provider: "test", url: "test://script" } } },
      init: { providers: false, tools: false, detect: false, models: false } });
    try {
      source.context.prepend([Context.messageSystem("SOURCE RULES")]);
      source.context.append(Context.messageSystem('<skill name="learned">\nkeep me\n</skill>'), { merge: false });
      source.context.append(Context.messageUser("lesson"));
      source.thinking = "high";
      source.can.write = false;
      source._contacts.set("peer@this", { folder: env.folder, id: "peer" });
      source._recordContextSettings();
      const before = source.context.messages();
      const branch = await source.fork({ env: target });
      expect(branch.env).toBe(target);
      expect(branch.folder).toBe(target.folder);
      expect(branch.context.origin).toBe(target.folder);
      expect(target.agents()).toEqual([branch]);
      expect(env.agents()).toEqual([source]);
      const text = branch.context.messages().map((message) => message.content.map((block) => block.text).join(""));
      expect(text[0]).toContain("TARGET RULES");
      expect(text.join("\n")).not.toContain("SOURCE RULES");
      expect(text.join("\n")).toContain("keep me");
      expect(text.at(-1)).toBe("lesson"); // nothing is added
      expect(branch.thinking).toBe("high");
      expect(branch.can.write).toBe(false);
      expect(branch.contacts).toEqual([]);
      expect(branch.model).toBeUndefined(); // the target has no endpoint "p"
      expect(source.context.messages()).toEqual(before);
      expect(source.contacts).toEqual(["peer@this"]);
    } finally {
      await Promise.all(target.agents().map((agent) => agent.close()));
      await target.close();
      rmSync(dir, { recursive: true, force: true });
    }
    await expect(source.fork({ env: target })).rejects.toThrow(/open Env/);
    await expect(source.fork({ env: {} })).rejects.toThrow(/open Env/);
  });
});

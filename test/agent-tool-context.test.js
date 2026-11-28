import { expect, test } from "bun:test";
import Agent from "../lib/agent.js";
import { testEnv } from "./fakes.js";

test("Agent import leaves a reduced worker identity context unchanged", async () => {
  const env = await testEnv();
  try {
    env.toolAdd("context-probe", (_args, context) => context, {
      description: "Inspect dispatch context", inputSchema: {}, safe: true,
    });
    const context = { agent: { folder: env.folder }, env, deadline: 123,
      question: { ask: async () => null } };
    const result = await env.toolCall("context-probe", {}, context);
    expect(result).toBe(context);
    expect(result.agent).toEqual({ folder: env.folder });
    expect(result.question).toBe(context.question);
    expect(result.deadline).toBe(123);
    expect(result.storage).toBeUndefined();
    expect(result.messageSet).toBeUndefined();
    expect(result.background).toBeUndefined();
    expect(result.safe).toBeUndefined();
  } finally {
    await env.close();
  }
});

test("manual dispatch with a genuine Agent enriches capabilities and retains explicit context", async () => {
  const env = await testEnv();
  let agent;
  try {
    env.toolAdd("context-probe", (_args, context) => context, {
      description: "Inspect dispatch context", inputSchema: {}, safe: true,
    });
    agent = await Agent.create({ env, can: { write: false } });
    const question = { ask: async () => null };
    const supplied = { agent, question, deadline: 123 };
    const result = await env.toolCall("context-probe", {}, supplied);
    expect(result).not.toBe(supplied);
    expect(result.agent).toBe(agent);
    expect(result.env).toBe(env);
    expect(result.safe).toBe(true);
    expect(result.question).toBe(question);
    expect(result.deadline).toBe(123);
    expect(typeof result.messageSet).toBe("function");
    expect(typeof result.loadedSkills).toBe("function");
    expect(typeof result.background.start).toBe("function");
    expect(result.call).toEqual({ name: "context-probe", callId: undefined });
    expect(supplied).toEqual({ agent, question, deadline: 123 });
    result.storage.count = 1;
    const next = await env.toolCall("context-probe", {}, { agent });
    expect(next.storage).toBe(result.storage);
    expect(next.storage.count).toBe(1);
  } finally {
    await agent?.close();
    await env.close();
  }
});

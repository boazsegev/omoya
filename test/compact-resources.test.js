import { expect, test } from "bun:test";
import { Agent } from "../lib/agent.js";
import { AgentSession } from "../lib/app/web/session.js";
import { conversationResources } from "../lib/app/web/public/app/logic/conversation-resources.js";
import { MessageType } from "../lib/context.js";
import { scriptedIO, testEnv, TEXT, USER } from "./fakes.js";

test("compaction preserves resource text and file bytes as provider-excluded records across repeated compaction", async () => {
  const env = await testEnv();
  const image = { type: "image", filename: "photo.png", mime: "image/png", content: "aGVsbG8=" };
  const agent = await Agent.create({ env, model: "p/m", context: [
    { ...USER("See https://example.com/request"), content: [...USER("See https://example.com/request").content, image] },
    { type: MessageType.Assistant, content: [{ type: "text", text: "[Result](./output.svg) and https://example.com/result" }] },
  ], createIO: () => scriptedIO([[...TEXT(0, "summary without resources"), { type: "done" }]]) });
  try {
    await agent.compact();
    const record = agent.context.messages().find((message) => message.type === "conversation-resources");
    expect(record).toBeDefined();
    expect(record.content).toContainEqual(image);
    const session = new AgentSession(agent);
    const resources = conversationResources(session.historySnapshot());
    expect(resources.links.some((entry) => entry.destination === "https://example.com/request")).toBe(true);
    const photo = resources.media.find((entry) => entry.label === "photo.png");
    expect(photo).toBeDefined();
    const [, key, messageIndex, blockIndex, version] = photo.destination.split("/");
    expect(session.media(key, Number(messageIndex), Number(blockIndex), version)?.bytes.toString()).toBe("hello");
    expect(JSON.stringify(record)).toContain("https://example.com/request");
    expect(JSON.stringify(record)).toContain("./output.svg");
    await agent.compact();
    expect(agent.context.messages().filter((message) => message.type === "conversation-resources")).toHaveLength(1);
    expect(agent.context.messages().find((message) => message.type === "conversation-resources")).toEqual(record);
  } finally { await agent.close(); await env.close(); }
});

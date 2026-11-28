import { expect, test } from "bun:test";
import { Agent } from "../lib/agent.js";
import { USER, testEnv } from "./fakes.js";
import { agentInfo } from "../lib/app/web/agent-info.js";
import { sortedAgents } from "../lib/app/web/public/app/logic/agents.js";

test("workers follow creation and messages in both directions, including while busy", async () => {
  const env = await testEnv();
  const parent = await Agent.create({ env });
  const alpha = await parent.childCreate({ name: "alpha" });
  const zebra = await parent.childCreate({ name: "zebra" });
  // Hold provider execution at the boundary: only message ordering is under test.
  for (const agent of [parent, alpha, zebra]) {
    agent._running = true;
    agent._runPromise = Promise.resolve(null);
  }
  try {
    expect(parent.children).toEqual([zebra, alpha]);
    await alpha.send(USER("start"));
    expect(parent.children).toEqual([alpha, zebra]);
    await zebra.send(USER("next"));
    expect(parent.children).toEqual([zebra, alpha]);
    alpha._forwardToParent({ type: 3, content: [{ type: "text", text: "reply" }] });
    expect(parent.children).toEqual([alpha, zebra]);
    expect(sortedAgents([agentInfo(parent, parent)])[0].children.map((child) => child.name)).toEqual(["alpha", "zebra"]);
    const snapshot = parent.children;
    snapshot.reverse();
    expect(parent.children).toEqual([alpha, zebra]);
    await expect(zebra.send(null)).rejects.toThrow();
    expect(parent.children).toEqual([alpha, zebra]);
  } finally {
    for (const agent of [alpha, zebra, parent]) { agent._running = false; await agent.close(); }
    await env.close();
  }
});

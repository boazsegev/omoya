import { expect, test } from "bun:test";
import Agent from "../lib/agent.js";
import { fakeIO, testEnv, emitScript, TOOLCALL } from "./fakes.js";

test("TOOL_RESULT reports each call's own duration within a parallel read group", async () => {
  const env = await testEnv();
  const options = { description: "fixture", inputSchema: { type: "object" }, safe: true, sandbox: false };
  env.toolAdd("quick", () => "quick", options);
  env.toolAdd("slow", async () => { await Bun.sleep(300); return "slow"; }, options);
  let round = 0;
  const io = fakeIO(async (_, callbacks) => emitScript(round++ === 0
    ? [{ type: "start" }, ...TOOLCALL(0, "a", "quick", {}), ...TOOLCALL(1, "b", "slow", {}), { type: "done" }]
    : [{ type: "done" }], callbacks));
  const agent = await Agent.create({ env, model: "p/m", context: [], tools: ["quick", "slow"], createIO: () => io });
  const durations = {};
  agent.onEvent(Agent.EVENT.TOOL_RESULT, ({ result, duration }) => { durations[result.name] = duration; });
  try {
    await agent.run();
    expect(durations.slow).toBeGreaterThanOrEqual(290);
    expect(durations.quick).toBeLessThan(200);
  } finally { await agent.close(); }
});

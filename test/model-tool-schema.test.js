import { expect, test } from "bun:test";
import { toolDescription as requestDescription } from "../tools/request.js";
import { toolDescription as workerDescription } from "../tools/worker-create.js";

for (const [name, describe, modelSchema] of [
  ["request", requestDescription, (tools) => tools.request.inputSchema.properties.model],
  ["worker-create", workerDescription, (tools) => tools["worker-create"].inputSchema.properties.workers.items.properties.model],
]) {
  test(`${name} discovers models on demand without exposing inventory in its schema`, () => {
    let modelReads = 0;
    const env = { models() { modelReads += 1; return new Map([["private/unavailable-model", { available: 0 }]]); } };
    const tools = describe(env);
    const schema = modelSchema(tools);
    expect(schema.type).toBe("string");
    expect(schema.enum).toBeUndefined();
    expect(schema.description).toContain("worker-status({models:true})");
    expect(schema.description).toContain("valid model name");
    expect(JSON.stringify(tools)).not.toContain("private/unavailable-model");
    expect(modelReads).toBe(0);
    expect(modelSchema(describe()).enum).toBeUndefined();
  });
}

import { expect, test } from "bun:test";
import { normalizeModel } from "../tools/shared/model.js";
import { request, toolDescription as requestDescription } from "../tools/request.js";
import { worker_create, toolDescription as workerDescription } from "../tools/worker-create.js";

const aliases = [undefined, null, false, true, "", "  ", "inherit", " InHeRiT ", "default", "auto", "null", "undefined", "none", "true", "false"];

for (const model of aliases) {
  test(`model ${JSON.stringify(model)} means omission at both tool boundaries`, async () => {
    expect(normalizeModel(model)).toBeUndefined();
    let requested;
    await request({ to: "new:helper@this", prompt: "review", model }, { agent: {
      can: { request: true },
      async request(options) { requested = options; return "helper@this"; },
    } });
    expect(Object.hasOwn(requested, "model")).toBe(false);
    let created;
    const worker = { name: "helper", model: "p/m", context: { append() {} } };
    const input = { name: "helper", model };
    await worker_create({ workers: [input] }, { agent: {
      model: "p/m", folder: ".", can: { delegate: true }, context: { save: false },
      env: { folder: ".", models: () => new Map([["p/m", { available: 1 }]]) },
      async childCreate(options) { created = options; return worker; },
    } });
    expect(created.model).toBeUndefined();
    expect(input.model).toBe(model);
  });
}

test("explicit models are trimmed and invalid structures are not silently inherited", () => {
  expect(normalizeModel(" p/m ")).toBe("p/m");
  expect(normalizeModel("p/INHERIT")).toBe("p/INHERIT");
  for (const value of [0, 1, [], {}]) expect(normalizeModel(value)).toBe(value);
});

test("schemas document omission without publishing inheritance aliases or defaults", () => {
  const schemas = [requestDescription().request.inputSchema.properties.model,
    workerDescription()["worker-create"].inputSchema.properties.workers.items.properties.model];
  for (const schema of schemas) {
    expect(schema.type).toBe("string");
    expect(schema.description).toContain("omit to use");
    expect(schema.description).not.toContain("inherit");
    expect(schema.default).toBeUndefined();
    expect(schema.enum).toBeUndefined();
  }
});

import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { Env } from "../lib/env.js";
import { toolsLoad } from "./env-internals.js";

const READERS = ["file-read", "file-list", "file-search"];
const WRITERS = ["file-write", "file-edit", "file-splice", "file-edit-undo"];

test("package refresh publishes only file replacements and retains shared budgets", async () => {
  const folder = mkdtempSync("./ai-tmp/file-migration-");
  const env = await Env.open(folder, { dir: folder, settingsDir: folder, settings: {}, init: { providers: false, tools: false, detect: false, models: false } });
  try {
    for (let pass = 0; pass < 2; pass++) {
      await toolsLoad(env, { dirs: ["./tools"] });
      const all = await env.tools();
      const safe = await env.tools(true);
      for (const name of ["read", "write", "edit", "splice", "edit-undo"]) expect(all.has(name)).toBe(false);
      for (const name of READERS) expect(safe.has(name)).toBe(true);
      for (const name of WRITERS) {
        expect(all.has(name)).toBe(true);
        expect(safe.has(name)).toBe(false);
      }
      expect(env.settingsSchema().read.default.fileBytes).toBeGreaterThan(0);
      await env.toolCall("file-write", { path: "sample.txt", content: "migration verified\n" });
      expect(JSON.stringify(await env.toolCall("file-read", { path: "sample.txt" }))).toContain("migration verified");
      await expect(env.toolCall("file-read", { path: "sample.txt", target: "copy.txt" })).rejects.toThrow(/Unknown file-read field: target/);
    }
  } finally {
    await env.close();
  }
});

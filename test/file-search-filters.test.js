import { afterEach, test } from "bun:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { toolDescription } from "../tools/file.js";

const root = `./ai-tmp/file-search-filters-${process.pid}`;
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function setup(files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(`${root}/${path}`), { recursive: true });
    await writeFile(`${root}/${path}`, text);
  }
  const context = { env: { folder: resolve(root), settings: {} } };
  const tools = toolDescription();
  return (name, args) => tools[name].fn(args, context);
}

function ioProbe(mode) {
  // Run filesystem spies in a fresh process, so no other test's imports are affected.
  const source = `
    import { spyOn } from "bun:test";
    import * as fs from "node:fs/promises";
    import { resolve, relative } from "node:path";
    const root = "./ai-tmp/file-search-filters-probe-" + process.pid;
    await fs.mkdir(root + "/dist/deep", { recursive: true });
    for (const [path, text] of Object.entries({ "a.txt": "hit\\nmiss\\n", "dist/deep/drop.txt": "hit\\n", "y.txt": "hit\\n", "z.txt": "hit\\n" })) {
      await fs.writeFile(root + "/" + path, text);
    }
    const traces = { opendir: [], open: [], lstat: [] };
    const spies = [];
    for (const name of Object.keys(traces)) {
      const original = fs[name];
      spies.push(spyOn(fs, name).mockImplementation(async (...args) => {
        traces[name].push(relative(resolve(root), String(args[0])) || ".");
        return await original(...args);
      }));
    }
    const { toolDescription } = await import("./tools/file.js");
    const tools = toolDescription();
    const context = { env: { folder: resolve(root), settings: {} } };
    const rows = [];
    try {
      const queries = ${JSON.stringify(mode)} === "prune"
        ? ["file-list", "file-search"].flatMap((name) => [undefined, "dist", "dist/**"].map((exclude) => [name, { ...(name === "file-list" ? { glob: "**" } : { pattern: "hit" }), ...(exclude ? { exclude } : {}) }]))
        : [["file-search", { pattern: "hit", limit: 1 }]];
      for (const [name, args] of queries) {
        for (const values of Object.values(traces)) values.length = 0;
        const output = await tools[name].fn(args, context);
        rows.push({ name, args, output, traces: structuredClone(traces) });
      }
      console.log(JSON.stringify(rows));
    } finally {
      for (const spy of spies) spy.mockRestore();
      await fs.rm(root, { recursive: true, force: true });
    }
  `;
  const child = spawnSync(process.execPath, ["-e", source], { encoding: "utf8", timeout: 30000 });
  assert.equal(child.status, 0, child.stderr || String(child.error));
  return JSON.parse(child.stdout);
}

test("publishes exclude strings and search inversion without adding a counts API", async () => {
  const tools = toolDescription();
  assert.equal(Object.keys(tools).length, 7);
  for (const name of ["file-list", "file-search"]) {
    const schema = tools[name].inputSchema;
    assert.equal(schema.additionalProperties, false);
    assert.equal(schema.properties.exclude.type, "string");
    assert.equal(schema.properties.exclude.minLength, schema.properties.glob.minLength);
    assert.equal(schema.properties.exclude.maxLength, schema.properties.glob.maxLength);
    assert.equal(schema.properties.count, undefined);
    assert.equal(schema.properties.counts, undefined);
  }
  const search = tools["file-search"].inputSchema.properties;
  assert.equal(search.invert.type, "boolean");
  assert.equal(search.invert.default, false);
  assert.match(search.files.description, /selected-line counts/);
  assert.match(search.files.description, /invert counts nonmatching lines/);
  const call = await setup({ "a.txt": "hit\nmiss\n" });
  assert.equal(await call("file-search", { path: "a.txt", pattern: "hit", invert: "true" }), "2: miss");
  await assert.rejects(call("file-search", { pattern: "hit", count: true }), /Unknown/);
  await assert.rejects(call("file-search", { pattern: "hit", counts: true }), /Unknown/);
});

test("exclude prunes slashless directories and glob subtrees before filesystem traversal", () => {
  const rows = ioProbe("prune");
  for (const name of ["file-list", "file-search"]) {
    const baseline = rows.find((row) => row.name === name && !row.args.exclude);
    assert(baseline.traces.opendir.includes("dist"));
    assert(baseline.traces.opendir.includes("dist/deep"));
    assert.match(baseline.output, /dist\/deep\/drop.txt/);
    for (const row of rows.filter((item) => item.name === name && item.args.exclude)) {
      assert.doesNotMatch(row.output, /dist/);
      for (const paths of Object.values(row.traces)) {
        assert.equal(paths.some((path) => path === "dist" || path.startsWith("dist/")), false, JSON.stringify(row));
      }
      assert.match(row.output, /a.txt/);
      assert.match(row.output, /z.txt/);
    }
  }
});

test("ordinary paged line queries do not become full-tree count scans", () => {
  const [row] = ioProbe("page");
  assert.equal(row.output, "a.txt:1: hit\nmore: offset 1");
  assert(row.traces.open.includes("a.txt"));
  assert.equal(row.traces.open.includes("z.txt"), false);
  assert(row.traces.open.length <= 2, JSON.stringify(row));
});

test("exclude overrides include globs and applies to shallow lists and direct files", async () => {
  const call = await setup({ "a.txt": "hit\n", "b.md": "hit\n", "dist/deep/drop.txt": "hit\n", "src/keep.txt": "hit\n" });
  assert.equal(await call("file-list", { glob: "*.txt", exclude: "dist/**" }), "a.txt (4 bytes)\nsrc/keep.txt (4 bytes)");
  assert.equal(await call("file-search", { pattern: "hit", glob: "*.txt", exclude: "dist/**" }), "a.txt:1: hit\nsrc/keep.txt:1: hit");
  assert.equal(await call("file-list", { exclude: "dist" }), "a.txt (4 bytes)\nb.md (4 bytes)\nsrc/");
  assert.equal(await call("file-list", { glob: "*.txt", exclude: "*.txt" }), "No entries; scan complete.");
  assert.equal(await call("file-search", { pattern: "hit", glob: "*.txt", exclude: "*.txt" }), "No matches; scan complete.");
  for (const name of ["file-list", "file-search"]) {
    const args = { path: "a.txt", glob: "*.txt", ...(name === "file-search" ? { pattern: "hit" } : {}) };
    await assert.rejects(call(name, { ...args, exclude: "*.txt" }), /glob\/exclude filters/);
    assert.match(await call(name, { ...args, exclude: "*.md" }), name === "file-list" ? /^a.txt \(4 bytes\)$/ : /^1: hit$/);
  }
});

test("exclude shares glob brace and relative-path syntax below the chosen folder", async () => {
  const call = await setup({ "src/a.js": "hit\n", "src/b.ts": "hit\n", "src/c.md": "hit\n", "src/sub/d.js": "hit\n" });
  assert.equal(await call("file-list", { path: "src", glob: "**", exclude: "*.{js,ts}" }), "c.md (4 bytes)");
  assert.equal(await call("file-search", { path: "src", pattern: "hit", exclude: "sub/**" }), "a.js:1: hit\nb.ts:1: hit\nc.md:1: hit");
});

test("literal and regex inversion select lines before adding and deduplicating context", async () => {
  const call = await setup({ "a.txt": "HIT HIT\n\nkeep\nHIT\ntail\n" });
  for (const literal of [true, false]) {
    const args = { path: "a.txt", pattern: literal ? "hit" : "^hit", literal, ignoreCase: true, invert: true };
    assert.equal(await call("file-search", args), "2: \n3: keep\n5: tail");
    assert.equal(await call("file-search", { ...args, context: 1 }), "1- HIT HIT\n2: \n3: keep\n4- HIT\n5: tail");
    assert.equal(await call("file-search", { ...args, invert: false }), "1: HIT HIT\n4: HIT");
  }
});

test("files mode counts selected lines once, including inverted blanks but no trailing phantom line", async () => {
  const call = await setup({ "a.txt": "hit hit hit\n\nmiss\nhit\n", "b.txt": "hit hit\n", "empty.txt": "" });
  for (const literal of [true, false]) {
    const args = { pattern: "hit", literal, files: true };
    assert.equal(await call("file-search", args), "a.txt: 2 matches\nb.txt: 1 matches");
    assert.equal(await call("file-search", { ...args, invert: true, context: 1 }), "a.txt: 2 matches");
    assert.equal(await call("file-search", { ...args, invert: true, path: "a.txt" }), "a.txt: 2 matches");
    assert.equal(await call("file-search", { ...args, invert: true, path: "b.txt" }), "No matches; scan complete.");
    assert.equal(await call("file-search", { ...args, invert: true, path: "empty.txt" }), "No matches; scan complete.");
  }
});

test("inverted search row pagination preserves every selected and context row across files", async () => {
  const call = await setup({ "a.txt": "hit\nkeep\nhit\n\nhit\nhit\nend\nhit\n", "b.txt": "hit\nother\nhit\n" });
  const expected = ["a.txt:1- hit", "a.txt:2: keep", "a.txt:3- hit", "a.txt:4: ", "a.txt:5- hit", "a.txt:6- hit", "a.txt:7: end", "a.txt:8- hit", "b.txt:1- hit", "b.txt:2: other", "b.txt:3- hit"];
  for (const literal of [true, false]) {
    const collected = [];
    let offset = 0;
    for (let page = 0; page < 10; page++) {
      const output = await call("file-search", { pattern: "hit", literal, invert: true, context: 1, limit: 2, offset });
      const rows = output.split("\n").filter((row) => /^[ab]\.txt:\d+[:\-] /.test(row));
      collected.push(...rows);
      const next = output.match(/more: offset (\d+)/);
      if (!next) break;
      assert.equal(Number(next[1]), offset + rows.length);
      offset = Number(next[1]);
    }
    assert.deepEqual(collected, expected);
  }
  assert.equal(await call("file-search", { pattern: "hit", invert: true, files: true, offset: 1, limit: 1 }), "b.txt: 1 matches");
  assert.equal(await call("file-list", { glob: "*.txt", exclude: "b.txt", offset: 1 }), "No rows on this page; scan complete. Use offset 0 to restart.");
});

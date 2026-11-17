import { afterEach, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { toolDescription } from "../tools/file.js";
import { bounded } from "../tools/file/discover.js";
import { executeReadQuery } from "../tools/read/engine.js";
import { serializeReadResult } from "../tools/read/serialize.js";
import { escapedPath } from "../tools/read/util.js";

const root = `./ai-tmp/file-discovery-fixes-${process.pid}`;
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function setup(files) {
  await mkdir(root, { recursive: true });
  for (const [path, text] of Object.entries(files)) await writeFile(`${root}/${path}`, text);
  const context = { env: { folder: resolve(root), settings: {} } };
  const tools = toolDescription();
  return { context, call: (name, args) => tools[name].fn(args, context) };
}

test("search excerpts never split Unicode code points at either boundary", async () => {
  const lines = [
    `${"x".repeat(2047)}😀${"y".repeat(2200)}`,
    `${"x".repeat(100)}😀${"y".repeat(1023)}needle${"z".repeat(4000)}`,
    `${"😀".repeat(1025)}`,
  ];
  const { context, call } = await setup({ "unicode.txt": lines.join("\n") });
  const result = await executeReadQuery({ path: "unicode.txt", search: { regex: "^x{2000}|needle|^😀" } }, context);
  expect(result.records).toHaveLength(3);
  for (const record of result.records) {
    expect(record.excerpt).toBe(true);
    expect(record.text.isWellFormed()).toBe(true);
  }
  expect((await call("file-search", { path: "unicode.txt", pattern: "." })).isWellFormed()).toBe(true);
});

test("serialized search truncation preserves Unicode and never exceeds the byte budget", () => {
  const output = bounded("😀".repeat(300), { outputLimit: 512, skips: {}, status: [] });
  expect(output.isWellFormed()).toBe(true);
  expect(output).toBe("[output truncated; narrow the selection]");
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(512);
});

test("serialization fallback keeps complete rows and never skips omitted rows with a continuation", () => {
  const output = bounded(`1: first\n2: ${"y".repeat(200)}`, { outputLimit: 100, skips: {}, status: [] }, 3);
  expect(output).toBe("1: first\n[output truncated; narrow the selection]");
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(100);
  expect(output).not.toContain("more:");
  const noticesOverflow = bounded("1: first", { outputLimit: 60, skips: {}, status: ["long status ".repeat(20)] }, 2);
  expect(noticesOverflow).toBe("1: first\n[output truncated; narrow the selection]");
  expect(Buffer.byteLength(noticesOverflow)).toBeLessThanOrEqual(60);
  for (const cap of [1, 8, 14, 30]) {
    const small = bounded("long row".repeat(50), { outputLimit: cap, skips: {}, status: [] }, 2);
    expect(Buffer.byteLength(small)).toBeLessThanOrEqual(cap);
    expect(small.isWellFormed()).toBe(true);
  }
});

test("escaped filename expansion cannot overflow the final list response or emit a partial path", async () => {
  const expanded = `${"\u001B".repeat(100)}.txt`;
  const { context, call } = await setup({ [expanded]: "needle\n" });
  context.env.settings.read = { outputBytes: 512 };
  const output = await call("file-list", {});
  expect(output).toBe("[output truncated; narrow the selection]");
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(512);
  expect(output).not.toContain("more:");
});

test("only excerpted records get markers, not exact lines containing ellipses", async () => {
  const { context, call } = await setup({ "markers.txt": `${"x".repeat(3000)}\n...literal\nliteral...\n` });
  const result = await executeReadQuery({ path: "markers.txt", search: { regex: "." } }, context);
  expect(result.records.map((record) => record.excerpt)).toEqual([true, false, false]);
  const output = await call("file-search", { path: "markers.txt", pattern: "." });
  expect(output).toContain(" [excerpt; use file-read lines: false]");
  expect(output).toContain("\n2: ...literal\n3: literal...\n");
  expect(output.match(/\[excerpt; /g)).toHaveLength(1);
});

test("excerpt flags cover context rows without marking neighboring exact rows", async () => {
  const { context, call } = await setup({ "context.txt": `${"x".repeat(3000)}\nneedle\n...literal\n` });
  const result = await executeReadQuery({ path: "context.txt", search: { text: "needle", before: 1, after: 1 } }, context);
  expect(result.records.map((record) => [record.context, record.excerpt])).toEqual([[true, true], [false, false], [true, false]]);
  const output = await call("file-search", { path: "context.txt", pattern: "needle", literal: true, context: 1 });
  expect(output).toContain("\n2: needle\n3- ...literal\n");
  expect(output.match(/\[excerpt; /g)).toHaveLength(1);
});

test("search preserves real lone carriage returns in matched and context text", async () => {
  const { call } = await setup({ "cr.txt": "before\r\nneedle\rafter\r" });
  const output = await call("file-search", { path: "cr.txt", pattern: "needle", literal: true, context: 1 });
  expect(output).toBe("1- before\r\n2: needle\rafter\r");
});

test("list, search, counts and metadata share escaped control-character paths", async () => {
  const paths = ["line\nfeed.txt", "tab\tname.txt", "return\rname.txt", "escape\u001Bname.txt", "control\u0085name.txt", "ordinary.txt"];
  const { context, call } = await setup(Object.fromEntries(paths.map((path) => [path, "needle\n"])));
  const list = await call("file-list", {});
  expect(list.split("\n")).toHaveLength(paths.length);
  const search = await call("file-search", { pattern: "needle", literal: true });
  const counts = await call("file-search", { pattern: "needle", literal: true, files: true });
  for (const path of paths) {
    const formatted = escapedPath(path);
    expect(list).toContain(`${formatted} (7 bytes)`);
    expect(search).toContain(`${formatted}:1: needle`);
    expect(counts).toContain(`${formatted}: 1 matches`);
    const single = await call("file-list", { path });
    expect(single).toBe(`${formatted} (7 bytes)`);
    const metadata = serializeReadResult(await executeReadQuery({ path, info: true }, context)).toString();
    expect(metadata).toContain(`info for ${formatted}:`);
    const fileMetadata = await call("file-read", { path, info: true });
    expect(fileMetadata.startsWith(`${formatted}:`)).toBe(true);
  }
  expect(escapedPath("ordinary.txt")).toBe("ordinary.txt");
  expect(escapedPath("line\nfeed\t.txt")).toBe('"line\\nfeed\\t.txt"');
  expect(escapedPath("escape\u001Bname.txt")).toBe('"escape\\u001bname.txt"');
  expect(escapedPath("control\u0085name.txt")).toBe('"control\\u0085name.txt"');
});

test("legacy read serialization uses the shared path escaping for headings and rows", async () => {
  const path = "line\nfeed\t.txt";
  const { context } = await setup({ [path]: "needle\n" });
  for (const query of [{ path, search: { text: "needle" } }, { path: ".", search: { text: "needle" } }]) {
    const output = serializeReadResult(await executeReadQuery(query, context)).toString();
    expect(output).toContain(escapedPath(path));
    expect(output).not.toContain(path);
  }
});

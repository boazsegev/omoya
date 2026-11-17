import { test, expect } from "bun:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { toolDescription } from "../tools/file.js";

async function fixture(run) {
  await mkdir("ai-tmp", { recursive: true });
  const folder = await mkdtemp(resolve("ai-tmp/preserve-"));
  const context = { env: { folder, settings: {} }, storage: {} };
  const tools = toolDescription();
  let sequence = 0;
  const call = (name, args) => tools[name].fn(args, { ...context, call: { callId: `preserve-${++sequence}`, name } });
  try { await run({ folder, call }); } finally { await rm(folder, { recursive: true, force: true }); }
}
const id = (result) => result.result.match(/(?:Edit id|Redo id): (\S+)/)[1];

for (const encoding of ["utf8", "utf16le"]) {
  test(`fuzzy edits preserve mixed endings and exact undo/redo in ${encoding}`, () => fixture(async ({ folder, call }) => {
    const original = Buffer.from('\uFEFFkeep  \r\nconst “x” = 1;  \r\nlast\n', encoding);
    await writeFile(`${folder}/a.txt`, original);
    const result = await call("file-edit", { path: "a.txt", edits: [{ oldText: 'const "x" = 1;\n', newText: "changed\nextra\n" }] });
    expect(result.result).toContain("fuzzy matching used");
    const changed = await readFile(`${folder}/a.txt`);
    expect(changed.equals(Buffer.from('\uFEFFkeep  \r\nchanged\r\nextra\r\nlast\n', encoding))).toBe(true);
    const undo = await call("file-edit-undo", { path: "a.txt", editId: id(result) });
    expect((await readFile(`${folder}/a.txt`)).equals(original)).toBe(true);
    await call("file-edit-undo", { path: "a.txt", editId: id(undo) });
    expect((await readFile(`${folder}/a.txt`)).equals(changed)).toBe(true);
  }));
}

test("exact matches take priority and fuzzy ambiguity/overlap cannot write", () => fixture(async ({ folder, call }) => {
  await writeFile(`${folder}/a.txt`, '“x”\n"x"\n');
  await call("file-edit", { path: "a.txt", edits: [{ oldText: '"x"', newText: "exact" }] });
  expect(await readFile(`${folder}/a.txt`, "utf8")).toBe('“x”\nexact\n');
  await writeFile(`${folder}/a.txt`, '“x”\n‘x’\n“x”\n');
  await expect(call("file-edit", { path: "a.txt", edits: [{ oldText: '"x"', newText: "y" }] })).rejects.toThrow("Multiple matches");
  await call("file-edit", { path: "a.txt", edits: [{ oldText: '"x"', newText: "y", matchAll: true }] });
  expect(await readFile(`${folder}/a.txt`, "utf8")).toBe('y\n‘x’\ny\n');
  await expect(call("file-edit", { path: "a.txt", edits: [{ oldText: "y", newText: "z" }, { oldText: "y\n", newText: "z" }] })).rejects.toThrow();
}));

test("splice preserves untouched mixed newline bytes and undo restores original", () => fixture(async ({ folder, call }) => {
  const original = "first\r\nsecond\nthird\r\n";
  await writeFile(`${folder}/a.txt`, original);
  await writeFile(`${folder}/b.txt`, "new\n");
  const result = await call("file-splice", { source: { path: "b.txt" }, target: { path: "a.txt", from: 2, to: 2 } });
  expect(await readFile(`${folder}/a.txt`, "utf8")).toBe("first\r\nnew\nthird\r\n");
  await call("file-edit-undo", { path: "a.txt", editId: id(result) });
  expect(await readFile(`${folder}/a.txt`, "utf8")).toBe(original);
}));

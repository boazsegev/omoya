import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { toolDescription } from "../tools/file.js";

// Run directly without a suite runner: bun test/file-encoding.test.js --standalone
const cases = [];
function check(name, run) { cases.push({ name, run }); }
const formats = [
  { encoding: "utf-8", bom: false }, { encoding: "utf-8", bom: true },
  { encoding: "utf-16le", bom: false }, { encoding: "utf-16le", bom: true },
  { encoding: "utf-16be", bom: false }, { encoding: "utf-16be", bom: true },
];
function encoded(text, { encoding = "utf-8", bom = false } = {}) {
  const bytes = Buffer.from(`${bom ? "\uFEFF" : ""}${text}`, encoding === "utf-8" ? "utf8" : "utf16le");
  return encoding === "utf-16be" ? bytes.swap16() : bytes;
}
function editId(result) { return result.result.match(/(?:Edit id|Redo id): (\S+)/)[1]; }
async function fixture(run) {
  await mkdir("./ai-tmp", { recursive: true });
  const folder = await mkdtemp(resolve("./ai-tmp/file-encoding-"));
  const context = { env: { folder, settings: {} }, storage: {} };
  const tools = toolDescription();
  let sequence = 0;
  const call = (name, args, extra = {}) => tools[name].fn(args, { ...context, ...extra, call: { callId: `encoding-${++sequence}`, name } });
  const seed = (bytes, path = "target.txt") => writeFile(join(folder, path), bytes);
  const bytes = (path = "target.txt") => readFile(join(folder, path));
  try { await run({ folder, context, call, seed, bytes }); }
  finally { await rm(folder, { recursive: true, force: true }); }
}
async function duringApproval(call, name, args, update) {
  let enter;
  let release;
  const entered = new Promise((resolve) => { enter = resolve; });
  const permission = new Promise((resolve) => { release = resolve; });
  const outcome = call(name, args, { question: { ask: async () => {
    enter();
    await permission;
    return [{ labels: ["Allow write"] }];
  } } }).then((value) => ({ value }), (error) => ({ error }));
  let timer;
  try {
    await Promise.race([entered, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("No approval prompt")), 2000); })]);
    await update();
  } finally { clearTimeout(timer); release(); }
  return outcome;
}

for (const format of formats) {
  const label = `${format.encoding} ${format.bom ? "BOM" : "no BOM"}`;
  check(`edit, undo and redo preserve ${label}, CRLF, Unicode and unchanged source bytes`, () => fixture(async ({ call, seed, bytes }) => {
    const original = "alpha 😀\r\nbeta\r\n";
    await seed(encoded(original, format));
    assert.match(await call("file-read", { path: "target.txt" }), /alpha 😀/);
    const edit = await call("file-edit", { path: "target.txt", edits: [{ oldText: "alpha 😀\r\n", newText: "ALPHA 🌍\r\n" }] });
    assert.deepEqual(await bytes(), encoded("ALPHA 🌍\r\nbeta\r\n", format));
    const undo = await call("file-edit-undo", { path: "target.txt", editId: editId(edit) });
    assert.deepEqual(await bytes(), encoded(original, format));
    await call("file-edit-undo", { path: "target.txt", editId: editId(undo) });
    assert.deepEqual(await bytes(), encoded("ALPHA 🌍\r\nbeta\r\n", format));
  }));
  check(`write preserves ${label} without carrying the old newline style`, () => fixture(async ({ call, seed, bytes }) => {
    await seed(encoded("alpha\r\nbeta\r\n", format));
    assert.match(await call("file-write", { path: "target.txt", content: "new 😀\nbody\n" }), /replaced/);
    assert.deepEqual(await bytes(), encoded("new 😀\nbody\n", format));
    if (format.bom) {
      await call("file-write", { path: "target.txt", content: "\uFEFFnew 😀\nbody\n" });
      assert.deepEqual(await bytes(), encoded("new 😀\nbody\n", format), "Explicit existing BOM must not be doubled");
    }
    await call("file-write", { path: "target.txt", content: "" });
    assert.deepEqual(await bytes(), encoded("", format));
  }));
  check(`queued edits preserve ${label} and both changes`, () => fixture(async ({ call, seed, bytes }) => {
    await seed(encoded("alpha beta\n", format));
    await Promise.all([
      call("file-edit", { path: "target.txt", edits: [{ oldText: "alpha", newText: "ALPHA" }] }),
      call("file-edit", { path: "./target.txt", edits: [{ oldText: "beta", newText: "BETA" }] }),
    ]);
    assert.deepEqual(await bytes(), encoded("ALPHA BETA\n", format));
  }));
}

check("splice decodes every source/target format independently and preserves target format and source bytes", () => fixture(async ({ call, seed, bytes }) => {
  for (const source of formats) for (const target of formats) {
    const sourceBytes = encoded("copied 😀\r\n", source);
    await seed(sourceBytes, "source.txt");
    await seed(encoded("alpha\r\nbeta\r\n", target));
    const splice = await call("file-splice", { source: { path: "source.txt" }, target: { path: "target.txt", from: 2, to: 2 } });
    assert.match(splice.result, /Replaced 1 lines.*with 1 lines/);
    assert.deepEqual(await bytes(), encoded("alpha\r\ncopied 😀\r\n", target));
    assert.deepEqual(await bytes("source.txt"), sourceBytes);
    await call("file-edit-undo", { path: "target.txt", editId: editId(splice) });
    assert.deepEqual(await bytes(), encoded("alpha\r\nbeta\r\n", target));
  }
}));

check("UTF-8 NUL and other valid controls remain editable and reversible", () => fixture(async ({ call, seed, bytes }) => {
  const original = "alpha\0beta\u0001gamma\n";
  await seed(original);
  const edit = await call("file-edit", { path: "target.txt", edits: [{ oldText: "\0beta", newText: "\0BETA" }] });
  assert.deepEqual(await bytes(), Buffer.from("alpha\0BETA\u0001gamma\n"));
  await call("file-edit-undo", { path: "target.txt", editId: editId(edit) });
  assert.deepEqual(await bytes(), Buffer.from(original));
  await seed("source\0value\n", "source.txt");
  await call("file-splice", { source: { path: "source.txt" }, target: { path: "target.txt", from: 1, to: 1 } });
  assert.deepEqual(await bytes(), Buffer.from("source\0value\n"));
}));

check("mutation classification matches the read prefix rather than later NUL patterns", () => fixture(async ({ call, seed, bytes }) => {
  const original = `header\n${"a".repeat(65529)}${"b\0".repeat(70000)}`;
  await seed(original);
  assert.match(await call("file-read", { path: "target.txt", limit: 1 }), /header/);
  await call("file-edit", { path: "target.txt", edits: [{ oldText: "header", newText: "HEADER" }] });
  assert.deepEqual(await bytes(), Buffer.from(original.replace("header", "HEADER")));
}));

check("malformed target/source bytes and unpaired surrogate arguments fail without writes", () => fixture(async ({ call, seed, bytes }) => {
  for (const invalid of [
    Buffer.from([0xff, 0x61]), Buffer.from([0xff, 0xfe, 0x61]),
    Buffer.from([0xfe, 0xff, 0xd8, 0x00]), Buffer.from([0xff, 0xfe, 0x00, 0xd8]),
    Buffer.concat([Buffer.from("a".repeat(65536)), Buffer.from([0xff])]),
    Buffer.concat([encoded("alpha\n".repeat(6000), { encoding: "utf-16le", bom: true }), Buffer.from([0x61])]),
  ]) {
    await seed(invalid);
    await assert.rejects(call("file-edit", { path: "target.txt", edits: [{ oldText: "a", newText: "b" }] }), /supported UTF-8\/UTF-16 text/);
    assert.deepEqual(await bytes(), invalid);
    await seed(invalid, "source.txt");
    await seed("unchanged\n");
    await assert.rejects(call("file-splice", { source: { path: "source.txt" }, target: { path: "target.txt", from: 1, to: 1 } }), /supported UTF-8\/UTF-16 text/);
    assert.deepEqual(await bytes(), Buffer.from("unchanged\n"));
  }
  for (const name of ["file-write", "file-edit"]) {
    const args = name === "file-write" ? { path: "target.txt", content: "bad\ud800" } : { path: "target.txt", edits: [{ oldText: "unchanged", newText: "bad\udc00" }] };
    await assert.rejects(call(name, args), /Malformed Unicode/);
    assert.deepEqual(await bytes(), Buffer.from("unchanged\n"));
  }
}));

check("undo refuses external encoding/BOM conversion without consuming the record", () => fixture(async ({ call, seed, bytes }) => {
  for (const initial of formats) for (const external of formats) {
    if (initial.encoding === external.encoding && initial.bom === external.bom) continue;
    await seed(encoded("alpha\nbeta\n", initial));
    const edit = await call("file-edit", { path: "target.txt", edits: [{ oldText: "alpha", newText: "ALPHA" }] });
    await seed(encoded("ALPHA\nbeta\n", external));
    await assert.rejects(call("file-edit-undo", { path: "target.txt", editId: editId(edit) }), /File drifted.*encoding or BOM/);
    assert.deepEqual(await bytes(), encoded("ALPHA\nbeta\n", external));
    await seed(encoded("ALPHA\nbeta\n", initial));
    await call("file-edit-undo", { path: "target.txt", editId: editId(edit) });
    assert.deepEqual(await bytes(), encoded("alpha\nbeta\n", initial));
  }
}));

check("BOM-less UTF-16 empty deletion remains exactly reversible and redoable", () => fixture(async ({ call, seed, bytes }) => {
  for (const format of formats.filter((item) => item.encoding !== "utf-8" && !item.bom)) {
    await seed(encoded("alpha\r\n", format));
    let edit = await call("file-edit", { path: "target.txt", edits: [{ oldText: "alpha\n", newText: "" }] });
    assert.equal((await bytes()).length, 0);
    for (let cycle = 0; cycle < 4; cycle++) {
      edit = await call("file-edit-undo", { path: "target.txt", editId: editId(edit) });
      assert.deepEqual(await bytes(), encoded(cycle % 2 === 0 ? "alpha\r\n" : "", format));
    }
  }
}));

check("approval-time encoding conversion is refused by targeted edits but deliberately replaced by whole-file writes", () => fixture(async ({ folder, call, seed, bytes }) => {
  await seed("exists\n", "existing.txt");
  const content = `cat "${join(folder, "existing.txt")}"`;
  const little = { encoding: "utf-16le", bom: true };
  const big = { encoding: "utf-16be", bom: true };
  await seed(encoded("alpha\n", little));
  const edit = await duringApproval(call, "file-edit", { path: "target.txt", edits: [{ oldText: "alpha", newText: content }] }, () => seed(encoded("alpha\n", big)));
  assert.match(edit.error?.message ?? "", /File drifted/);
  assert.deepEqual(await bytes(), encoded("alpha\n", big));
  const write = await duringApproval(call, "file-write", { path: "target.txt", content }, () => seed(encoded("external\n", little)));
  assert.equal(write.error, undefined);
  assert.deepEqual(await bytes(), encoded(content, little));
}));

check("edits accept supported text within budgets and refuse incomplete snapshots without writes", () => fixture(async ({ context, call, seed, bytes }) => {
  context.env.settings.read = { fileBytes: 32, artifactBytes: 32, scanBytes: 32 };
  await seed(encoded("alpha\n", { encoding: "utf-16le", bom: true }));
  await call("file-edit", { path: "target.txt", edits: [{ oldText: "alpha", newText: "ALPHA" }] });
  await seed("a".repeat(128));
  await assert.rejects(call("file-edit", { path: "target.txt", edits: [{ oldText: "a", newText: "b", matchAll: true }] }), /read budgets/);
  assert.deepEqual(await bytes(), Buffer.from("a".repeat(128)));
}));

check("write uses a bounded recognition prefix and deliberately overwrites binary or malformed old bodies", () => fixture(async ({ context, call, seed, bytes }) => {
  context.env.settings.read = { fileBytes: 64, artifactBytes: 64, scanBytes: 64 };
  const format = { encoding: "utf-16be", bom: true };
  // The discarded tail is malformed; scanning it is neither needed nor permitted by the 64-byte budgets.
  await seed(Buffer.concat([encoded("alpha\n".repeat(1000), format), Buffer.from([0xd8])]));
  await call("file-write", { path: "target.txt", content: "replacement\n" });
  assert.deepEqual(await bytes(), encoded("replacement\n", format));
  await seed(Buffer.from([0xff, 0x61]));
  await call("file-write", { path: "target.txt", content: "binary replaced\n" });
  assert.deepEqual(await bytes(), Buffer.from("binary replaced\n"));
  await call("file-write", { path: "new.txt", content: "new\0text\n" });
  assert.deepEqual(await bytes("new.txt"), Buffer.from("new\0text\n"));
}));

if (process.argv.includes("--standalone")) {
  let failed = 0;
  for (const { name, run } of cases) {
    try { await run(); console.log(`PASS ${name}`); }
    catch (error) { failed++; console.error(`FAIL ${name}`, error); }
  }
  console.log(`${cases.length - failed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
} else {
  const { test } = await import("bun:test");
  for (const { name, run } of cases) test(name, run);
}

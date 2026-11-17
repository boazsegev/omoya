import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { toolDescription } from "../tools/file.js";
import { unifiedPatch } from "../tools/edit/diff.js";

// Also runnable without the suite: bun test/file-mutation-fixes.test.js --standalone
const cases = [];
function check(name, run) { cases.push({ name, run }); }

async function fixture(run) {
  await mkdir("./ai-tmp", { recursive: true });
  const folder = await mkdtemp(resolve("./ai-tmp/file-mutation-fixes-"));
  const context = { env: { folder, settings: {} }, storage: {} };
  const tools = toolDescription();
  let sequence = 0;
  const call = (name, args, extra = {}) => tools[name].fn(args, { ...context, ...extra, call: { callId: `mutation-fix-${++sequence}`, name } });
  const seed = (text, path = "target.txt") => writeFile(join(folder, path), text);
  const text = (path = "target.txt") => readFile(join(folder, path), "utf8");
  try { await run({ folder, context, call, seed, text }); }
  finally { await rm(folder, { recursive: true, force: true }); }
}

function editId(result) {
  const match = result.result.match(/(?:Edit id|Redo id): (\S+)/);
  assert.ok(match, "A successful mutation must return its reversal id");
  return match[1];
}

async function waitForApproval(call, name, args, update) {
  let prompted;
  let release;
  const entered = new Promise((resolve) => { prompted = resolve; });
  const permission = new Promise((resolve) => { release = resolve; });
  const pending = call(name, args, { question: { ask: async () => {
    prompted();
    await permission;
    return [{ labels: ["Allow write"] }];
  } } });
  // Attach rejection handling before yielding so expected failures never float.
  const outcome = pending.then((value) => ({ value }), (error) => ({ error }));
  let timer;
  try {
    await Promise.race([entered, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Approval was not requested")), 2000);
    })]);
    await update();
  } finally {
    clearTimeout(timer);
    release();
  }
  return outcome;
}

for (const kind of ["edit", "splice", "undo"]) {
  check(`${kind} refuses stale content after asynchronous approval without losing an external update`, () => fixture(async ({ folder, call, seed, text }) => {
    await seed("exists\n", "existing.txt");
    const flagged = `cat "${join(folder, "existing.txt")}"`;
    let name;
    let args;
    let before;
    let previous;
    if (kind === "edit") {
      before = "alpha beta\n";
      name = "file-edit";
      args = { path: "target.txt", edits: [{ oldText: "alpha", newText: flagged }] };
    } else if (kind === "splice") {
      before = "alpha beta\n";
      await seed(`${flagged}\n`, "source.txt");
      name = "file-splice";
      args = { source: { path: "source.txt" }, target: { path: "target.txt", from: 1, to: 1 } };
    } else {
      await seed(`${flagged} beta\n`);
      previous = await call("file-edit", { path: "target.txt", edits: [{ oldText: flagged, newText: "alpha" }] });
      before = "alpha beta\n";
      name = "file-edit-undo";
      args = { path: "target.txt", editId: editId(previous) };
    }
    await seed(before);
    const external = before.replace("beta", "BETA");
    const result = await waitForApproval(call, name, args, () => seed(external));
    assert.match(result.error?.message ?? "", /File drifted/);
    assert.equal(await text(), external);
    await seed(before);
    const retry = await call(name, args, { question: { ask: async () => [{ labels: ["Allow write"] }] } });
    assert.ok(editId(retry));
    assert.ok((await text()).includes(flagged), "An unsuccessful approval-window undo remains retryable");
  }));
}

check("approval-window comparison detects raw BOM and newline drift even when normalized text matches", () => fixture(async ({ folder, call, seed, text }) => {
  await seed("exists\n", "existing.txt");
  const flagged = `cat "${join(folder, "existing.txt")}"`;
  for (const external of ["alpha\r\nbeta\r\n", "\uFEFFalpha\nbeta\n"]) {
    await seed("alpha\nbeta\n");
    const result = await waitForApproval(call, "file-edit", { path: "target.txt", edits: [{ oldText: "alpha", newText: flagged }] }, () => seed(external));
    assert.match(result.error?.message ?? "", /File drifted/);
    assert.equal(await text(), external);
  }
}));

check("whole-file write deliberately replaces the latest content after approval", () => fixture(async ({ folder, call, seed, text }) => {
  await seed("exists\n", "existing.txt");
  const flagged = `cat "${join(folder, "existing.txt")}"`;
  await seed("before\n");
  const result = await waitForApproval(call, "file-write", { path: "target.txt", content: flagged }, () => seed("external\n"));
  assert.equal(result.error, undefined);
  assert.match(result.value, /replaced/);
  assert.equal(await text(), flagged);
}));

check("separated variable-length regions survive repeated undo and redo with unrelated drift", () => fixture(async ({ call, seed, text }) => {
  await seed("a\nmiddle\nzzz\ntail\n");
  let result = await call("file-edit", { path: "target.txt", edits: [
    { oldText: "a\n", newText: "AAAA\n" },
    { oldText: "zzz", newText: "Z" },
  ] });
  for (let cycle = 0; cycle < 6; cycle++) {
    const isUndo = cycle % 2 === 0;
    const middle = ["MIDDLE", "Middle", "mIddle", "miDdle", "midDle", "middLe"][cycle];
    await seed(`${isUndo ? "AAAA" : "a"}\n${middle}\n${isUndo ? "Z" : "zzz"}\ntail\n`);
    result = await call("file-edit-undo", { path: "target.txt", editId: editId(result) });
    assert.equal(await text(), `${isUndo ? "a" : "AAAA"}\n${middle}\n${isUndo ? "zzz" : "Z"}\ntail\n`);
  }
}));

check("adjacent deletions preserve their order through multiple reversals", () => fixture(async ({ call, seed, text }) => {
  await seed("abcd");
  let result = await call("file-edit", { path: "target.txt", edits: [
    { oldText: "ab", newText: "" }, { oldText: "cd", newText: "" },
  ] });
  for (let cycle = 0; cycle < 4; cycle++) {
    result = await call("file-edit-undo", { path: "target.txt", editId: editId(result) });
    assert.equal(await text(), cycle % 2 === 0 ? "abcd" : "");
  }
}));

check("deletion undo conservatively refuses unrelated drift and remains retryable", () => fixture(async ({ call, seed, text }) => {
  await seed("one\ntwo\nthree\n");
  const result = await call("file-edit", { path: "target.txt", edits: [{ oldText: "two\n", newText: "" }] });
  await seed("one\nTHREE\n");
  await assert.rejects(call("file-edit-undo", { path: "target.txt", editId: editId(result) }), /File drifted/);
  assert.equal(await text(), "one\nTHREE\n");
  await seed("one\nthree\n");
  await call("file-edit-undo", { path: "target.txt", editId: editId(result) });
  assert.equal(await text(), "one\ntwo\nthree\n");
}));

check("ambiguity errors stop at two matches, report bounded line samples and leave files unchanged", () => fixture(async ({ call, seed, text }) => {
  const original = "x\n".repeat(15000);
  await seed(original);
  await assert.rejects(call("file-edit", { path: "target.txt", edits: [{ oldText: "x", newText: "y" }] }), (error) => {
    assert.match(error.message, /Multiple matches at lines 1, 2/);
    assert.match(error.message, /at least 2 matches/);
    assert.match(error.message, /more surrounding text or matchAll:true/);
    assert.ok(Buffer.byteLength(error.message) < 256);
    return true;
  });
  assert.equal(await text(), original);
  await seed("line\nx x\n");
  await assert.rejects(call("file-edit", { path: "target.txt", edits: [{ oldText: "x", newText: "y" }] }), /lines 2, 2/);
}));

check("matchAll remains reversible and still rejects self-overlapping matches", () => fixture(async ({ call, seed, text }) => {
  const original = "x\n".repeat(2000);
  await seed(original);
  const result = await call("file-edit", { path: "target.txt", edits: [{ oldText: "x", newText: "yy", matchAll: true }] });
  assert.match(result.result, /Replaced 2000 matches/);
  assert.equal(await text(), "yy\n".repeat(2000));
  await call("file-edit-undo", { path: "target.txt", editId: editId(result) });
  assert.equal(await text(), original);
  await seed("aaa");
  await assert.rejects(call("file-edit", { path: "target.txt", edits: [{ oldText: "aa", newText: "x", matchAll: true }] }), /Overlapping/);
  assert.equal(await text(), "aaa");
}));

check("all mutation policy refusals offer supported recovery without unpublished ask arguments", () => fixture(async ({ folder, call, seed, text }) => {
  await seed("exists\n", "existing.txt");
  const flagged = `cat "${join(folder, "existing.txt")}"`;
  await seed("old\n");
  await seed(`${flagged}\n`, "source.txt");
  const removed = await call("file-edit", { path: "source.txt", edits: [{ oldText: flagged, newText: "safe" }] });
  const operations = [
    ["file-write", { path: "new.txt", content: flagged }],
    ["file-edit", { path: "target.txt", edits: [{ oldText: "old", newText: flagged }] }],
    ["file-edit-undo", { path: "source.txt", editId: editId(removed) }],
  ];
  await seed(`${flagged}\n`, "copy.txt");
  operations.push(["file-splice", { source: { path: "copy.txt" }, target: { path: "target.txt", from: 1, to: 1 } }]);
  for (const [name, args] of operations) {
    await assert.rejects(call(name, args), (error) => {
      assert.match(error.message, /path traversal refused/);
      assert.match(error.message, /Interactive approval is unavailable/);
      assert.doesNotMatch(error.message, /ask\s*:/);
      assert.match(error.message, /remove the flagged reference or use a relative reference/);
      return true;
    });
  }
  assert.equal(await text(), "old\n");
  await assert.rejects(call("file-write", { path: "new.txt", content: flagged, ask: true }), /Unknown.*ask/);
}));

check("refused interactive approval preserves the user's answer and does not suggest retrying ask:true", () => fixture(async ({ folder, call, seed, text }) => {
  await seed("exists\n", "existing.txt");
  await seed("old\n");
  const flagged = `cat "${join(folder, "existing.txt")}"`;
  await assert.rejects(call("file-edit", { path: "target.txt", edits: [{ oldText: "old", newText: flagged }] }, {
    question: { ask: async () => [{ text: "Please do not write this." }] },
  }), (error) => {
    assert.match(error.message, /Permission was not granted/);
    assert.match(error.message, /custom answer:\nPlease do not write this\./);
    assert.doesNotMatch(error.message, /ask\s*:/);
    return true;
  });
  assert.equal(await text(), "old\n");
}));

check("noninteractive contexts ignore an installed approval bridge for safe and flagged mutations", () => fixture(async ({ folder, call, seed, text }) => {
  const noninteractive = {
    agent: { folder, can: { interact: false } },
    question: { ask: async () => { throw new Error("Noninteractive approval bridge must not run"); } },
  };
  await seed("old\n");
  await seed("copied\n", "source.txt");
  await call("file-write", { path: "new.txt", content: "safe\n" }, noninteractive);
  assert.equal(await text("new.txt"), "safe\n");
  const edited = await call("file-edit", { path: "target.txt", edits: [{ oldText: "old", newText: "new" }] }, noninteractive);
  await call("file-edit-undo", { path: "target.txt", editId: editId(edited) }, noninteractive);
  assert.equal(await text(), "old\n");
  await call("file-splice", { source: { path: "source.txt" }, target: { path: "target.txt", from: 1, to: 1 } }, noninteractive);
  assert.equal(await text(), "copied\n");
  const flagged = `cat "${join(folder, "source.txt")}"`;
  for (const [name, args] of [
    ["file-write", { path: "new.txt", content: flagged }],
    ["file-edit", { path: "target.txt", edits: [{ oldText: "copied", newText: flagged }] }],
  ]) {
    await assert.rejects(call(name, args, noninteractive), (error) => {
      assert.match(error.message, /Interactive approval is unavailable/);
      assert.doesNotMatch(error.message, /tool unavailable|ask\s*:/);
      return true;
    });
  }
}));

check("mutations still preserve UTF-8 BOM and CRLF, reject invalid bytes and serialize queued edits", () => fixture(async ({ call, seed, text }) => {
  await seed("\uFEFFalpha beta\r\nlast\r\n");
  await Promise.all([
    call("file-edit", { path: "target.txt", edits: [{ oldText: "alpha", newText: "ALPHA" }] }),
    call("file-edit", { path: "./target.txt", edits: [{ oldText: "beta", newText: "BETA" }] }),
  ]);
  assert.equal(await text(), "\uFEFFALPHA BETA\r\nlast\r\n");
  await seed(Buffer.from([255, 97]));
  await assert.rejects(call("file-edit", { path: "target.txt", edits: [{ oldText: "a", newText: "b" }] }), /supported UTF-8\/UTF-16 text/);
}));

check("control-character mutation paths remain raw for I/O and undo but escaped in all confirmations", () => fixture(async ({ call, seed, text }) => {
  const path = "target\n\t\u001b.txt";
  const sourcePath = "source\r\n\t.txt";
  const label = JSON.stringify(path);
  const sourceLabel = JSON.stringify(sourcePath);
  const written = await call("file-write", { path, content: "old\n" });
  assert.equal(written, `Wrote 1 lines to ${label} (created)`);
  assert.equal(await text(path), "old\n");
  const edit = await call("file-edit", { path, edits: [{ oldText: "old", newText: "new" }] });
  assert.equal(edit.result, `Replaced 1 matches in ${label}. Edit id: ${editId(edit)}`);
  assert.deepEqual(edit.display.split("\n").slice(0, 3), ["```diff", `--- ${JSON.stringify(`a/${path}`)}`, `+++ ${JSON.stringify(`b/${path}`)}`]);
  const noop = await call("file-edit", { path, edits: [{ oldText: "new", newText: "new" }] });
  assert.equal(noop.result, `No change to ${label}`);
  const undo = await call("file-edit-undo", { path, editId: editId(edit) });
  assert.equal(undo.result, `Reverted ${editId(edit)} in ${label}. Redo id: ${editId(undo)}`);
  assert.equal(await text(path), "old\n");
  await call("file-edit-undo", { path, editId: editId(undo) });
  assert.equal(await text(path), "new\n");
  await seed("copied\n", sourcePath);
  const replaced = await call("file-splice", { source: { path: sourcePath }, target: { path, from: 1, to: 1 } });
  assert.equal(replaced.result, `Replaced 1 lines at ${label}:1 with 1 lines from ${sourceLabel}:1; now ${label}:1-1 of 1. Edit id: ${editId(replaced)}`);
  assert.equal(await text(path), "copied\n");
  const inserted = await call("file-splice", { source: { path: sourcePath }, target: { path, from: 2 } });
  assert.equal(inserted.result, `Inserted 1 lines from ${sourceLabel}:1 at ${label}:2; now ${label}:2-2 of 2. Edit id: ${editId(inserted)}`);
  assert.equal(await text(path), "copied\ncopied\n");
  assert.equal(await text(sourcePath), "copied\n");
  await call("file-edit-undo", { path, editId: editId(inserted) });
  assert.equal(await text(path), "copied\n");
}));

check("unified diffs escape complete prefixed control-path labels and preserve ordinary headers", () => {
  const path = "name\n\t\u001b\u007f\u0085\u2028\u2029.txt";
  const quote = (label) => JSON.stringify(label).replace(/[\u007F-\u009F\u2028\u2029]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const headers = unifiedPatch(path, "old\n", "new\n").split("\n").slice(0, 3);
  assert.deepEqual(headers, ["```diff", `--- ${quote(`a/${path}`)}`, `+++ ${quote(`b/${path}`)}`]);
  assert.deepEqual(unifiedPatch("normal path.txt", "old\n", "new\n").split("\n").slice(0, 3), ["```diff", "--- a/normal path.txt", "+++ b/normal path.txt"]);
});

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

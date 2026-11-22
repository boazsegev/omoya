import { expect, test } from "bun:test";
import { resolveLocalLinks } from "../lib/app/web/public/local-links.js";
import { reconcileRows } from "../lib/app/web/public/app/logic/transcript-rows.js";

test("streaming block shares pending, completed and missing target checks without cross-block caching", async () => {
  const saved = [globalThis.fetch, globalThis.location];
  let calls = 0;
  const checks = new Map();
  const root = { querySelectorAll: () => ["notes.md", "missing.md"].map((path) => ({ dataset: { localFile: path } })) };
  try {
    globalThis.location = { href: "http://localhost/project/" };
    globalThis.fetch = async (url) => {
      calls++;
      return Response.json({ kind: "markdown" }, { status: url.searchParams.get("path") === "notes.md" ? 200 : 404 });
    };
    await Promise.all([resolveLocalLinks(root, { checks }), resolveLocalLinks(root, { checks })]);
    await resolveLocalLinks(root, { checks });
    expect(calls).toBe(2);
    await resolveLocalLinks({ ...root });
    expect(calls).toBe(4);
    await resolveLocalLinks(root, { project: "other", checks });
    expect(calls).toBe(6);
  } finally { [globalThis.fetch, globalThis.location] = saved; }
});

test("dirty-only updates do not inspect clean rows and still reconcile changed histories", () => {
  const blocks = Array.from({ length: 1000 }, () => ({ kind: "text" }));
  const nodes = [];
  const rowBlocks = new WeakMap();
  const dirty = new Set();
  let patches = 0;
  const options = { blocks, nodes, rowBlocks, dirty, container: { append() {} },
    makeFrame(block) { const row = { remove() {}, replaceWith() {} }; rowBlocks.set(row, block); return row; },
    patch(row, block) { patches++; rowBlocks.set(row, block); },
  };
  reconcileRows(options);
  const clean = nodes[0];
  nodes[0] = new Proxy(clean, { get() { throw new Error("clean row read"); } });
  dirty.add(blocks.at(-1));
  reconcileRows(options);
  expect(patches).toBe(1);
  nodes[0] = clean;
  dirty.clear();
  blocks[0] = { kind: "text", text: "replacement" };
  dirty.add(blocks[0]);
  reconcileRows(options);
  expect(rowBlocks.get(nodes[0])).toBe(blocks[0]);
});


test("only the active unfinished block retains link checks and completion releases them", async () => {
  const keys = ["fetch", "location", "matchMedia"];
  const saved = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  let calls = 0;
  const node = { innerHTML: "", querySelectorAll: (selector) => selector === "a[data-local-file]" ? [{ dataset: { localFile: "notes.md" } }] : [] };
  try {
    globalThis.location = { href: "http://localhost/project/" };
    globalThis.matchMedia = () => ({ matches: false });
    globalThis.fetch = async () => { calls++; return Response.json({ kind: "markdown" }); };
    const { updateMarkdownNode, syncLinkCache } = await import("../lib/app/web/public/app/markdown-copy.js");
    const first = { done: false };
    updateMarkdownNode(node, "one", first);
    updateMarkdownNode(node, "two", first);
    expect(calls).toBe(1);
    const second = { done: false };
    syncLinkCache(second);
    updateMarkdownNode(node, "three", second);
    expect(calls).toBe(2);
    syncLinkCache(first);
    updateMarkdownNode(node, "four", first);
    expect(calls).toBe(3);
    first.done = true;
    syncLinkCache(null);
    updateMarkdownNode(node, "settled");
    updateMarkdownNode(node, "settled again");
    expect(calls).toBe(5);
    syncLinkCache(null);
    await Promise.resolve();
  } finally {
    keys.forEach((key, index) => { if (saved[index]) Object.defineProperty(globalThis, key, saved[index]); else delete globalThis[key]; });
  }
});

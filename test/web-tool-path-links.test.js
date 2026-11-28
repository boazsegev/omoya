import { expect, test } from "bun:test";
import { toolFilePaths } from "../lib/app/web/public/app/logic/tool-paths.js";

test("file tool calls expose project-relative link targets and nothing else", () => {
  expect(toolFilePaths("file-read", { path: "docs/my notes#1.md" })).toEqual([{ path: "docs/my notes#1.md", local: "docs/my%20notes%231.md" }]);
  expect(toolFilePaths("file-write", '{"path":"/work/app/src/a.js","content":"x"}', "/work/app/")).toEqual([{ path: "/work/app/src/a.js", local: "src/a.js" }]);
  expect(toolFilePaths("file-splice", { source: { path: "a.js" }, target: { path: "./a.js" } }).map((item) => item.path)).toEqual(["a.js"]);
  expect(toolFilePaths("splice", { source: { path: "a.js" }, target: { path: "b.js" } }).map((item) => item.local)).toEqual(["a.js", "b.js"]);
  expect(toolFilePaths("file-list", { path: "src/" }).map((item) => item.local)).toEqual(["src/"]);
  for (const [name, args] of [["bash", { path: "a.js" }], ["file-read", { path: "../escape" }], ["file-read", { path: "/elsewhere/x" }], ["file-read", { path: "." }], ["file-read", { path: 4 }], ["file-read", "{broken"], ["file-read", null], ["file-read", { path: "c:\\x" }]]) expect(toolFilePaths(name, args, "/work/app")).toEqual([]);
});

class Element {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.className = ""; this.childNodes = []; this.dataset = {}; }
  get firstElementChild() { return this.childNodes[0] ?? null; }
  get lastElementChild() { return this.childNodes.at(-1) ?? null; }
  get classList() { return { contains: (name) => this.className.split(" ").includes(name) }; }
  get textContent() { return this.childNodes.length ? this.childNodes.map((child) => child.textContent).join("") : this.text ?? ""; }
  set textContent(value) { this.text = String(value); this.replaceChildren(); }
  get innerHTML() { return this.html ?? ""; }
  set innerHTML(value) { this.html = value; this.replaceChildren(); }
  matches(selector) {
    if (selector === "a[data-local-file]") return this.tagName === "A" && "localFile" in this.dataset;
    return selector.startsWith(".") ? this.classList.contains(selector.slice(1)) : this.tagName === selector.toUpperCase();
  }
  querySelectorAll(selector) { return this.childNodes.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  append(...children) { for (const child of children) this.insertBefore(child, null); }
  insertBefore(child, next) { child.remove(); this.childNodes.splice(next ? this.childNodes.indexOf(next) : this.childNodes.length, 0, child); child.parent = this; }
  remove() { if (this.parent) this.parent.childNodes.splice(this.parent.childNodes.indexOf(this), 1); this.parent = null; }
  replaceChildren(...children) { for (const child of [...this.childNodes]) child.remove(); this.append(...children); }
  addEventListener() {}
  setAttribute() {}
}

test("tool cards link existing paths, keep summary text and stay inert for missing or streaming calls", async () => {
  const keys = ["document", "matchMedia", "setTimeout", "requestAnimationFrame", "cancelAnimationFrame", "fetch", "location"];
  const previous = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  const requests = [];
  globalThis.document = { createElement: (tag) => new Element(tag), createTextNode: (text) => Object.assign(new Element("text"), { text }), querySelector: () => null, addEventListener() {} };
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.setTimeout = () => 0;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.location = { href: "http://localhost/app/" };
  globalThis.fetch = async (url) => {
    requests.push(url.searchParams.get("path"));
    return url.searchParams.get("path") === "missing.md" ? Response.json({ error: "nope" }, { status: 404 }) : Response.json({ kind: "markdown", revealSupported: true });
  };
  try {
    const { renderTool } = await import("../lib/app/web/public/app/views/transcript/transcript.js");
    const { state } = await import("../lib/app/web/public/app/state.js");
    state.projects = [{ name: "demo", path: "/work/demo" }];
    state.agent = { project: "/work/demo" };
    const card = (block) => renderTool({ kind: "tool", done: true, open: true, ...block });
    const anchors = (node) => node.querySelectorAll("a[data-local-file]");
    const settle = () => new Promise((resolve) => queueMicrotask(() => queueMicrotask(() => queueMicrotask(resolve))));

    const read = card({ name: "file-read", args: { path: "notes.md" }, output: "ok" });
    await settle();
    expect(read.querySelector(".tool-args-summary").textContent).toBe("notes.md");
    expect(anchors(read).map((link) => link.href)).toEqual(["http://localhost/app/markdown-preview.html?project=demo&path=notes.md"]);
    expect(anchors(read)[0].target).toBe("_blank");

    const missing = card({ name: "file-read", args: { path: "missing.md" } });
    await settle();
    expect(missing.querySelector(".tool-args-summary").textContent).toBe("missing.md");
    expect(anchors(missing)[0].href).toBeUndefined();

    const absolute = card({ name: "file-write", args: { path: "/work/demo/a b.md", content: "x" } });
    await settle();
    expect(anchors(absolute)[0].href).toContain("path=a+b.md");

    const splice = card({ name: "file-splice", args: { source: { path: "notes.md" }, target: { path: "other.md" } } });
    await settle();
    expect(splice.querySelector(".tool-paths").querySelectorAll("a").map((link) => link.textContent)).toEqual(["notes.md", "other.md"]);
    expect(anchors(splice).every((link) => link.href)).toBe(true);

    const search = card({ name: "file-read", args: { command: "inspect", path: "notes.md" } });
    await settle();
    expect(search.querySelector(".tool-args-summary").textContent).toBe("inspect · notes.md");
    expect(anchors(search)[0].href).toContain("path=notes.md");

    const before = requests.length;
    const composing = card({ name: "file-read", args: '{"path":"par', done: false, state: "composing" });
    const other = card({ name: "bash", args: { command: "cat notes.md" }, output: "ok" });
    await settle();
    expect(anchors(composing)).toEqual([]);
    expect(anchors(other)).toEqual([]);
    expect(requests.length).toBe(before);
  } finally {
    for (const [index, key] of keys.entries()) if (previous[index]) Object.defineProperty(globalThis, key, previous[index]); else delete globalThis[key];
  }
});

import { expect, test } from "bun:test";
import { conversationResources } from "../lib/app/web/public/app/logic/conversation-resources.js";
import { renderMarkdown } from "../lib/app/web/public/markdown.js";

test("conversation resources deduplicate messages and tool results", () => {
  const result = conversationResources([
    { text: "[Example](https://example.com/?a=1&b=2)" },
    { kind: "tool", output: "https://example.com/?a=1&b=2", name: "file-read", args: { path: "docs/readme.md" } },
    { text: "[Read](docs/readme.md)" },
  ]);
  expect(result.links).toHaveLength(1);
  expect(result.links[0].destination).toBe("https://example.com/?a=1&b=2");
  expect(result.links[0].sources).toEqual([0, 1]);
});

test("resource index excludes code, unsafe destinations and unfinished streams", () => {
  expect(conversationResources([
    { text: "`https://code.example`\n\n```\nhttps://fence.example\n```\n[bad](javascript:alert)" },
    { text: "https://unfinished.example", done: false },
    { attachments: [{ url: "javascript:alert(1)", name: "bad" }] },
  ]).links).toEqual([]);
  const unsafeImages = "![bad](javascript:alert) ![data](data:image/png;base64,abc)";
  expect(renderMarkdown(unsafeImages)).not.toContain("<img ");
  expect(conversationResources([{ text: unsafeImages }])).toEqual({ links: [], media: [] });
});

test("transcript renders direct remote images while indexing attachments, local files and image links", () => {
  const source = "![Chart](https://example.com/chart?id=1) [Photo](images/photo.png)";
  const html = renderMarkdown(source);
  expect(html).toContain('<img src="https://example.com/chart?id=1" alt="Chart"');
  expect(html).toContain('referrerpolicy="no-referrer"');
  expect(html).toContain('data-local-file="images/photo.png"');
  const result = conversationResources([
    { text: source },
    { attachments: [{ name: "upload.png", mime: "image/png", url: "media/key/0/1/version" }] },
    { kind: "tool", name: "file-read", args: { path: "images/photo.png" } },
  ]);
  expect(result.links.map((entry) => entry.destination)).toEqual(["https://example.com/chart?id=1"]);
  expect(result.media.map((entry) => entry.destination)).toEqual([
    "https://example.com/chart?id=1", "images/photo.png", "media/key/0/1/version",
  ]);
  expect(result.media[0].label).toBe("Chart");
  expect(result.media[1].sources).toEqual([0, 2]);
});

test("image resource labels preserve escaped alt text without treating it as markup", () => {
  const destination = 'https://example.com/a_b.png?x="&y=2';
  const label = '**label** " onerror="bad <tag> & &lt;';
  const result = conversationResources([{ text: `![${label}](${destination})` }]);
  expect(result.media).toHaveLength(1);
  expect(result.media[0].destination).toBe(destination);
  expect(result.media[0].label).toBe(label);
  expect(result.links[0]).toBe(result.media[0]);
});

test("image extraction ignores raw HTML, code images and unsafe image destinations", () => {
  const result = conversationResources([{ text: '<img src="https://example.com/raw.png" alt="Raw">\n\n`![Code](https://example.com/code.png)`\n\n![Unsafe](javascript:alert) ![Inline](data:image/png;base64,abc)' }]);
  expect(result).toEqual({ links: [], media: [] });
});

test("image resource labels follow alt text edits for the same destination", () => {
  const block = { text: "![First](https://example.com/image)" };
  expect(conversationResources([block]).media[0].label).toBe("First");
  block.text = "![Second](https://example.com/image)";
  expect(conversationResources([block]).media[0].label).toBe("Second");
});

test("image resource labels retain empty-alt fallback and local or formatted link labels", () => {
  const result = conversationResources([{ text: '![](https://example.com/empty) ![Local](images/local.png) [**Photo**](https://example.com/photo.png)' }]);
  expect(result.media.map(({ label }) => label)).toEqual(["https://example.com/empty", "Local", "Photo"]);
});

test("cached extraction follows mutations and conversation clearing", () => {
  const block = { text: "https://one.example" };
  expect(conversationResources([block]).links[0].destination).toBe("https://one.example");
  block.text = "https://two.example";
  expect(conversationResources([block]).links[0].destination).toBe("https://two.example");
  expect(conversationResources([])).toEqual({ links: [], media: [] });
});

test("Links excludes inline filenames and unavailable attachments", () => {
  const result = conversationResources([{ text: "See `docs/notes.md`.\n\n```\n`ignored.md`\n```", attachments: [{ name: "report.pdf" }] }]);
  expect(result.links).toEqual([]);
});

class Node {
  constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.value = ""; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { for (const node of this.children) node.parentElement = null; this.children = []; this.append(...nodes); }
  addEventListener(name, listener) { this.listeners[name] = listener; }
  setAttribute() {}
}

test("resource view retains unchanged DOM, filters locally and gates image requests on user action", async () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => new Node(tag), createTextNode: (text) => Object.assign(new Node("text"), { textContent: text }) };
  try {
    const { mountResources } = await import("../lib/app/web/public/app/views/shell/resources.js");
    const container = new Node("div");
    const state = { projects: [], agent: { id: "one" }, blocks: [{ text: "![Chart](https://example.com/image)" }], nodes: [] };
    mountResources(container, "media", state);
    const root = container.children[0];
    const list = root.children[3];
    const row = list.children[0];
    expect(row.children[0].textContent).toBe("Chart");
    expect(row.children.some((node) => node.tagName === "img")).toBe(false);
    mountResources(container, "media", state);
    expect(list.children[0]).toBe(row);
    const show = row.children.find((node) => node.tagName === "button");
    const previousWindow = globalThis.window;
    let opened;
    globalThis.window = { open: (...args) => { opened = args; } };
    try { show.listeners.click(); } finally { if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow; }
    expect(opened).toEqual(["https://example.com/image", "_blank", "noopener,noreferrer"]);
    expect(row.children.some((node) => node.tagName === "img")).toBe(false);
    const search = root.children[2];
    search.value = "missing";
    search.listeners.input();
    expect(list.children[0].textContent).toBe("No matches");
    state.blocks = [];
    search.value = "";
    mountResources(container, "media", state);
    expect(list.children[0].textContent).toBe("No images in this conversation yet");
  } finally { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; }
});

test("system messages contribute no links, file references or media", () => {
  const result = conversationResources([
    { kind: "system", text: "[Internal](https://internal.example) `skills/guide.md` ![Internal image](images/internal.png)", attachments: [{ name: "internal.png", mime: "image/png", url: "media/key/0/1/version" }] },
    { kind: "user", text: "https://user.example" },
    { kind: "text", text: "https://assistant.example" },
  ]);
  expect(result.links.map((item) => item.destination)).toEqual(["https://user.example", "https://assistant.example"]);
  expect(result.links.map((item) => item.sources)).toEqual([[1], [2]]);
  expect(result.media).toEqual([]);
});

test("context search finds related message text and navigates the matching occurrence", async () => {
  const { resourceSearchSource } = await import("../lib/app/web/public/app/logic/conversation-resources.js");
  const result = conversationResources([
    { kind: "system", text: "secret internal accounting https://example.com" },
    { kind: "user", text: "Deployment guide\n\nSeveral paragraphs later.\n\nhttps://example.com" },
    { kind: "text", text: "Quarterly accounting reference: https://example.com" },
  ]);
  const entry = result.links[0];
  expect(resourceSearchSource(entry, "deployment guide")).toBe(1);
  expect(resourceSearchSource(entry, "ACCOUNTING example.com")).toBe(2);
  expect(resourceSearchSource(entry, "deployment accounting")).toBeNull();
  expect(resourceSearchSource(entry, "secret internal")).toBeNull();
  expect(resourceSearchSource(entry, "")).toBe(1);
});

test("context search follows edits and includes tool result explanations", async () => {
  const { resourceSearchSource } = await import("../lib/app/web/public/app/logic/conversation-resources.js");
  const block = { kind: "tool", output: "Connection troubleshooting https://example.com" };
  expect(resourceSearchSource(conversationResources([block]).links[0], "troubleshooting")).toBe(0);
  block.output = "Release notes https://example.com";
  const entry = conversationResources([block]).links[0];
  expect(resourceSearchSource(entry, "troubleshooting")).toBeNull();
  expect(resourceSearchSource(entry, "release")).toBe(0);
});

test("compacted resources remain indexed and searchable without transcript duplication", () => {
  const blocks = [{ kind: "system", text: "system", resources: [{
    text: "Earlier diagram [Chart](./chart.svg) https://example.com/archive",
    attachments: [{ name: "photo.png", mime: "image/png", url: "media/key/0/1/version" }],
  }] }, { kind: "text", text: "Summary without links", done: true }];
  const result = conversationResources(blocks);
  expect(result.links.map((entry) => entry.destination)).toEqual(["https://example.com/archive"]);
  expect(result.media).toHaveLength(2);
  expect(result.links[0].contexts[0].text).toContain("earlier diagram");
  expect(blocks).toHaveLength(2);
});

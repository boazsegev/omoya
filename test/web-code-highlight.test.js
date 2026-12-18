import { test, expect } from "bun:test";
import { createHighlighter } from "../lib/app/tui/code-highlight.js";
import { staticAssets } from "../lib/app/web/host.js";

const source = await Bun.file("lib/app/web/public/code-highlight.js").text();
const { highlightCode, loadExternalHighlighter } = new Function("createHighlighter", "document", source.replace(/^import .*;\n/, "").replaceAll("export function", "function") + "\nreturn { highlightCode, loadExternalHighlighter };")(createHighlighter, {
  head: { append(script) { queueMicrotask(() => script.onerror()); } },
  createElement() { return { remove() {} }; },
});

test("browser fallback shares TUI token ranges and preserves escaped source", () => {
  const text = 'const n = 42; // <script>\n"hello & goodbye"';
  const html = highlightCode(text, "javascript");
  expect(html).toContain('<span class="hljs-keyword">const</span>');
  expect(html).toContain('<span class="hljs-number">42</span>');
  expect(html).toContain('<span class="hljs-comment">// &lt;script&gt;</span>');
  expect(html).toContain('<span class="hljs-string">&quot;hello &amp; goodbye&quot;</span>');
  expect(highlightCode("# comment", "python")).toContain('class="hljs-comment"');
  expect(highlightCode("plain <text>", "text")).toBe("plain &lt;text&gt;");
  expect(highlightCode("int count;", "c")).toContain('<span class="hljs-type">int</span>');
  expect(highlightCode("namespace example {}", "cpp")).toContain('<span class="hljs-keyword">namespace</span>');
  expect(highlightCode("/* a\n<b> */", "c")).toBe('<span class="hljs-comment">/* a</span>\n<span class="hljs-comment">&lt;b&gt; */</span>');
  expect(highlightCode("# ignore objects", "ignore")).toContain('class="hljs-comment"');
});

test("external load failure rejects cleanly and shares one bounded load", async () => {
  const first = loadExternalHighlighter();
  expect(loadExternalHighlighter()).toBe(first);
  await expect(first).rejects.toThrow("Highlighter unavailable");
});

test("browser tokenizer route serves the existing TUI implementation", () => {
  expect(staticAssets().get("/code-tokenizer.js")).toContain("export function createHighlighter");
});

import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";

/** Load the module with the browser globals its shared state reads at import time. */
async function codeBlocks() {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
  globalThis.matchMedia = () => ({ matches: false });
  try { return await import("../lib/app/web/public/app/code-blocks.js"); }
  finally { if (previous) Object.defineProperty(globalThis, "matchMedia", previous); else delete globalThis.matchMedia; }
}

test("Markdown fences open rendered, text fences offer rendering, and code never does", async () => {
  const { fenceView } = await codeBlocks();
  for (const lang of ["md", "markdown", "Markdown"]) expect(fenceView(lang)).toBe("rendered");
  for (const lang of ["", undefined, "text", "txt", "plaintext"]) expect(fenceView(lang)).toBe("source");
  for (const lang of ["js", "diff", "mermaid", "mdx", "textile"]) expect(fenceView(lang)).toBeNull();
});

test("the saved wrapping choice applies to the page, and lines wrap by default", async () => {
  const { applyCodeWrap } = await codeBlocks();
  const keys = ["document", "localStorage"];
  const previous = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  const classes = {};
  let saved = null;
  const define = (key, value) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  define("document", { documentElement: { classList: { toggle: (name, on) => { classes[name] = on; } } } });
  define("localStorage", { getItem: () => saved });
  try {
    applyCodeWrap();
    expect(classes["code-nowrap"]).toBe(false);
    saved = "off";
    applyCodeWrap();
    expect(classes["code-nowrap"]).toBe(true);
  } finally { for (const [index, key] of keys.entries()) if (previous[index]) Object.defineProperty(globalThis, key, previous[index]); else delete globalThis[key]; }
});

test("code wraps unless the page opts out", async () => {
  const css = await readFile(new URL("../lib/app/web/public/style.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.md pre\.md-code code \{[^}]*white-space: pre-wrap; overflow-wrap: anywhere;/);
  expect(css).toMatch(/\.code-nowrap \.md pre\.md-code code \{ white-space: pre;/);
});

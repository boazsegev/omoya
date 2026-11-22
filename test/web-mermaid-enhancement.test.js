import { expect, test } from "bun:test";
import { enhanceMermaid, mermaidPalette, diagramDimensions } from "../lib/app/web/public/mermaid.js";

test("empty containers do not create an optional frame", async () => {
  await expect(enhanceMermaid({ querySelectorAll: () => [] })).resolves.toBeUndefined();
});

test("non-browser optional enhancement preserves original content", async () => {
  let replaced = false;
  const node = { dataset: { mermaidSource: "unknown chart" }, replaceChildren: () => { replaced = true; } };
  await enhanceMermaid({ querySelectorAll: () => [node], contains: () => true });
  expect(replaced).toBe(false);
});

test("optional Mermaid defaults use semantic hex, short hex and computed RGB colors", () => {
  const previous = globalThis.getComputedStyle;
  const colors = { "--fg": "#eeeeee", "--surface": "#101010", "--surface-2": "#202020", "--accent": "rgb(255, 136, 0)", "--ok": "#0a0" };
  globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => colors[name] ?? "" });
  try {
    const palette = mermaidPalette({});
    expect(palette.primaryTextColor).toBe("#eeeeee");
    expect(palette.primaryColor).toBe("#202020");
    expect(palette.background).toBe("#101010");
    expect(palette.lineColor).toBe("#ff8800");
    expect(palette.pie1).toBe("#ff8800");
    expect(palette.pie2).toBe("#00aa00");
    colors["--accent"] = "rgb(80 100 120 / 1)";
    expect(mermaidPalette({}).lineColor).toBe("#506478");
    colors["--accent"] = "<style>bad";
    expect(mermaidPalette({}).lineColor).toBe("#4f5bd5");
    colors["--accent"] = "rgb(256, 0, 0)";
    expect(mermaidPalette({}).lineColor).toBe("#4f5bd5");
  } finally { globalThis.getComputedStyle = previous; }
});

test("optional chart canvases use their complete intrinsic height rather than a viewport cap", () => {
  const previous = globalThis.DOMParser;
  let attributes = { viewBox: "0 0 640.5 2400.2", width: "100%" };
  globalThis.DOMParser = class {
    parseFromString() { return { documentElement: { localName: "svg", getAttribute: (name) => attributes[name] ?? null } }; }
  };
  try {
    expect(diagramDimensions("<svg/>")).toEqual({ width: 641, height: 2401 });
    attributes = { width: "900px", height: "3100" };
    expect(diagramDimensions("<svg/>")).toEqual({ width: 900, height: 3100 });
    for (const viewBox of ["0 0 100 Infinity", "0 0 100 1000001", "0 0 0 100"]) {
      attributes = { viewBox };
      expect(diagramDimensions("<svg/>")).toBeNull();
    }
    attributes = { width: "100%", height: "100%" };
    expect(diagramDimensions("<svg/>")).toBeNull();
  } finally { globalThis.DOMParser = previous; }
});

async function withFrames(run) {
  const saved = { document: globalThis.document, window: globalThis.window, getComputedStyle: globalThis.getComputedStyle, MutationObserver: globalThis.MutationObserver };
  const listeners = new Set();
  const frames = [];
  const fallback = { remove() { node.childNodes = node.childNodes.filter((child) => child !== this); } };
  const node = {
    dataset: { mermaidSource: "flowchart TD\nA --> B" }, childNodes: [fallback], isConnected: true,
    append(frame) { this.childNodes.push(frame); },
    querySelector() { return this.childNodes.find((child) => child !== fallback) ?? null; },
  };
  const root = { querySelectorAll: () => [node], contains: () => node.isConnected };
  const observers = [];
  globalThis.MutationObserver = class {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  };
  globalThis.window = {
    addEventListener(type, listener) { if (type === "message") listeners.add(listener); },
    removeEventListener(type, listener) { if (type === "message") listeners.delete(listener); },
  };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
  globalThis.document = {
    documentElement: {},
    createElement() {
      const attributes = {};
      const messages = [];
      const errors = new Set();
      const frame = {
        attributes, messages,
        contentWindow: { postMessage(data, origin) { messages.push({ data, origin }); } },
        classList: { remove() {} },
        setAttribute(name, value) { attributes[name] = value; },
        removeAttribute(name) { delete attributes[name]; },
        addEventListener(type, callback) { if (type === "error") errors.add(callback); },
        removeEventListener(type, callback) { if (type === "error") errors.delete(callback); },
        remove() { node.childNodes = node.childNodes.filter((child) => child !== this); },
        fail() { for (const callback of errors) callback(); },
      };
      frames.push(frame);
      return frame;
    },
  };
  function message(frame, data, overrides = {}) {
    for (const listener of [...listeners]) listener({ source: frame.contentWindow, origin: "null", data: { channel: "omoya-mermaid", ...data }, ...overrides });
  }
  try {
    await run({ node, root, frames, fallback, message, listeners, observers });
  } finally {
    for (const frame of frames) frame.fail();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[name]; else globalThis[name] = value;
    }
  }
}

test("external frame handshake preserves fallback until a source-validated render succeeds", async () => {
  await withFrames(async ({ node, root, frames, fallback, message, listeners, observers }) => {
    const result = enhanceMermaid(root, { project: "selected project" });
    const frame = frames[0];
    expect(frame.src).toEndWith("/mermaid-frame.html");
    expect(frame.srcdoc).toBeUndefined();
    expect(frame.attributes.sandbox).toBe("allow-scripts");
    expect(node.childNodes).toContain(fallback);
    expect(node.dataset.mermaidStatus).toBe("loading");
    message(frame, { type: "ready" }, { source: {} });
    message(frame, { type: "ready" }, { origin: "http://foreign.example" });
    expect(frame.messages).toHaveLength(0);
    message(frame, { type: "ready" });
    expect(frame.messages).toHaveLength(1);
    const request = frame.messages[0].data;
    expect(request.source).toBe(node.dataset.mermaidSource);
    expect(new URL(request.moduleURL).searchParams.get("project")).toBe("selected project");
    message(frame, { type: "result", generation: request.generation + 1, ok: true, width: 50, height: 50 });
    expect(node.childNodes).toContain(fallback);
    message(frame, { type: "result", generation: request.generation, ok: true, width: 900.2, height: 3100.1 });
    await result;
    expect(node.childNodes).toEqual([frame]);
    expect(frame.width).toBe("901");
    expect(frame.height).toBe("3101");
    expect(node.dataset.mermaidStatus).toBe("ready");
    expect(listeners.size).toBe(0);
    expect(observers.every((observer) => observer.disconnected)).toBe(true);
  });
});

test("missing modules, render errors and invalid canvas sizes preserve fallback and release resources", async () => {
  for (const response of [{ ok: false }, { ok: true, width: Infinity, height: 100 }, { ok: true, width: "900", height: 100 }, { ok: true, width: 100, height: 1_000_001 }]) {
    await withFrames(async ({ node, root, frames, fallback, message, listeners, observers }) => {
      const result = enhanceMermaid(root);
      const frame = frames[0];
      message(frame, { type: "ready" });
      message(frame, { type: "result", generation: frame.messages[0].data.generation, ...response });
      await result;
      expect(node.childNodes).toEqual([fallback]);
      expect(node.dataset.mermaidStatus).toBe("unavailable");
      expect(listeners.size).toBe(0);
      expect(observers[0].disconnected).toBe(true);
    });
  }
});

test("theme rerenders cancel stale frames and keep the previous successful diagram on failure", async () => {
  await withFrames(async ({ node, root, frames, message, listeners }) => {
    const first = enhanceMermaid(root);
    const stale = frames[0];
    const second = enhanceMermaid(root);
    await first;
    const current = frames[1];
    message(stale, { type: "ready" });
    expect(stale.messages).toHaveLength(0);
    message(current, { type: "ready" });
    message(current, { type: "result", generation: current.messages[0].data.generation, ok: true, width: 900, height: 3100 });
    await second;
    const rerender = enhanceMermaid(root);
    expect(node.childNodes).toContain(current);
    frames[2].fail();
    await rerender;
    expect(node.childNodes).toEqual([current]);
    expect(node.dataset.mermaidStatus).toBe("ready");
    expect(listeners.size).toBe(0);
  });
});

test("detaching a pending chart removes its frame and message observer immediately", async () => {
  await withFrames(async ({ node, root, frames, fallback, listeners, observers }) => {
    const result = enhanceMermaid(root);
    node.isConnected = false;
    observers[0].callback();
    await result;
    expect(node.childNodes).toEqual([fallback]);
    expect(listeners.size).toBe(0);
    expect(observers[0].disconnected).toBe(true);
    expect(frames).toHaveLength(1);
  });
});

test("diagram styles do not cap height or shrink wide charts into the viewport", async () => {
  const css = await Bun.file("lib/app/web/public/mermaid.css").text();
  expect(css).toContain("overflow-x: auto");
  for (const selector of [".md-diagram > svg", ".md-diagram-frame"]) {
    const rule = css.slice(css.indexOf(`${selector} {`)).split("}")[0];
    expect(rule).toContain("margin-inline: auto");
  }
  expect(css).not.toMatch(/(?:max-)?(?:block-size|height):\s*\d/);
  expect(css).not.toContain("inline-size: 100%");
  expect(css).toContain(".md-diagram-frame-pending");
  expect(css).toContain("background: transparent");
  // A mismatched iframe/document scheme can force an opaque browser canvas.
  expect(css).toContain("color-scheme: light");
  const frameDocument = await Bun.file("lib/app/web/public/mermaid-frame.html").text();
  expect(frameDocument).toContain("html{color-scheme:light}");
  expect(frameDocument).toContain("background:transparent");
  const runner = await Bun.file("lib/app/web/public/mermaid-frame.js").text();
  expect(runner).toContain('rendered.style.background = "transparent"');
  expect(runner).not.toContain("document.body.style.background = palette.background");
  const script = await Bun.file("lib/app/web/public/mermaid.js").text();
  expect(script).toContain("frame.height = String(dimensions.height)");
  expect(script).toContain("frame.width = String(dimensions.width)");
  expect(script).not.toContain("srcdoc");
});

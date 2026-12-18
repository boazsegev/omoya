import { expect, test } from "bun:test";
import { session } from "../lib/app/web/public/app/orchestrators/session.js";
test("hello refreshes the version and sidebar while transitioning between empty and populated history", () => {
  const invalidations = [];
  const histories = [];
  const ctx = {
    state: { agent: null, blocks: [{ kind: "text", text: "stale" }], composerByAgent: new Map(), version: "old" },
    showThrottle() {},
    setHistory: (history, preserveRows) => {
      histories.push({ history, preserveRows });
      ctx.state.blocks = history;
    },
    invalidate: (region) => invalidations.push(region),
  };
  session.packets.hello(ctx, { version: "0.3.2" });
  expect(ctx.state.version).toBe("0.3.2");
  expect(ctx.state.blocks).toEqual([]);
  expect(histories).toEqual([{ history: [], preserveRows: false }]);
  expect(invalidations).toContain("sidebar");

  const agent = { id: "one", project: "project" };
  const history = [{ kind: "text", text: "previous answer", done: true }];
  invalidations.length = 0;
  session.packets.hello(ctx, { agent, history });
  expect(ctx.state.version).toBeNull();
  expect(ctx.state.agent).toBe(agent);
  expect(ctx.state.blocks).toBe(history);
  expect(histories.at(-1)).toEqual({ history, preserveRows: false });
  expect(invalidations).toContain("sidebar");

  session.packets.hello(ctx, { agent: { ...agent }, history: [] });
  expect(ctx.state.blocks).toEqual([]);
  expect(histories.at(-1)).toEqual({ history: [], preserveRows: true });

  session.packets.hello(ctx, { agent, history });
  expect(histories.at(-1)).toEqual({ history, preserveRows: true });
  const historyCalls = histories.length;
  session.packets.hello(ctx, { agent: { ...agent } });
  expect(histories).toHaveLength(historyCalls);
  expect(ctx.state.blocks).toBe(history);
  session.packets.hello(ctx, {});
  expect(ctx.state.agent).toBeNull();
  expect(ctx.state.blocks).toEqual([]);
  expect(histories.at(-1)).toEqual({ history: [], preserveRows: false });
});

test("model settings refresh the already mounted welcome without replacing it", async () => {
  const previousMatchMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: () => ({ matches: false }) });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "", userAgent: "" } });
  const { state } = await import("../lib/app/web/public/app/state.js");
  const { syncWelcome } = await import("../lib/app/web/public/app/views/transcript/transcript.js");
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const previousSettings = state.settings;
  const previousBlocks = state.blocks;
  let login = { remove: () => { login = null; } };
  const lead = { textContent: "Pick a model or sign in to an endpoint to begin.", after: (node) => { login = node; } };
  const welcome = { nextElementSibling: null, querySelector: (selector) => selector === ".empty-lead" ? lead : selector === ".primary-button" ? login : null };
  const transcript = { querySelector: () => welcome, insertBefore: () => { throw new Error("welcome remounted"); } };
  Object.defineProperty(globalThis, "document", { configurable: true, value: { querySelector: () => transcript, createElement: (tag) => ({ tagName: tag, className: "", append() {}, addEventListener() {} }), createTextNode: (text) => ({ textContent: text }) } });
  const invalidations = [];
  const ctx = { state, invalidate: (region) => invalidations.push(region) };
  try {
    state.blocks = [];
    state.settings = { ...previousSettings, endpoint: null, model: null };
    session.packets.settings(ctx, { endpoint: "acme", model: "pro" });
    expect(invalidations).toContain("transcript");
    syncWelcome();
    expect(lead.textContent).toBe("Talking to acme/pro");
    expect(login).toBeNull();
    session.packets.settings(ctx, { endpoint: "acme", model: "mini" });
    syncWelcome();
    expect(lead.textContent).toBe("Talking to acme/mini");
    invalidations.length = 0;
    session.packets.settings(ctx, { endpoint: "acme", model: "mini", safe: true });
    expect(invalidations).not.toContain("transcript");
    session.packets.settings(ctx, { endpoint: null, model: null });
    syncWelcome();
    expect(lead.textContent).toBe("Pick a model or sign in to an endpoint to begin.");
    expect(login?.className).toBe("primary-button");
  } finally {
    state.settings = previousSettings;
    state.blocks = previousBlocks;
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
    else delete globalThis.document;
    if (previousMatchMedia) Object.defineProperty(globalThis, "matchMedia", previousMatchMedia);
    else delete globalThis.matchMedia;
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("a new chat offers every catalog prompt", async () => {
  const names = ["document", "matchMedia", "navigator"];
  const previous = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  const node = (tag) => ({ tag, children: [], append(...items) { this.children.push(...items); }, setAttribute() {}, addEventListener() {} });
  let mounted;
  const transcript = { querySelector: () => null, insertBefore: (item) => { mounted = item; } };
  const fakes = [
    { querySelector: () => transcript, createElement: node, createElementNS: (_, tag) => node(tag), createTextNode: (text) => ({ text }) },
    () => ({ matches: false }),
    { platform: "", userAgent: "" },
  ];
  names.forEach((name, i) => Object.defineProperty(globalThis, name, { configurable: true, value: fakes[i] }));
  const { state } = await import("../lib/app/web/public/app/state.js");
  const { syncWelcome } = await import("../lib/app/web/public/app/views/transcript/transcript.js");
  const { catalog, blocks } = state;
  const prompts = Array.from({ length: 20 }, (_, i) => `prompt-${i}`);
  try {
    state.blocks = [];
    state.catalog = { ...catalog, prompts };
    syncWelcome();
    const tips = mounted.children.find((item) => item.className === "empty-tips");
    expect(tips.children.map((item) => item.children[0].text)).toEqual(prompts.map((name) => `/${name}`));
  } finally {
    Object.assign(state, { catalog, blocks });
    names.forEach((name, i) => previous[i] ? Object.defineProperty(globalThis, name, previous[i]) : delete globalThis[name]);
  }
});

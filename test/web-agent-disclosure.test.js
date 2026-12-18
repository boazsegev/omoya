import { expect, test } from "bun:test";

function node(tag, text = "") {
  return {
    tagName: tag, textContent: text, children: [], attributes: {}, listeners: {},
    style: { setProperty() {} },
    append(...children) { this.children.push(...children); },
    prepend(...children) { this.children.unshift(...children); },
    setAttribute(key, value) { this.attributes[key] = value; },
    addEventListener(type, listener) { this.listeners[type] = listener; },
  };
}
function find(root, className) {
  if (root.className?.split(" ").includes(className)) return root;
  for (const child of root.children) {
    const found = find(child, className);
    if (found) return found;
  }
}

test("parent disclosure preserves nested choices and hidden descendant activity without switching agents", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  const media = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.document = {
    querySelector() { return null; },
    createElement: (tag) => node(tag),
    createElementNS: (_namespace, tag) => node(tag),
    createTextNode: (text) => node("text", text),
  };
  let state;
  let saved;
  try {
    ({ state } = await import("../lib/app/web/public/app/state.js"));
    const { sessionAgent, mount } = await import("../lib/app/web/public/app/views/shell/shell.js");
    saved = state.agentChildrenCollapsed;
    state.agentChildrenCollapsed = new Set();
    const messages = [];
    mount(null, { emit: (type, payload) => messages.push({ type, payload }) });
    const agent = { id: "parent", project: "/one", busy: true, state: "idle", children: [
      { id: "child", project: "/one", children: [{ id: "grandchild", busy: true, waitingForUser: true }] },
    ] };
    let tree = sessionAgent(agent, 0);
    const disclosure = find(tree, "agent-disclosure");
    expect(disclosure.attributes["aria-expanded"]).toBe("true");
    expect(find(tree, "agent-status").attributes["aria-label"]).toBe("Status: working");
    const nested = tree.children[1].children[0];
    find(nested, "agent-disclosure").listeners.click();
    disclosure.listeners.click();
    expect(tree.children[1].hidden).toBe(true);
    expect(disclosure.attributes["aria-expanded"]).toBe("false");
    expect(messages).toEqual([]);
    tree = sessionAgent(agent, 0);
    expect(tree.children[1].hidden).toBe(true);
    const team = find(tree, "agent-team");
    expect(team.attributes["aria-label"]).toContain("Child agents working");
    expect(team.attributes["aria-label"]).toContain("waiting for your response");
    expect(find(team, "working-word").textContent).toBe("Team");
    // Clicking a status or alert badge selects the agent: badges live inside the select button.
    const flagged = find(sessionAgent({ ...agent, waitingForUser: true }, 0), "session-item");
    expect(find(find(flagged, "agent-status"), "response-warning")).toBeDefined();
    expect(find(find(flagged, "agent-team"), "response-warning")).toBeDefined();
    find(tree, "agent-disclosure").listeners.click();
    expect(tree.children[1].hidden).toBe(false);
    expect(tree.children[1].children[0].children[1].hidden).toBe(true);
    expect(sessionAgent({ ...agent, project: "/two" }, 0).children[1].hidden).toBe(false);
    find(tree, "session-item").listeners.click();
    expect(messages.at(-1)).toEqual({ type: "server", payload: { type: "session.switch", agentId: "parent", project: "/one" } });
    agent.children[0].children[0].busy = false;
    const waiting = sessionAgent(agent, 0);
    expect(find(find(waiting, "agent-team"), "working-word")).toBeUndefined();
    agent.children[0].children[0].waitingForUser = false;
    expect(find(sessionAgent(agent, 0), "agent-team")).toBeUndefined();
    const leaf = sessionAgent({ id: "leaf" }, 0);
    expect(find(leaf, "agent-disclosure")).toBeUndefined();
  } finally {
    if (state && saved) state.agentChildrenCollapsed = saved;
    if (original) Object.defineProperty(globalThis, "document", original);
    else delete globalThis.document;
    if (media) Object.defineProperty(globalThis, "matchMedia", media);
    else delete globalThis.matchMedia;
  }
});

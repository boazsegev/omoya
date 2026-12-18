import { expect, test } from "bun:test";

function node(tag, text = "") {
  const listeners = new Map();
  return {
    tagName: tag.toUpperCase(), className: "", textContent: text, children: [], listeners, style: { setProperty() {} },
    classList: { contains() { return false; } },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = [...children]; },
    setAttribute() {}, addEventListener(type, listener) { listeners.set(type, listener); },
    querySelectorAll(selector) {
      return this.children.flatMap((child) => child?.querySelectorAll ? [
        ...(child.className.split(" ").includes(selector.slice(1)) ? [child] : []),
        ...child.querySelectorAll(selector),
      ] : []);
    },
  };
}

test("agent project headings add with that project's last model without opening menus or toggling", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  const originalMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
  globalThis.matchMedia = () => ({ matches: false });
  const lists = node("div");
  const messages = [];
  globalThis.document = {
    addEventListener() {},
    querySelector: (selector) => selector === "#sidebar-lists" ? lists : null,
    createElement: (tag) => node(tag), createElementNS: (_namespace, tag) => node(tag), createTextNode: (text) => node("text", text), activeElement: null,
  };
  const { state } = await import("../lib/app/web/public/app/state.js");
  const { mount, updateSidebar } = await import("../lib/app/web/public/app/views/shell/shell.js");
  const saved = { projects: state.projects, sessions: state.sessions, scope: state.scope, sessionOpen: state.sessionOpen };
  state.scope = "all";
  state.sessionOpen = new Set();
  state.projects = [{ name: "Alpha", path: "/alpha", lastModel: "one/model" }, { name: "Beta", path: "/beta", lastModel: "two/model" }];
  state.sessions = { totals: { "/alpha": 24, "/beta": 12 }, agents: [{ id: "a", project: "/alpha" }, { id: "b", project: "/beta" }], recent: [{ id: "s", project: "/alpha", name: "Release planning", preview: "Review the checklist", messages: 3 }, { id: "unnamed", project: "/alpha", preview: "An unnamed conversation" }, { id: "empty", project: "/beta" }] };
  mount(null, { emit: (type, payload) => messages.push({ type, payload }) });
  try {
    updateSidebar();
    const sections = lists.querySelectorAll(".project-sessions");
    expect(sections.map((section) => section.open)).toEqual([true, true, false, false]);
    expect(lists.children[1].children[0].children[1].textContent).toBe("36");
    expect(sections.slice(2).map((section) => section.children[0].children.at(-1).textContent)).toEqual(["24", "12"]);
    sections[2].open = true;
    sections[2].listeners.get("toggle")();
    updateSidebar();
    expect(lists.querySelectorAll(".project-sessions").map((section) => section.open)).toEqual([true, true, true, false]);
    const sessions = lists.querySelectorAll(".recent-item");
    expect(sessions[0].children.map((child) => child.textContent)).toEqual([
      "Release planning", expect.stringContaining("3 msg"), "Review the checklist",
    ]);
    expect(sessions[0].children.map((child) => child.className)).toEqual(["recent-title", "recent-meta", "recent-preview"]);
    expect(sessions[1].children[0].textContent).toBe("An unnamed conversation");
    expect(sessions[1].children).toHaveLength(2);
    expect(sessions[2].children[0].textContent).toBe("empty");
    expect(sessions[2].children).toHaveLength(2);
    const markers = lists.querySelectorAll(".disclosure-chevron");
    expect(markers).toHaveLength(4);
    for (const marker of markers) {
      expect(marker.children[0].tagName).toBe("SVG");
      expect(marker.children[0].children[0].tagName).toBe("PATH");
    }
    const buttons = lists.querySelectorAll(".project-agent-add");
    expect(buttons).toHaveLength(2);
    for (let i = 0; i < buttons.length; i++) {
      const event = { prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
      buttons[i].listeners.get("click")(event);
      expect(event.prevented).toBe(true);
      expect(event.stopped).toBe(true);
    }
    expect(messages).toEqual([
      { type: "server", payload: { type: "session.add", project: "/alpha", model: "one/model" } },
      { type: "server", payload: { type: "session.add", project: "/beta", model: "two/model" } },
    ]);
  } finally {
    Object.assign(state, saved);
    if (original) Object.defineProperty(globalThis, "document", original); else delete globalThis.document;
    if (originalMedia) Object.defineProperty(globalThis, "matchMedia", originalMedia); else delete globalThis.matchMedia;
  }
});

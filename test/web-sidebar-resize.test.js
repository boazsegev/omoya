import { expect, test } from "bun:test";
import { mountSidebarResize } from "../lib/app/web/public/app/views/shell/sidebar-resize.js";

test("sidebar resizing clamps pointer and keyboard input to the original composer boundary", () => {
  const previous = Object.fromEntries(["document", "window", "ResizeObserver", "MutationObserver"].map((key) => [key, globalThis[key]]));
  const listeners = {};
  const attributes = {};
  const classes = new Set(["sidebar-open"]);
  let currentWidth = 280;
  const handle = {
    setAttribute: (name, value) => { attributes[name] = value; },
    getAttribute: (name) => attributes[name],
    addEventListener: (name, listener) => { listeners[name] = listener; },
    focus() {}, setPointerCapture() {}, hasPointerCapture: () => false,
  };
  const shell = {
    classList: { contains: (name) => classes.has(name), add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
    style: { setProperty: (_, value) => { currentWidth = Number.parseFloat(value); }, removeProperty: () => { currentWidth = 280; } },
    getBoundingClientRect: () => ({ left: 0 }),
    querySelector: () => ({ getBoundingClientRect: () => ({ left: 420 }) }),
  };
  try {
    globalThis.document = { createElement: () => handle };
    globalThis.window = { matchMedia: () => ({ matches: true }) };
    globalThis.ResizeObserver = class { observe() {} };
    globalThis.MutationObserver = class { observe() {} };
    mountSidebarResize(shell, { append() {}, getBoundingClientRect: () => ({ width: currentWidth }) });
    const key = (value) => listeners.keydown({ key: value, preventDefault() {} });
    expect(currentWidth).toBe(280);
    key("End");
    expect(currentWidth).toBe(404);
    key("ArrowRight");
    expect(currentWidth).toBe(404);
    key("Home");
    key("ArrowLeft");
    expect(currentWidth).toBe(280);
    listeners.pointerdown({ button: 0, isPrimary: true, pointerId: 1, clientX: 280, preventDefault() {} });
    listeners.pointermove({ pointerId: 1, clientX: 1000 });
    expect(currentWidth).toBe(404);
    listeners.pointercancel({ pointerId: 1 });
    expect(classes.has("sidebar-resizing")).toBe(false);
    expect(attributes["aria-valuemax"]).toBe("404");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
});

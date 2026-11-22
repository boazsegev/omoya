import { test, expect } from "bun:test";
import { fileAction, fileUrl, bindFileLink, openFile, revealFile } from "../lib/app/web/public/file-opening.js";

test("shared file actions preserve native preview links and identical sidebar navigation", async () => {
  const previousLocation = globalThis.location;
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const opened = [];
  const requests = [];
  try {
    globalThis.location = { href: "http://localhost/group:work/" };
    globalThis.window = { open: (...args) => opened.push(args) };
    globalThis.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      return Response.json({});
    };
    const target = { project: "A & B", path: "docs/photo one.png" };
    for (const kind of ["image", "markdown", "javascript", "html"]) {
      const metadata = { kind, revealSupported: true };
      const link = {};
      bindFileLink(link, target, metadata);
      await openFile(target, metadata);
      expect(opened.at(-1)[0]).toBe(link.href);
      expect(link.rel).toBe("noopener noreferrer");
      expect(new URL(link.href).searchParams.get("project")).toBe(target.project);
    }
    expect(requests).toHaveLength(0);
    const metadata = { kind: null, revealSupported: true };
    let click;
    const link = { addEventListener: (_type, handler) => { click = handler; } };
    bindFileLink(link, target, metadata);
    await click({ preventDefault() {} });
    await openFile(target, metadata);
    await revealFile(target);
    expect(requests).toHaveLength(3);
    for (const request of requests) {
      expect(request.url).toBe(fileUrl("reveal", target).href);
      expect(request.options.method).toBe("POST");
      expect(JSON.parse(request.options.body)).toEqual({ path: target.path });
    }
    expect(fileAction({ kind: null, revealSupported: false })).toBeNull();
    await openFile(target, { kind: null, revealSupported: false });
    expect(requests).toHaveLength(3);
    globalThis.fetch = async () => Response.json({ error: "Explorer unavailable" }, { status: 400 });
    await expect(revealFile(target)).rejects.toThrow("Explorer unavailable");
  } finally {
    globalThis.location = previousLocation;
    globalThis.window = previousWindow;
    globalThis.fetch = previousFetch;
  }
});

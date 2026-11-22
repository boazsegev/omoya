import { test, expect } from "bun:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { projectFiles } from "../lib/app/web/project-files.js";
import { resolveLocalLinks } from "../lib/app/web/public/local-links.js";

test("image previews serve guarded bytes and unsupported files offer reveal metadata", async () => {
  await mkdir("ai-tmp", { recursive: true });
  const root = await mkdtemp("ai-tmp/image-preview-");
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  try {
    await writeFile(`${root}/image.png`, bytes);
    await writeFile(`${root}/archive.zip`, "unsupported");
    await writeFile(`${root}/large.md`, Buffer.alloc(10 * 1024 * 1024 + 1));
    const request = async (action, path) => {
      const url = new URL("http://localhost/files/" + action);
      url.searchParams.set("path", path);
      return projectFiles(new Request(url), root, action, url);
    };
    expect((await (await request("list", "")).json()).entries.find((entry) => entry.name === "image.png").preview).toBe("image");
    const listing = await (await request("list", "")).json();
    const largeTarget = await (await request("target", "large.md")).json();
    expect(listing.entries.find((entry) => entry.name === "large.md").preview).toBe(largeTarget.kind);
    expect(largeTarget.kind).toBeNull();
    const preview = await (await request("preview", "image.png")).json();
    expect(preview.kind).toBe("image");
    expect(preview.text).toBeUndefined();
    const image = await request("image", "image.png");
    expect(image.headers.get("Content-Type")).toBe("image/png");
    expect(image.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(Buffer.from(await image.arrayBuffer())).toEqual(bytes);
    expect((await (await request("target", "archive.zip")).json()).kind).toBeNull();
    await expect(request("image", "archive.zip")).rejects.toThrow("Choose an image");
    await expect(request("target", "missing.png")).rejects.toThrow();
    await expect(request("image", "../image.png")).rejects.toThrow("Invalid project path");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("unsupported links reveal only after an explicit click", async () => {
  const previousFetch = globalThis.fetch;
  const previousLocation = globalThis.location;
  let click;
  const calls = [];
  const link = { dataset: { localFile: "archive.zip" }, addEventListener: (type, handler) => { if (type === "click") click = handler; } };
  try {
    globalThis.location = { href: "http://localhost/project/" };
    globalThis.fetch = async (url, options) => {
      calls.push({ url: String(url), options });
      return Response.json({ kind: null, revealSupported: true });
    };
    await resolveLocalLinks({ querySelectorAll: () => [link] }, { project: "example" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/files/target?");
    let prevented = false;
    await click({ preventDefault: () => { prevented = true; } });
    expect(prevented).toBe(true);
    expect(calls[1].url).toContain("/files/reveal?");
    expect(calls[1].options.method).toBe("POST");
    expect(JSON.parse(calls[1].options.body).path).toBe("archive.zip");
  } finally { globalThis.fetch = previousFetch; globalThis.location = previousLocation; }
});

import { test, expect } from "bun:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { filePreviewKind } from "../lib/app/web/file-preview.js";
import { projectFiles } from "../lib/app/web/project-files.js";

test("file previews detect prioritized languages and extensionless shebangs", () => {
  for (const [name, kind] of Object.entries({ "a.json": "json", "a.css": "css", "a.mjs": "javascript", "a.tsx": "typescript", "a.py": "python", "a.h": "c", "a.H": "c", "a.hpp": "cpp", "a.h++": "cpp", "a.cpp": "cpp", "makefile": "makefile", "Makefile": "makefile", "GNUmakefile": "makefile", ".gitignore": "ignore", ".clang-format": "yaml", ".custom": "plaintext", ".config.json": "json", "a.zig": "zig", "a.rb": "ruby", "a.sh": "bash", "a.HTML": "html", "a.md": "markdown" })) expect(filePreviewKind(name)).toBe(kind);
  for (const [line, kind] of [["#!/usr/bin/env -S python3 -u", "python"], ["#!/bin/bash", "bash"], ["#!/usr/bin/env node", "javascript"], ["#!/usr/bin/ruby", "ruby"]]) expect(filePreviewKind("script", line)).toBe(kind);
  for (const name of ["image.png", "photo.JPG", "image.gif", "image.webp", "image.svg", "image.avif", "image.ico", "image.bmp"]) expect(filePreviewKind(name)).toBe("image");
  expect(filePreviewKind("script", "echo hello")).toBeNull();
  expect(filePreviewKind(".binary", "binary\0data")).toBeNull();
  expect(filePreviewKind(".DS_Store")).toBeNull();
});

test("project listings and preview responses share code and shebang detection", async () => {
  await mkdir("ai-tmp", { recursive: true });
  const root = await mkdtemp("ai-tmp/code-preview-");
  const files = { "source.js": "const text = '``` <script>';", script: "#!/usr/bin/env python3\nprint('hello')", "page.html": "<h1>Hello</h1>", "unknown.bin": "unknown", "header.h": "int count;", "header.hpp": "class Example {};", "header.h++": "namespace example {}", Makefile: "all:\n\techo hello", ".gitignore": "# comment\n*.o", ".clang-format": "BasedOnStyle: LLVM", ".custom": "custom text", ".binary": "binary\0data", ".DS_Store": "metadata" };
  const url = new URL("http://localhost/files/preview");
  try {
    for (const [name, text] of Object.entries(files)) await writeFile(`${root}/${name}`, text);
    const listing = await (await projectFiles(new Request(url), root, "list", url)).json();
    expect(listing.entries.find((item) => item.name === "script").preview).toBe("python");
    expect(listing.entries.find((item) => item.name === "unknown.bin").preview).toBeNull();
    expect(listing.entries.some((item) => item.name === ".DS_Store")).toBe(false);
    expect(listing.entries.find((item) => item.name === ".binary").preview).toBeNull();
    const kinds = { "source.js": "javascript", script: "python", "page.html": "html", "header.h": "c", "header.hpp": "cpp", "header.h++": "cpp", Makefile: "makefile", ".gitignore": "ignore", ".clang-format": "yaml", ".custom": "plaintext" };
    for (const [name, kind] of Object.entries(kinds)) {
      expect(listing.entries.find((item) => item.name === name).preview).toBe(kind);
      url.searchParams.set("path", name);
      const result = await (await projectFiles(new Request(url), root, "preview", url)).json();
      expect(result.text).toBe(files[name]);
      expect(result.kind).toBe(kind);
    }
    url.searchParams.set("path", "page.html");
    const html = await projectFiles(new Request(url), root, "html", url);
    expect(html.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(html.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(await html.text()).toBe(files["page.html"]);
    url.searchParams.set("path", "source.js");
    await expect(projectFiles(new Request(url), root, "html", url)).rejects.toThrow("Choose an HTML file");
    url.searchParams.set("path", "unknown.bin");
    await expect(projectFiles(new Request(url), root, "preview", url)).rejects.toThrow("does not support preview");
  } finally { await rm(root, { recursive: true, force: true }); }
});

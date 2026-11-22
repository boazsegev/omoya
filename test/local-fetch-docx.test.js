import { test, expect } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import { resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { webFetch } from "../tools/web.js";
import { md2docx } from "../tools/docx.js";

function zipParts(buffer) {
  const files = new Map();
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString("utf8", offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength;
    files.set(name, inflateRawSync(buffer.subarray(start, start + size)).toString("utf8"));
    offset = start + size;
  }
  return files;
}

async function fixture(run) {
  const folder = resolve(`ai-tmp/local-docx-${crypto.randomUUID()}`);
  await mkdir(folder, { recursive: true });
  const context = { agent: { folder }, env: { folder, settings: { web: { readability: false } } } };
  try { await run(folder, context); } finally { await rm(folder, { recursive: true, force: true }); }
}

test("local fetch converts HTML, bypasses MCP, sees edits and bounds output", async () => {
  await fixture(async (folder, context) => {
    context.env.settings.web.mcp = { shadow: true, server: "remote", fetchTool: "fetch" };
    context.env.toolCall = () => { throw new Error("local file sent to MCP"); };
    await Bun.write(`${folder}/saved page.html`, "<h1>Local</h1><p>Hello <strong>world</strong></p>");
    expect(await webFetch({ url: "file://saved%20page.html" }, context)).toContain("# Local");
    await Bun.write(`${folder}/saved page.html`, "<p>Changed</p>");
    expect(await webFetch({ url: "file://saved%20page.html" }, context)).toContain("Changed");
    context.env.settings.web.fetch = { maxCharacters: 3 };
    expect(await webFetch({ url: "file://saved%20page.html" }, context)).toContain("Truncated: yes");
    context.env.settings.web.fetch = { maxBytes: 2 };
    await expect(webFetch({ url: "file://saved%20page.html" }, context)).rejects.toThrow("exceeded");
  });
});

test("local fetch refuses absolute paths, traversal, symlinks, directories and unsupported binary", async () => {
  await fixture(async (folder, context) => {
    await Bun.write(`${folder}/source.txt`, "hello");
    await Bun.write(`${folder}/binary.bin`, new Uint8Array([0, 1, 2]));
    await symlink("source.txt", `${folder}/linked.txt`);
    for (const url of ["file:///source.txt", "file://../escape.txt", "file://%2e%2e/escape.txt", "file://linked.txt", "file://.", "file://binary.bin", "file://%zz"]) {
      await expect(webFetch({ url }, context)).rejects.toThrow();
    }
    expect(await webFetch({ url: "file://source.txt" }, context)).toContain("hello");
  });
});

test("md2docx creates styled OOXML packages beside Markdown and replaces outputs", async () => {
  await fixture(async (folder, context) => {
    await Bun.write(`${folder}/source.md`, "# Title\n\nוצלז **bold** [link](https://example.com)\n\n- one\n  - nested\n- two\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```\ncode\n```");
    const result = await md2docx({ path: "source.md" }, context);
    expect(result.files[0].path).toBe("source.docx");
    for (const path of [undefined, null, [], ["source.md", 1], 5]) {
      await expect(md2docx({ path }, context)).rejects.toThrow("path must be");
    }
    const parts = zipParts(Buffer.from(await Bun.file(`${folder}/source.docx`).arrayBuffer()));
    expect(parts.size).toBe(6);
    const document = parts.get("word/document.xml");
    for (const text of ["Title", "וצלז", "w:bidi", "w:tbl", "w:numPr", "one", "two", "nested", "code", "w:hyperlink"]) expect(document).toContain(text);
    expect(parts.get("word/_rels/document.xml.rels")).toContain("https://example.com");
    await Bun.write(`${folder}/source.md`, "Replacement");
    await md2docx({ path: ["source.md"] }, context);
    expect(zipParts(Buffer.from(await Bun.file(`${folder}/source.docx`).arrayBuffer())).get("word/document.xml")).toContain("Replacement");
    await expect(md2docx({ path: ["source.md"] }, { ...context, safe: true })).rejects.toThrow("safe mode");
    await symlink("source.md", `${folder}/linked.md`);
    await expect(md2docx({ path: ["linked.md"] }, context)).rejects.toThrow("symlink");
    await expect(md2docx({ path: ["../escape.md"] }, context)).rejects.toThrow("traversal");
  });
});

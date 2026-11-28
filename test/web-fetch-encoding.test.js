import { test, expect } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { decodeText } from "../tools/web/fetch/encoding.js";
import { packageFetch } from "../tools/web/fetch/index.js";

const legacy = (text) => Uint8Array.from(text, (character) => character.charCodeAt(0));

test("decodes HTML charset and http-equiv declarations regardless of attribute order", () => {
  for (const declaration of ["<meta charset='windows-1252'>", '<META content="text/html; charset=windows-1252" HTTP-EQUIV="Content-Type">']) {
    expect(decodeText(legacy(`${declaration}<p>caf\xe9</p>`), "text/html")).toContain("café");
  }
});

test("decodes XML declarations only for XML media types", () => {
  const bytes = legacy('<?xml version="1.0" encoding="iso-8859-1"?><doc>caf\xe9</doc>');
  for (const type of ["text/xml", "application/xml", "application/xhtml+xml"]) {
    expect(decodeText(bytes, type)).toContain("café");
  }
  expect(decodeText(bytes, "text/plain")).toContain("caf�");
});

test("BOM overrides HTTP charset which overrides document declarations", () => {
  const text = '<meta charset="windows-1251"><p>café</p>';
  expect(decodeText(new TextEncoder().encode(`\ufeff${text}`), "text/html", "text/html; charset=windows-1252")).toBe(text);
  expect(decodeText(legacy('<meta charset="utf-8">caf\xe9'), "text/html", 'text/html; charset="windows-1252"')).toContain("café");
  expect(decodeText(Uint8Array.from([0xff, 0xfe, 0xe9, 0]), "text/plain")).toBe("é");
  expect(decodeText(Uint8Array.from([0xfe, 0xff, 0, 0xe9]), "text/plain")).toBe("é");
});

test("ignores unrelated attributes, comments, scripts and declarations outside bounded prefix", () => {
  for (const prefix of ['<div encoding="windows-1252">', '<!-- <meta charset="windows-1252"> -->', '<script>"<meta charset=windows-1252>"</script>', " ".repeat(1024) + '<meta charset="windows-1252">', '<meta content="text/html; charset=windows-1252">']) {
    expect(decodeText(legacy(`${prefix}caf\xe9`), "text/html")).toContain("caf�");
  }
  expect(decodeText(new TextEncoder().encode("שלום"), "text/plain")).toBe("שלום");
  expect(() => decodeText(legacy('<meta charset="not-an-encoding">'), "text/html")).toThrow("web-fetch unsupported text encoding: not-an-encoding");
});

test("HTTP and local fetch decode legacy HTML before Markdown conversion", async () => {
  const bytes = legacy('<meta charset="windows-1252"><h1>caf\xe9</h1>');
  const settings = { web: { readability: false, fetch: { cacheSeconds: 0 } } };
  const output = await packageFetch({ url: "https://encoding.test/page" }, { env: { settings } }, {
    fetch: async () => new Response(bytes, { headers: { "content-type": "text/html" } }),
    sleep: async () => {},
  });
  expect(output).toContain("# café");
  const folder = resolve(`ai-tmp/fetch-encoding-${crypto.randomUUID()}`);
  await mkdir(folder, { recursive: true });
  try {
    await Bun.write(`${folder}/page.html`, bytes);
    expect(await packageFetch({ url: "file://page.html" }, { agent: { folder }, env: { folder, settings } })).toContain("# café");
  } finally { await rm(folder, { recursive: true, force: true }); }
});

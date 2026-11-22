import { afterEach, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { inspect } from "../tools/file/inspect.js";
import { executeFileReadQuery, executeReadQuery } from "../tools/read/engine.js";
import { isBinary } from "../tools/read/binary.js";

const root = `./ai-tmp/file-inspection-fixes-${process.pid}`;
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
async function setup(files, read = {}) {
  await mkdir(root, { recursive: true });
  for (const [path, content] of Object.entries(files)) await writeFile(`${root}/${path}`, content);
  return { env: { folder: resolve(root), settings: { read } }, io: { fileSupports: () => true } };
}

test("large-file tail reports end-relative provenance and never invents absolute coordinates", async () => {
  const context = await setup({ "tail.txt": "PREFIX MARKER\n" + "ordinary content\n".repeat(1100000) + "UNIQUE TAIL\n" });
  const result = await inspect({ path: "tail.txt", offset: -1, limit: 1 }, context);
  expect(result).toContain("UNIQUE TAIL");
  expect(result).toContain("end-relative lines -1 to -1");
  expect(result).toContain("absolute coordinates unavailable");
  expect(result).not.toContain("lines 1-1");
  expect(result).not.toContain("more:");
  const page = await inspect({ path: "tail.txt", offset: -3, limit: 1 }, context);
  expect(page).toContain("more: offset -2");
});

test("one-line prefix queries classify and select in one bounded engine pass without whole totals", async () => {
  const context = await setup({ "large.txt": "FIRST\n" + "row\n".repeat(1000000) }, { fileBytes: 65536, scanBytes: 65536 });
  const selected = await executeFileReadQuery({ path: "large.txt", offset: 1, limit: 1 }, context);
  expect(selected.payload).toBe("FIRST\n");
  expect(selected.scannedBytes).toBe(65536);
  expect(selected.totals).toBeNull();
  expect(selected.location.total).toBeUndefined();
  expect(selected.location.start).toBe(1);
  expect(selected.complete).toBe(true);
  expect(selected.sourceComplete).toBe(false);
  const result = await inspect({ path: "large.txt", limit: 1 }, context);
  expect(result).toContain("FIRST");
  expect(result).toContain("total unknown; prefix scan");
  expect(result).toContain("more: offset 2");
});

test("valid UTF-8 including controls is text regardless of extension and textual SVG remains source", async () => {
  const context = await setup({ "pretend.png": "plain UTF-8 🙂\n", "source.svg": "<svg><text>source</text></svg>\n", "controls.bin": Buffer.from([0, 1, 2, 3, 4]) });
  for (const path of ["pretend.png", "source.svg", "controls.bin"]) {
    const result = await inspect({ path, lines: true }, context);
    expect(typeof result).toBe("string");
    expect(result).not.toContain("image/");
    expect(result).toContain("lines 1-1 of 1");
  }
  expect(await inspect({ path: "source.svg", lines: true }, context)).toContain("<svg><text>source</text></svg>");
  const controls = await executeReadQuery({ path: "controls.bin" }, context);
  expect(controls.binarySkipped).toBeUndefined();
  expect(controls.payload).toBe("\u0000\u0001\u0002\u0003\u0004");
});

test("readable UTF-16 LE and BE with and without BOM share authoritative text classification", async () => {
  const le = Buffer.from("alpha\nβeta 🙂\n", "utf16le");
  const be = Buffer.from(le).swap16();
  const context = await setup({ "le.data": le, "be.data": be, "le.bin": Buffer.concat([Buffer.from([255, 254]), le]), "be.png": Buffer.concat([Buffer.from([254, 255]), be]), "wide-controls.bin": Buffer.concat([Buffer.from([255, 254]), Buffer.from("\u0000\u0001\u0002\n", "utf16le")]) });
  expect(await inspect({ path: "wide-controls.bin", lines: true }, context)).toContain("\u0000\u0001\u0002\n");
  for (const path of ["le.data", "be.data", "le.bin", "be.png"]) {
    const result = await inspect({ path, lines: true, offset: 2, limit: 1 }, context);
    expect(result).toContain("βeta 🙂\n");
    expect(result).toContain("lines 2-2 of 2");
    expect(result).not.toContain("image/");
  }
});

test("byte-identified raster images ignore misleading extensions while unknown binary never inherits image MIME", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aabcAAAAASUVORK5CYII=", "base64");
  const context = await setup({ "picture.txt": png, "not-image.png": Buffer.from([255, 1, 2, 3, 4]) });
  const image = await inspect({ path: "picture.txt" }, context);
  expect(Array.isArray(image)).toBe(true);
  expect(image[0].mime).toBe("image/png");
  expect(Buffer.from(image[0].content, "base64").equals(png)).toBe(true);
  expect(Array.isArray(await inspect({ path: "picture.txt", lines: true }, context))).toBe(true);
  const bytes = await inspect({ path: "not-image.png" }, context);
  expect(typeof bytes).toBe("string");
  expect(bytes).toContain("application/octet-stream");
  expect(bytes).toContain("ff 01 02 03 04");
});

test("invalid UTF-8 is binary even when the invalid byte follows the initial sample", async () => {
  const context = await setup({ "late.txt": Buffer.concat([Buffer.from("a".repeat(70000)), Buffer.from([255])]) });
  const result = await executeFileReadQuery({ path: "late.txt", info: true }, context);
  expect(result.classification).toBe("binary");
  expect(result.byteCount).toBe(70001);
  await expect(inspect({ path: "late.txt", lines: true, info: true }, context)).rejects.toThrow("lines: false");
  expect(isBinary(Buffer.from([0xc0, 0xaf]))).toBe(true);
  expect(isBinary(Buffer.from([0, 1, 2, 3]))).toBe(false);
});

test("incomplete metadata retains stat facts and marks unavailable text counts independently", async () => {
  const context = await setup({ "large.txt": "row\n".repeat(1000) }, { fileBytes: 64 });
  const result = await inspect({ path: "large.txt", info: true }, context);
  expect(result).toContain("4000 disk bytes");
  expect(result).toContain("modified ");
  expect(result).toContain("selected lines unavailable");
  expect(result).toContain("characters unavailable");
  expect(result).toContain("fileBytes budget exhausted");
  const selected = await inspect({ path: "large.txt", info: true, limit: 1 }, context);
  expect(selected).toContain("1 lines, 4 characters, 4 UTF-8 bytes");
});

test("small binary output budgets emit complete advancing pages instead of an empty retry loop", async () => {
  const content = Buffer.from([255, ...Array.from({ length: 127 }, (_, index) => index)]);
  const context = await setup({ "bytes.data": content }, { outputBytes: 512 });
  let offset = 1;
  const offsets = [];
  for (let page = 0; page < 10; page++) {
    const result = await inspect({ path: "bytes.data", offset }, context);
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(512);
    expect(result).not.toMatch(/bytes \d+-0/);
    for (const row of result.split("\n")) if (/^\d+: /.test(row)) offsets.push(Number(row.split(":")[0]));
    const match = result.match(/more: offset (\d+)/);
    if (!match) break;
    expect(Number(match[1])).toBeGreaterThan(offset);
    offset = Number(match[1]);
  }
  expect(offsets).toEqual([1, 17, 33, 49, 65, 81, 97, 113]);
});

test("an unfinished oversized selected line never becomes a false empty selection", async () => {
  const context = await setup({ "long.txt": "first\n" + "x".repeat(200000) + "\n" });
  const result = await inspect({ path: "long.txt", offset: 2, limit: 1 }, context);
  expect(result).not.toContain("empty selection");
  expect(result).toContain("Line too large");
  expect(result).toContain("lines: false");
});

test("small text budgets charge only actual framing and bound every recovery response", async () => {
  for (const outputBytes of [128, 64, 32, 16, 1]) {
    const context = await setup({ "one.txt": "x", "long.txt": "first\n" + "x".repeat(200000) + "\n", "binary.bin": Buffer.from([255, 1, 2]) }, { outputBytes });
    const result = await inspect({ path: "one.txt", lines: false, limit: 1 }, context);
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(outputBytes);
    if (outputBytes >= 64) expect(result).toBe("[text/plain; characters 1-1 of 1]\nx");
    for (const args of [{ path: "long.txt", offset: 2, limit: 1 }, { path: "binary.bin", offset: 1 }, { path: "one.txt", info: true }, { path: "one.txt", offset: 9 }]) {
      expect(Buffer.byteLength(await inspect(args, context))).toBeLessThanOrEqual(outputBytes);
    }
  }
});

test("legacy explicit-byte reads preserve deliberate filename MIME behavior and text tail known totals", async () => {
  const context = await setup({ "fake.png": "text\n", "short.txt": "one\ntwo\n" });
  const legacy = await executeReadQuery({ path: "fake.png", binary: true }, context);
  expect(legacy.mime).toBe("image/png");
  const tail = await inspect({ path: "short.txt", offset: -1, limit: 1 }, context);
  expect(tail).toContain("lines 2-2 of 2");
  expect(tail).not.toContain("more:");
});

test("auto media reads use complete provider blocks even with explicit default pagination", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aabcAAAAASUVORK5CYII=", "base64");
  const context = await setup({ "picture.png": png, "sound.mp3": Buffer.from([255, 251, 144, 0]), "document.pdf": Buffer.from("%PDF-1.7\nexample") });
  for (const binary of [undefined, "auto", false]) {
    for (const path of ["picture.png", "sound.mp3", "document.pdf"]) {
      const blocks = await inspect({ path, binary, offset: 1, limit: 10 }, context);
      expect(Array.isArray(blocks)).toBe(true);
      expect(blocks[0].type).toBe("binary");
    }
  }
});

test("force binary reads return hex for images and text", async () => {
  const context = await setup({ "text.txt": "hello", "picture.png": Buffer.from([137, 80, 78, 71, 255]) });
  for (const binary of [true, "force"]) {
    expect(await inspect({ path: "text.txt", binary }, context)).toContain("68 65 6c 6c 6f");
    expect(await inspect({ path: "picture.png", binary }, context)).toContain("89 50 4e 47 ff");
  }
});

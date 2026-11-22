import { afterEach, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import IO from "../lib/io.js";
import Context from "../lib/context.js";
import { inspect } from "../tools/file/inspect.js";
import { visibleToolResults } from "../lib/io/tool-result-content.js";
const root = `ai-tmp/file-capability-edges-${process.pid}`;
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

test("capability normalization and failure paths are conservative", () => {
  const query = IO.prototype.fileSupports;
  const io = { model: "custom/m", url: "test://script", settings: {}, provider: { capabilities: { files: ({ mime }) => mime === "image/png" } } };
  expect(query.call(io, "IMAGE/PNG; charset=utf-8")).toBe(true);
  expect(query.call(io, null)).toBe(false);
  io.provider.capabilities.files = () => { throw new Error("broken plugin"); };
  expect(query.call(io, "image/png")).toBe(false);
  io.provider.capabilities.files = () => Promise.resolve(true);
  expect(query.call(io, "image/png")).toBe(false);
});

test("a missing provider getter and force mode never prevent local reading", async () => {
  await mkdir(root, { recursive: true });
  await writeFile(`${root}/image.png`, Buffer.from([137, 80, 78, 71, 255]));
  const context = { env: { folder: resolve(root), settings: {} }, get io() { throw new Error("no provider"); } };
  expect(await inspect({ path: "image.png" }, context)).toContain("89 50 4e 47 ff");
  expect(await inspect({ path: "image.png", binary: "force" }, context)).toContain("89 50 4e 47 ff");
});

test("replayed tool-result files are rechecked without modifying context or user attachments", () => {
  const block = { type: "binary", mimetype: "application/pdf", content: "aGVsbG8=" };
  const messages = [{ type: Context.MessageType.User, content: [block] }, { type: Context.MessageType.ToolResult, content: [block] }];
  const wire = visibleToolResults(messages, { model: "coding/k3", provider: { capabilities: { files: () => false } }, fileSupports: () => false });
  expect(wire[0]).toBe(messages[0]);
  expect(wire[1].content[0].text).toContain("does not accept this file type");
  expect(messages[1].content[0]).toBe(block);
});

test("legacy providers keep tool attachments and MIME-less images default to PNG", () => {
  const block = { type: Context.ContentType.Image, content: "aGVsbG8=" };
  const messages = [{ type: Context.MessageType.ToolResult, content: [block] }];
  expect(visibleToolResults(messages, { fileSupports: () => false })).toBe(messages);
  const io = { model: "p/vision", provider: { capabilities: { files: () => true } }, fileSupports: (mime) => mime === "image/png" };
  expect(visibleToolResults(messages, io)[0].content[0]).toBe(block);
});

test("provider capability query receives no credentials and creates no connection", () => {
  let received;
  const io = {
    model: "p/m", url: "test://script", settings: { auth: { token: "secret" }, verify: "jwt" },
    provider: { capabilities: { files: (input) => { received = input; return true; } } },
    connectionCreate: () => { throw new Error("must not create a connection"); },
  };
  expect(IO.prototype.fileSupports.call(io, "image/png")).toBe(true);
  expect(received.settings).toEqual({ verify: "jwt" });
});

test("text, metadata and force reads do not consult the provider", async () => {
  await mkdir(root, { recursive: true });
  await writeFile(`${root}/text.txt`, "ordinary text");
  let reads = 0;
  const context = { env: { folder: resolve(root), settings: {} }, get io() { reads++; throw new Error("must stay lazy"); } };
  await inspect({ path: "text.txt" }, context);
  await inspect({ path: "text.txt", info: true }, context);
  await inspect({ path: "text.txt", binary: "force" }, context);
  expect(reads).toBe(0);
});

test("supported native documents use the whole-file budget rather than the text budget", async () => {
  await mkdir(root, { recursive: true });
  const pdf = Buffer.from("%PDF-1.7\n" + "x".repeat(4096));
  await writeFile(`${root}/doc.pdf`, pdf);
  const context = { env: { folder: resolve(root), settings: { read: { outputBytes: 128, fileBytes: 8192 } } }, io: { fileSupports: (mime) => mime === "application/pdf" } };
  const result = await inspect({ path: "doc.pdf", offset: 1, limit: 10 }, context);
  expect(Buffer.from(result[0].content, "base64").equals(pdf)).toBe(true);
  context.env.settings.read.fileBytes = 64;
  expect(await inspect({ path: "doc.pdf" }, context)).toContain("File not sent");
});

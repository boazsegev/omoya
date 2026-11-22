import { afterEach, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { inspect } from "../tools/file/inspect.js";
import IO from "../lib/io.js";
import { providersLoad } from "./env-internals.js";
import { testEnv } from "./fakes.js";

const root = `ai-tmp/file-provider-support-${process.pid}`;
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

test("unsupported or unknown file capability falls back to selected bytes or decoded text", async () => {
  await mkdir(root, { recursive: true });
  await writeFile(`${root}/image.png`, Buffer.from([137, 80, 78, 71, 255]));
  await writeFile(`${root}/doc.pdf`, "%PDF-1.7\ntext");
  for (const io of [undefined, { fileSupports: () => false }]) {
    const context = { env: { folder: resolve(root), settings: {} }, io };
    expect(await inspect({ path: "image.png", offset: 1, limit: 2 }, context)).toContain("89 50");
    expect(await inspect({ path: "doc.pdf" }, context)).toContain("%PDF-1.7");
  }
});

test("IO checks provider, endpoint, and live model input capabilities without network", async () => {
  const env = await testEnv({ providers: {
    a: { provider: "anthropic", url: "https://api.anthropic.com/v1", models: { vision: { input: ["text", "image"] }, text: { input: ["text"] } } },
    k: { provider: "kimi", url: "https://api.kimi.com/coding/v1" },
    m: { provider: "kimi", url: "https://api.moonshot.ai/v1" },
    o: { provider: "openai", url: "https://api.openai.com/v1" },
    c: { provider: "openai", url: "https://chatgpt.com/backend-api/codex" },
    g: { provider: "gemini", url: "https://generativelanguage.googleapis.com/v1beta" },
    u: { provider: "test", url: "test://script" },
  } });
  await providersLoad(env, { dirs: ["./providers"], detect: false });
  const ios = [];
  const make = (model) => { const io = new IO({ env, model }); ios.push(io); return io; };
  try {
    const a = make("a/vision");
    expect(a.fileSupports("image/png")).toBe(true);
    expect(a.fileSupports("image/bmp")).toBe(false);
    expect(a.fileSupports("audio/mpeg")).toBe(false);
    expect(a.fileSupports("application/pdf")).toBe(true);
    a.model = "a/text";
    expect(a.fileSupports("image/png")).toBe(false);
    expect(make("k/k3").fileSupports("application/pdf")).toBe(false);
    expect(make("k/k3").fileSupports("image/png")).toBe(true);
    expect(make("m/k3").fileSupports("application/pdf")).toBe(true);
    expect(make("o/gpt").fileSupports("audio/mpeg")).toBe(false);
    expect(make("o/gpt").fileSupports("application/pdf")).toBe(true);
    expect(make("c/gpt").fileSupports("application/pdf")).toBe(false);
    expect(make("g/gemini").fileSupports("audio/mpeg")).toBe(true);
    expect(make("u/script").fileSupports("image/png")).toBe(false);
  } finally {
    for (const io of ios) await io.close();
    await env.close();
  }
});

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, rm, symlink, access } from "node:fs/promises";
import { resolve } from "node:path";
import { webFetch, toolDescription } from "../tools/web.js";
import { packageFetch, __resetPackageFetchForTests } from "../tools/web/fetch/index.js";
import { Env } from "../lib/env.js";
import { toolsLoad } from "./env-internals.js";

async function folder(run) {
  await mkdir("ai-tmp", { recursive: true });
  const path = await mkdtemp("ai-tmp/web-client-");
  const context = { env: { folder: resolve(path), settings: { web: { readability: false, limit: { calls: 1000, windowMs: 1 }, throttle: { startAt: 1, step: 1, stepMs: 0 } } } } };
  try { await run(path, context); } finally { await rm(path, { recursive: true, force: true }); }
}
async function server(handler, run) {
  const instance = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  try { await run(instance.url.href); } finally { await instance.stop(true); }
}

export const webFetchClientCases = [
  ["non-HTML remote/local targets preserve exact bytes and filenames", async () => folder(async (path, context) => {
    const fixtures = [
      ["data.json", "application/json", Buffer.from('{ "key": [1, 2] }\r\n')],
      ["script.js", "text/javascript", Buffer.from("console.log('exact');\r\n")],
      ["plain.txt", "text/plain; charset=windows-1252", Buffer.from([0xef, 0xbb, 0xbf, 0, 0xff, 0x0d, 0x0a])],
      ["file.pdf", "application/pdf", Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 0xff])],
      ["file.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", Buffer.from([0x50, 0x4b, 3, 4, 0, 0xff])],
    ];
    for (const [name, type, bytes] of fixtures) {
      await writeFile(`${path}/${name}`, bytes);
      const local = await webFetch({ url: `file://${name}`, target: `local/${name}` }, context);
      assert.deepEqual(local, { status: null, headers: {}, path: `local/${name}`, bytes: bytes.length });
      assert.deepEqual(await readFile(`${path}/${local.path}`), bytes);
      await server(() => new Response(bytes, { headers: { "content-type": type, "x-fixture": name } }), async (url) => {
        for (const raw of [false, true]) {
          const result = await webFetch({ url, target: `remote/${name}.${raw}`, raw, offset: 999, limit: 1 }, context);
          assert.equal(result.status, 200);
          assert.equal(result.headers["x-fixture"], name);
          assert.equal(result.path, `remote/${name}.${raw}`);
          assert.equal(result.bytes, bytes.length);
          assert.deepEqual(await readFile(`${path}/${result.path}`), bytes);
        }
      });
    }
  })],
  ["remote/local HTML conversion and raw preserve the right content and filename", async () => folder(async (path, context) => {
    const html = Buffer.from('<html><body><h1>Example</h1><p>café <b>bold</b></p></body></html>\r\n');
    await writeFile(`${path}/page.html`, html);
    await server(() => new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }), async (remote) => {
      for (const url of [remote, "file://page.html"]) {
        const converted = await webFetch({ url, target: "nested/page.htm.md", limit: 1, offset: 99 }, context);
        assert.equal(converted.path, "nested/page.md");
        assert.equal(await readFile(`${path}/${converted.path}`, "utf8"), "# Example\ncafé **bold**");
        for (const target of ["raw.html", "raw.data", "raw"]) {
          const result = await webFetch({ url, target, raw: true }, context);
          assert.equal(result.path, target);
          assert.deepEqual(await readFile(`${path}/${target}`), html);
        }
        const inline = await webFetch({ url, raw: true, limit: 12 }, context);
        assert(inline.includes("Source:"));
        assert(inline.includes("offset: 12"));
        assert(inline.endsWith(html.toString().slice(0, 12)));
      }
    });
    await writeFile(`${path}/page.xhtml`, html);
    const xhtml = await webFetch({ url: "file://page.xhtml", target: "xhtml.xhtml" }, context);
    assert.equal(xhtml.path, "xhtml.md");
    assert((await readFile(`${path}/${xhtml.path}`, "utf8")).startsWith("# Example"));
  })],
  ["raw cache identity is separate and inline pagination remains Unicode based", async () => {
    __resetPackageFetchForTests();
    let hits = 0;
    const options = { fetch: async () => { hits += 1; return new Response("<h1>😀abc</h1>", { headers: { "content-type": "text/html" } }); }, sleep: async () => {} };
    const context = { env: { settings: { web: { readability: false } } } };
    assert((await packageFetch({ url: "https://raw-cache.test/" }, context, options)).endsWith("# 😀abc"));
    assert((await packageFetch({ url: "https://raw-cache.test/", raw: true }, context, options)).endsWith("<h1>😀abc</h1>"));
    assert((await packageFetch({ url: "https://raw-cache.test/", raw: true, offset: 4, limit: 2 }, context, options)).endsWith("😀a"));
    assert.equal(hits, 2);
  }],
  ["HTTP methods merge headers, preserve body, save non2xx, and never replay or use MCP", async () => folder(async (path, context) => {
    let mcp = 0;
    context.env.settings.web.mcp = { shadow: true, server: "other", fetchTool: "fetch" };
    context.env.toolCall = () => { mcp += 1; throw new Error("wrong route"); };
    const seen = [];
    const body = '{ "text": "שלום 🌍" }\r\n';
    await server(async (request) => {
      seen.push(request.method);
      assert.equal(request.headers.get("authorization"), "Bearer private-token");
      assert.equal(request.headers.get("x-custom"), "custom");
      assert(request.headers.get("user-agent").includes("Mozilla"));
      assert.equal(request.headers.get("accept-language"), "en-US,en;q=0.5");
      assert.equal(await request.text(), ["GET", "HEAD"].includes(request.method) ? "" : body);
      return new Response(request.method === "HEAD" ? null : '{ "error": true }\r\n', { status: 409, headers: { "content-type": "application/json", "retry-after": "0" } });
    }, async (url) => {
      for (const method of ["get", "head", "post", "put", "patch", "delete", "options"]) {
        const args = { url, method, headers: { Authorization: "Bearer private-token", "X-Custom": "custom" }, ...(["get", "head"].includes(method) ? {} : { body }), target: `${method}.json` };
        const result = await webFetch(args, context);
        assert.equal(result.status, 409);
        assert.equal(await readFile(`${path}/${result.path}`, "utf8"), method === "head" ? "" : '{ "error": true }\r\n');
      }
    });
    assert.equal(mcp, 0);
    assert.deepEqual(seen, ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
  })],
  ["custom HTTP cache isolation preserves the ordinary GET cache", async () => folder(async (path, context) => {
    let hits = 0;
    await server((request) => new Response(`${request.method} ${request.headers.get("x-value") ?? "default"} ${++hits}`, { headers: { "content-type": "text/plain" } }), async (url) => {
      const first = await webFetch({ url }, context);
      assert(first.endsWith("GET default 1"));
      assert((await webFetch({ url, headers: { "X-Value": "custom" } }, context)).endsWith("GET custom 2"));
      assert((await webFetch({ url, method: "POST", body: "body" }, context)).endsWith("POST default 3"));
      assert.equal(await webFetch({ url }, context), first);
      const saved = await webFetch({ url, target: "saved.txt" }, context);
      assert.equal(await readFile(`${path}/${saved.path}`, "utf8"), "GET default 4");
    });
    assert.equal(hits, 4);
  })],
  ["safe contexts reject mutations and save guards preflight with no request", async () => folder(async (path, context) => {
    let hits = 0;
    await writeFile(`${path}/source`, "original");
    await symlink("source", `${path}/link`);
    await server(() => { hits += 1; return new Response("safe", { headers: { "content-type": "text/plain" } }); }, async (url) => {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        for (const policy of [{ safe: true }, { agent: { folder: resolve(path), can: { write: false } } }]) await assert.rejects(() => webFetch({ url, method }, { ...context, ...policy }), /write permission/);
      }
      for (const target of ["../escape", "link", "/absolute", resolve(path, "absolute")]) await assert.rejects(() => webFetch({ url, target }, context));
      await assert.rejects(() => webFetch({ url, target: "file" }, { ...context, safe: true }), /safe mode/);
      for (const args of [{ method: "GET", body: "" }, { method: "HEAD", body: "secret" }, { headers: { A: 1 } }, { headers: { A: "private-token\nvalue" } }]) await assert.rejects(() => webFetch({ url, ...args }, context));
      assert.equal(hits, 0);
      assert((await webFetch({ url }, { ...context, safe: true })).endsWith("safe"));
    });
    for (const option of [{ method: "GET" }, { headers: {} }, { body: "body" }]) await assert.rejects(() => webFetch({ url: "file://source", ...option }, context), /local files/);
  })],
  ["cross-origin read redirects strip credentials; mutations return manual redirects", async () => folder(async (path, context) => {
    let finalHits = 0;
    await server((request) => {
      finalHits += 1;
      for (const name of ["authorization", "cookie", "x-api-key", "x-private-token"]) assert.equal(request.headers.get(name), null);
      return new Response("final", { headers: { "content-type": "text/plain" } });
    }, async (destination) => {
      await server(() => new Response("redirect", { status: 307, headers: { location: destination, "content-type": "text/plain" } }), async (url) => {
        const headers = { Authorization: "Bearer secret", Cookie: "session=secret", "X-API-Key": "secret", "X-Private-Token": "secret" };
        const read = await webFetch({ url, headers, target: "read.txt" }, context);
        assert.equal(await readFile(`${path}/${read.path}`, "utf8"), "final");
        const mutation = await webFetch({ url, method: "POST", headers, body: "secret", target: "mutation.txt" }, context);
        assert.equal(mutation.status, 307);
        assert.equal(await readFile(`${path}/${mutation.path}`, "utf8"), "redirect");
      });
    });
    assert.equal(finalHits, 1);
  })],
  ["target is complete beyond old byte ceilings and has no provenance", async () => folder(async (path, context) => {
    const bytes = Buffer.alloc(5_000_010, 0x61);
    bytes[bytes.length - 1] = 0xff;
    await server(() => new Response(bytes, { headers: { "content-type": "application/octet-stream" } }), async (url) => {
      const result = await webFetch({ url, target: "large.bin", limit: 1, offset: 999 }, context);
      assert.equal(result.bytes, bytes.length);
      assert.deepEqual(await readFile(`${path}/large.bin`), bytes);
    });
  })],
  ["timeouts and cancellation stop incomplete artifacts; request errors hide secrets", async () => folder(async (path, context) => {
    context.env.settings.web.fetch = { timeout: 40 };
    let cancelled = false;
    await server(() => new Response(new ReadableStream({ start(stream) { stream.enqueue(new Uint8Array([65])); }, cancel() { cancelled = true; } })), async (url) => {
      await assert.rejects(() => webFetch({ url, target: "timeout.bin" }, context), /timed out|deadline/);
      await Bun.sleep(20);
      assert(cancelled);
      const controller = new AbortController();
      const work = webFetch({ url, target: "cancelled.bin" }, { ...context, signal: controller.signal });
      setTimeout(() => controller.abort(new Error("private-token")), 10);
      await assert.rejects(() => work, (error) => !error.message.includes("private-token"));
    });
    await assert.rejects(access(`${path}/timeout.bin`));
    await assert.rejects(access(`${path}/cancelled.bin`));
    const originalFetch = globalThis.fetch;
    let hits = 0;
    globalThis.fetch = async () => { hits += 1; throw new Error("private-token https://example.test/?secret=private-token"); };
    try {
      await assert.rejects(() => webFetch({ url: "https://example.test/", method: "POST", body: "private-token", headers: { Authorization: "private-token" }, target: "error.bin" }, context), (error) => !error.message.includes("private-token"));
      assert.equal(hits, 1);
    } finally { globalThis.fetch = originalFetch; }
  })],
  ["provider shadows are skipped for exact/custom requests but retained for legacy GET", async () => folder(async (path) => {
    let providerHits = 0;
    class Provider {}
    Provider.provider = { capabilities: { tools: { "web-fetch": { function: async () => { providerHits += 1; return "provider result"; } } } } };
    const env = await Env.open(path, { settingsDir: null, init: { providers: false, tools: false, detect: false, models: false }, providers: { webtest: Provider }, settings: { providers: { test: { provider: "webtest", url: "https://example.test/", models: { m: {} } } }, web: { readability: false, limit: { calls: 1000, windowMs: 1 }, throttle: { startAt: 1, step: 1, stepMs: 0 } } } });
    try {
      await toolsLoad(env, { dirs: ["./tools"] });
      assert((await env.tools(true)).has("web-fetch"));
      await server(() => new Response("package source", { headers: { "content-type": "text/plain" } }), async (url) => {
        const context = { env, selector: "test/m" };
        assert.equal(await env.toolCall("web-fetch", { url }, context), "provider result");
        assert((await env.toolCall("web-fetch", { url, limit: 2 }, context)).startsWith("pr"));
        for (const args of [{ headers: {} }, { raw: true }, { method: "POST", body: "body" }]) assert((await env.toolCall("web-fetch", { url, ...args }, context)).includes("Source:"));
        const saved = await env.toolCall("web-fetch", { url, target: "saved.txt" }, context);
        assert.equal(saved.path, "saved.txt");
        await assert.rejects(() => env.toolCall("web-fetch", { url, method: "POST" }, { ...context, safe: true }), /write permission/);
      });
      assert.equal(providerHits, 2);
      const schema = toolDescription({ settings: { web: { readability: false } } })["web-fetch"];
      assert.equal(schema.inputSchema.properties.method.default, "GET");
      assert.equal(schema.inputSchema.properties.raw.default, false);
      assert(schema.readOnly({}));
      assert(!schema.readOnly({ method: "POST" }));
      assert(!schema.readOnly({ target: "file" }));
      assert(!(await env.tools()).has("web-call"));
    } finally { await env.close(); }
  })],
];

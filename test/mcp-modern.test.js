import { test, expect } from "bun:test";
import { createClient } from "../lib/env/mcp/client.js";
import { headerValue } from "../lib/env/mcp/http.js";

function fixture(handler, options = {}) {
  const client = createClient("modern", { url: "http://localhost:1/mcp", timeout: 100, ...options });
  const seen = [];
  client.transport.request = async (message, settings) => {
    seen.push(message);
    if (message.method === "server/discover") return { result: { supportedVersions: ["2026-07-28"], capabilities: { tools: {}, resources: {}, prompts: {} } } };
    return handler(message, settings);
  };
  return { client, seen };
}
const tool = (schema) => ({ name: "echo", inputSchema: schema });
const schema = { type: "object", properties: { text: { type: "string", "x-mcp-header": "Text" } } };

test("modern discovery rejects versions the client does not implement without legacy fallback", async () => {
  for (const versions of [["2099-01-01"], ["2025-11-25"], []]) {
    const { client, seen } = fixture(() => ({}));
    client.transport.request = async (message) => { seen.push(message); return { result: { supportedVersions: versions } }; };
    try { await expect(client.connect()).rejects.toThrow("does not support"); expect(seen.map((m) => m.method)).toEqual(["server/discover"]); }
    finally { await client.close(); }
  }
});

test("modern version errors do not downgrade and legacy negotiated versions must be implemented", async () => {
  for (const modern of [true, false]) {
    const { client, seen } = fixture(() => ({}));
    client.transport.request = async (m) => {
      seen.push(m);
      if (m.method === "server/discover") {
        if (modern) return { error: { code: -32022, data: { supported: ["2099-01-01"] } } };
        const error = new Error("legacy server"); error.status = 400; throw error;
      }
      return { result: { protocolVersion: "2099-01-01" } };
    };
    try { await expect(client.connect()).rejects.toThrow(/support|Unsupported/); expect(seen.some((m) => m.method === "initialize")).toBe(!modern); }
    finally { await client.close(); }
  }
});

test("HTTP header inspection rejects root, items, composition, duplicate and overdeep annotations", async () => {
  const deep = { type: "object", properties: {} }; let leaf = deep;
  for (let i = 0; i < 35; i++) { leaf.properties.child = { type: "object", properties: {} }; leaf = leaf.properties.child; }
  const invalid = [
    { type: "string", "x-mcp-header": "Root" },
    { properties: { xs: { type: "array", items: { type: "string", "x-mcp-header": "Hidden" } } } },
    { allOf: [{ properties: { x: { type: "string", "x-mcp-header": "Hidden" } } }] },
    { properties: { a: { type: "string", "x-mcp-header": "Same" }, b: { type: "integer", "x-mcp-header": "same" } } }, deep,
  ];
  const { client } = fixture(() => ({ result: { tools: [tool(schema), ...invalid.map((inputSchema, i) => ({ name: `bad${i}`, inputSchema }))], ttlMs: 0 } }));
  try { await client.connect(); expect((await client.listTools()).map((t) => t.name)).toEqual(["echo"]); expect(client.dropped.length).toBe(invalid.length); }
  finally { await client.close(); }
});

test("catalog caching honors positive TTL and treats absent, negative or invalid TTL as stale", async () => {
  for (const ttlMs of [undefined, -1, 0, 0.5, 10_000]) {
    let calls = 0;
    const { client } = fixture(() => { calls++; return { result: { tools: [tool(schema)], resources: [], prompts: [], ttlMs } }; });
    try {
      await client.connect();
      for (const list of [client.listTools, client.listResources, client.listPrompts]) { await list(); await list(); }
      expect(calls).toBe(ttlMs === 10_000 ? 3 : 6);
    } finally { await client.close(); }
  }
});

test("OAuth catalogs are not reused across potentially rotating authorization contexts", async () => {
  let calls = 0;
  const { client } = fixture(() => { calls++; return { result: { tools: [tool(schema)], resources: [], prompts: [], ttlMs: 10_000, cacheScope: "private" } }; }, { oauth: {} });
  try { await client.connect(); for (const list of [client.listTools, client.listResources, client.listPrompts]) { await list(); await list(); } expect(calls).toBe(6); }
  finally { await client.close(); }
});

test("header mismatch refreshes annotations and retries once with a new request ID", async () => {
  let lists = 0, calls = 0; const headers = [];
  const { client, seen } = fixture((m, settings) => {
    if (m.method === "tools/list") { lists++; return { result: { tools: [tool({ properties: { text: { type: "string", "x-mcp-header": lists === 1 ? "Old" : "New" } } })], ttlMs: 60_000 } }; }
    headers.push(settings.parameterHeaders); calls++;
    return calls === 1 ? { error: { code: -32020, message: "changed" } } : { result: { resultType: "complete", content: [] } };
  });
  try {
    await client.connect(); await client.callTool("echo", { text: "value" });
    expect(headers).toEqual([{ Old: "value" }, { New: "value" }]); expect(lists).toBe(2);
    expect(new Set(seen.map((m) => m.id)).size).toBe(seen.length);
    client.transport.request = async () => ({ error: { code: -32020, message: "still mismatched" } });
    await expect(client.callTool("echo", {})).rejects.toThrow("still mismatched");
  } finally { await client.close(); }
});

test("legacy complete results remain usable and unsupported MRTR is not mistaken for completion", async () => {
  let result = { structuredContent: false };
  const { client } = fixture(() => ({ result }));
  try { await client.connect(); expect((await client.readResource("test:x")).structuredContent).toBe(false); result = { resultType: "input_required", requestState: "opaque" }; await expect(client.readResource("test:x")).rejects.toThrow("requires client input"); }
  finally { await client.close(); }
});

test("routing header values encode Unicode, whitespace and literal sentinels", () => {
  for (const value of ["㐀㐁", " padded ", "line\nbreak", "=?base64?literal?="]) expect(headerValue(value)).toBe(`=?base64?${Buffer.from(value).toString("base64")}?=`);
  expect(headerValue(false)).toBe("false"); expect(headerValue(42)).toBe("42");
});

test("modern stdio cancellation carries request metadata and does not close the server", async () => {
  const client = createClient("cancel", { command: process.execPath, args: ["./test/fixtures/mcp-server.js", "modern"], cwd: process.cwd(), env: process.env, timeout: 100 });
  const notices = [];
  client.transport.notify = async (message) => { notices.push(message); };
  client.transport.request = async (message) => {
    if (message.method === "server/discover") return { result: { supportedVersions: ["2026-07-28"] } };
    const error = new Error("timeout"); error.timedOut = true; throw error;
  };
  try {
    await client.connect(); await expect(client.readResource("test:x")).rejects.toThrow("timeout");
    expect(notices.length).toBe(1); expect(notices[0].params.requestId).toBe(2);
    expect(notices[0].params._meta["io.modelcontextprotocol/protocolVersion"]).toBe("2026-07-28");
    expect(client.closed).toBe(false);
  } finally { await client.close(); }
});

test("HTTP header extraction handles nested primitives and excludes unsafe integers", async () => {
  const inputSchema = { properties: { nest: { properties: { count: { type: "integer", "x-mcp-header": "Count" }, flag: { type: "boolean", "x-mcp-header": "Flag" } } } } };
  let headers;
  const { client } = fixture((m, settings) => {
    if (m.method === "tools/list") return { result: { tools: [tool(inputSchema)], ttlMs: 1000 } };
    headers = settings.parameterHeaders; return { result: { content: [] } };
  });
  try {
    await client.connect(); await client.callTool("echo", { nest: { count: 42, flag: false } });
    expect(headers).toEqual({ Count: 42, Flag: false });
    await expect(client.callTool("echo", { nest: { count: Number.MAX_SAFE_INTEGER + 1 } })).rejects.toThrow("invalid type");
    await client.callTool("echo", { nest: { count: null } }); expect(headers).toEqual({});
  } finally { await client.close(); }
});

test("strict HTTP server accepts encoded routing and parameter headers without sessions", async () => {
  const { startMcpHttp } = await import("./fixtures/mcp-http.js");
  const server = startMcpHttp("modern");
  const client = createClient("strict", { url: server.url, timeout: 1000 });
  try {
    await client.connect();
    expect((await client.callTool("echo", { text: " Unicode 㐀㐁 " })).resultType).toBe("complete");
    expect(server.seen.every((m) => !m.headers["mcp-session-id"])).toBe(true);
    expect(server.seen.some((m) => m.method === "initialize")).toBe(false);
    const response = await fetch(server.url, { method: "POST", headers: { "Content-Type": "application/json", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "wrong" }, body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } }) });
    expect(response.status).toBe(400); expect((await response.json()).error.code).toBe(-32020);
  } finally { await client.close(); server.stop(); }
});

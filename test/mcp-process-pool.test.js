import { test, expect, afterEach } from "bun:test";
import { mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import { Env } from "../lib/env.js";
import { startMcpHttp } from "./fixtures/mcp-http.js";

afterEach(async () => { await Env.close(); });

const server = resolve("test/fixtures/mcp-server.js");
async function open(settings = {}, policy = {}) {
  const dir = mkdtempSync("./ai-tmp/mcp-process-");
  return Env.open(dir, { dir, settingsDir: dir, settings: { env: policy, mcp: { fixture: { command: process.execPath, args: [server], ...settings } } } });
}
test("environments share one process connection and closing one retains the other lease", async () => {
  const a = await open(); const b = await open();
  try {
    await Promise.all([a.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "a" } }), b.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "b" } })]);
    const client = a._mcpServers.entries.get("fixture").client;
    expect(b._mcpServers.entries.get("fixture").client).toBe(client);
    await a.close();
    expect(client.closed).toBe(false);
    expect(await b.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "alive" } })).toBe("alive");
    await b.close();
    expect(client.closed).toBe(false);
    const c = await open();
    try {
      await c.toolCall("mcp-fixture", { tool: "echo" });
      expect(c._mcpServers.entries.get("fixture").client).toBe(client);
    } finally { await c.close(); }
    await Env.close();
    expect(client.closed).toBe(true);
  } finally { await a.close(); await b.close(); }
});
test("different effective child credentials do not share connections", async () => {
  const a = await open({ env: { MCP_POOL_TEST: "a" } });
  const b = await open({ env: { MCP_POOL_TEST: "b" } });
  try {
    await Promise.all([a.toolCall("mcp-fixture", { tool: "echo" }), b.toolCall("mcp-fixture", { tool: "echo" })]);
    expect(a._mcpServers.entries.get("fixture").client).not.toBe(b._mcpServers.entries.get("fixture").client);
  } finally { await a.close(); await b.close(); }
});
test("refreshing one environment releases only its own connection lease", async () => {
  const scope = { env: { MCP_POOL_TEST: "refresh" } };
  const a = await open(scope); const b = await open(scope);
  try {
    await a.toolCall("mcp-fixture", { tool: "echo" });
    const client = a._mcpServers.entries.get("fixture").client;
    a.settings.mcp = {};
    await a.toolCall("tool-refresh", {});
    expect(client.closed).toBe(false);
    expect(await b.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "retained" } })).toBe("retained");
    expect(b._mcpServers.entries.get("fixture").client === client).toBe(true);
  } finally { await a.close(); await b.close(); }
});
test("one cancelled waiter cannot abort another environment's shared handshake", async () => {
  const scope = { env: { MCP_POOL_TEST: "cancel" } };
  const a = await open(scope); const b = await open(scope);
  try {
    const controller = new AbortController();
    const first = a._mcpServers.connect("fixture", controller.signal);
    const second = b._mcpServers.connect("fixture");
    controller.abort(new Error("cancelled waiter"));
    await expect(first).rejects.toThrow("cancelled waiter");
    const client = await second;
    expect(client.closed).toBe(false);
    expect(await b.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "ok" } })).toBe("ok");
  } finally { await a.close(); await b.close(); }
});

for (const change of ["remove", "replace", "nested"]) {
  test(`a never-connected pooled configuration survives its source ${change} and close`, async () => {
    const config = { env: { MCP_POOL_TEST: `snapshot-${change}` } };
    const a = await open(config);
    let b;
    try {
      await a.tools(); // Retain the class entry without spawning a server.
      const retained = a._mcpServers.entries.get("fixture");
      expect(retained.client).toBe(null);
      if (change === "remove") a.settings.mcp = {};
      else if (change === "replace") a.settings.mcp = { fixture: { command: "missing-mcp-command" } };
      else {
        a.settings.mcp.fixture.args = ["missing-mcp-script"];
        a.settings.mcp.fixture.env.MCP_POOL_TEST = "changed";
      }
      await a.toolCall("tool-refresh", {});
      await a.close();
      b = await open(config);
      expect(await b.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "retained" } })).toBe("retained");
      expect(b._mcpServers.entries.get("fixture")).toBe(retained);
      expect(await b.toolCall("mcp-fixture", { tool: "getenv", arguments: { name: "MCP_POOL_TEST" } })).toBe(`snapshot-${change}`);
    } finally { await a.close(); await b?.close(); }
  });
}

test("reconnecting a shared stdio entry retains credentials after its source changes and closes", async () => {
  const name = "MCP_POOL_SNAPSHOT_TOKEN";
  const scope = { env: { MCP_POOL_TEST: "credential-reconnect" } };
  const a = await open(scope, { [name]: "original" });
  const b = await open(scope, { [name]: "original" });
  let changed;
  try {
    expect(await a.toolCall("mcp-fixture", { tool: "getenv", arguments: { name } })).toBe("original");
    const retained = a._mcpServers.entries.get("fixture");
    expect(await b.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "shared" } })).toBe("shared");
    expect(b._mcpServers.entries.get("fixture")).toBe(retained);
    a.settings.env[name] = "changed";
    a.settings.mcp.fixture.env.MCP_POOL_TEST = "changed";
    await a.toolCall("tool-refresh", {});
    await a.close();
    const previous = retained.client;
    await expect(b.toolCall("mcp-fixture", { tool: "die" })).rejects.toThrow(/exited \(code 3\)/);
    // Even an unrefreshed caller must not reconnect an old key with new credentials.
    b.settings.env[name] = "changed";
    expect(await b.toolCall("mcp-fixture", { tool: "getenv", arguments: { name } })).toBe("original");
    expect(retained.client).not.toBe(previous);
    changed = await open(scope, { [name]: "changed" });
    expect(await changed.toolCall("mcp-fixture", { tool: "getenv", arguments: { name } })).toBe("changed");
    expect(changed._mcpServers.entries.get("fixture")).not.toBe(retained);
  } finally { await a.close(); await b.close(); await changed?.close(); }
});

test("stdio to HTTP changes retain both lazy identities and expanded HTTP credentials on reconnect", async () => {
  const fixture = startMcpHttp("modern");
  const name = "MCP_POOL_HTTP_TOKEN";
  const scope = { env: { MCP_POOL_TEST: "transport-change" } };
  const a = await open(scope, { [name]: "original" });
  let stdio, http, changed;
  try {
    await a.tools();
    const retainedStdio = a._mcpServers.entries.get("fixture");
    a.settings.mcp = { fixture: { url: fixture.url, headers: { Authorization: `Bearer ${"${" + name + "}"}` } } };
    await a.toolCall("tool-refresh", {});
    const retainedHttp = a._mcpServers.entries.get("fixture");
    a.settings.env[name] = "changed";
    a.settings.mcp.fixture.headers.Authorization = "Bearer changed-config";
    await a.toolCall("tool-refresh", {});
    await a.close();

    stdio = await open(scope, { [name]: "original" });
    expect(await stdio.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "stdio" } })).toBe("stdio");
    expect(stdio._mcpServers.entries.get("fixture")).toBe(retainedStdio);

    const dir = mkdtempSync("./ai-tmp/mcp-process-http-");
    http = await Env.open(dir, { dir, settingsDir: dir, settings: { env: { [name]: "original" }, mcp: { fixture: {
      url: fixture.url, headers: { Authorization: `Bearer ${"${" + name + "}"}` },
    } } } });
    expect(await http.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "http" } })).toBe("http");
    expect(http._mcpServers.entries.get("fixture")).toBe(retainedHttp);
    expect(fixture.seen.filter((item) => item.method === "tools/call").at(-1).headers.authorization).toBe("Bearer original");
    const previous = retainedHttp.client;
    fixture.failOnce();
    await expect(http.toolCall("mcp-fixture", { tool: "echo" })).rejects.toThrow(/MCP HTTP 503/);
    http.settings.env[name] = "changed";
    expect(await http.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "reconnected" } })).toBe("reconnected");
    expect(retainedHttp.client).not.toBe(previous);
    expect(fixture.seen.filter((item) => item.method === "tools/call").at(-1).headers.authorization).toBe("Bearer original");
    await http.toolCall("tool-refresh", {});
    changed = http._mcpServers.entries.get("fixture");
    expect(changed).not.toBe(retainedHttp);
    expect(await http.toolCall("mcp-fixture", { tool: "echo", arguments: { text: "changed" } })).toBe("changed");
    expect(fixture.seen.filter((item) => item.method === "tools/call").at(-1).headers.authorization).toBe("Bearer changed");
  } finally {
    try { await a.close(); await stdio?.close(); await http?.close(); await Env.close(); }
    finally { fixture.stop(); }
  }
});

import { test, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import { Env } from "../lib/env.js";

const server = resolve("test/fixtures/mcp-server.js");
async function open(settings = {}) {
  const dir = mkdtempSync("./ai-tmp/mcp-process-");
  return Env.open(dir, { dir, settingsDir: dir, settings: { mcp: { fixture: { command: process.execPath, args: [server], ...settings } } } });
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

/**
 * test/fixtures/mcp-server.js — TEST-ONLY stdio MCP server: newline-
 * delimited JSON-RPC 2.0. Answers initialize / tools/list / tools/call
 * for the fixture tools (echo, add, fail, getenv, cwd) and exits on the
 * "die" tool (connection-death handling). Runtime-agnostic (node/bun).
 */

const TOOLS = [
  { name: "echo", description: "Echo the given text back.", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
  { name: "add", description: "Add two numbers.", inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } } },
  { name: "fail", description: "Always fails with isError.", inputSchema: { type: "object", properties: {} } },
  { name: "die", description: "Exit the server process.", inputSchema: { type: "object", properties: {} } },
  { name: "getenv", description: "Echo one environment variable of the SERVER process.", inputSchema: { type: "object", properties: { name: { type: "string" } } } },
  { name: "cwd", description: "Echo the SERVER process working directory.", inputSchema: { type: "object", properties: {} } },
];

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (;;) {
    const nl = buffer.indexOf("\n");
    if (nl < 0) break;
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line === "") continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    handle(msg);
  }
});

function answer(id, result, modern = false) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: modern ? { resultType: "complete", ...result } : result }) + "\n");
}

function handle(msg) {
  if (!msg || msg.id === undefined) return; // notifications need no answer
  const { id, method, params } = msg;
  const modern = process.argv.includes("modern");
  const reply = (result) => answer(id, result, modern);
  if (method === "server/discover") {
    if (modern) return reply({
      ttlMs: 0, cacheScope: "public", supportedVersions: ["2026-07-28"], capabilities: { tools: {} },
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "fixture", version: "1" } },
    });
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "unknown method" } }) + "\n");
    return;
  }
  if (method === "initialize") {
    if (process.argv.includes("modern")) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "modern-only server" } }) + "\n");
      return;
    }
    return reply({
      protocolVersion: params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1" },
    });
  }
  if (method === "tools/list") return reply(modern ? { tools: TOOLS, ttlMs: 0, cacheScope: "public" } : { tools: TOOLS });
  if (method === "tools/call") {
    const { name, arguments: args } = params ?? {};
    if (name === "echo") return reply({ content: [{ type: "text", text: String(args?.text ?? "") }] });
    if (name === "add") return reply({ content: [{ type: "text", text: String((args?.a ?? 0) + (args?.b ?? 0)) }] });
    if (name === "fail") return reply({ content: [{ type: "text", text: "the fixture failed on purpose" }], isError: true });
    if (name === "die") process.exit(3);
    if (name === "getenv") return reply({ content: [{ type: "text", text: process.env[args?.name] ?? "" }] });
    if (name === "cwd") return reply({ content: [{ type: "text", text: process.cwd() }] });
    return reply({ content: [{ type: "text", text: `unknown tool ${name}` }], isError: true });
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: `no such method ${method}` } }) + "\n");
}

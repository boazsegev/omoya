// Cancellation fixture: protocol requests can hang at each phase.
const phase = process.argv[2] ?? "tools/call";
let buffer = "";
let hung = false;
let releaseInitialize;
const probePhase = phase === "server/discover";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim() !== "") handle(JSON.parse(line));
  }
});

function handle({ id, method, params }) {
  if (method === "test/complete-initialize") {
    releaseInitialize?.();
    releaseInitialize = undefined;
    return;
  }
  if (method === "notifications/cancelled") { process.stderr.write(`cancelled:${params?.requestId}\n`); return; }
  if (id === undefined) return;
  if (method === "server/discover" && probePhase && !hung) {
    hung = true;
    process.stderr.write(`pending:${process.pid}\n`);
    return;
  }
  if (method === "server/discover") {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "legacy" } })}\n`);
    return;
  }
  if (!hung && method === phase && params?.name !== "echo") {
    hung = true;
    if (method === "initialize") releaseInitialize = () => answer(id, method, params);
    process.stderr.write(`pending:${process.pid}\n`);
    return;
  }
  answer(id, method, params);
}

function answer(id, method, params) {
  const result = method === "initialize"
    ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "cancel", version: "1" } }
    : method === "tools/list" ? { tools: [] }
    : { content: [{ type: "text", text: String(params?.arguments?.text ?? process.pid) }] };
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

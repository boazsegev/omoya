// test/bin-ai-tool.test.js — proof for the `tool` CLI wrapper: a thin CLI
// calling any registered tool directly, no Agent involved. Hermetic: the
// settings directory is pinned to a throwaway folder, so the tool catalog
// is exactly the package built-ins plus explicitly configured roots. Every
// executable name derives from bin-names.js — rename-safe.
import { NAMES } from "../lib/namespace.js";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { binName, cli } from "./bin-names.js";

mkdirSync("./ai-tmp", { recursive: true });

async function run(args, { tools, env = {}, mcpSettings, cwd } = {}) {
  const settingsDir = mkdtempSync("./ai-tmp/ai-tool-cli-");
  if (tools) writeFileSync(`${settingsDir}/settings.json`, JSON.stringify({ tools: { folders: { [`${process.cwd()}/${tools}`]: true } }, ...(mcpSettings ? { mcp: mcpSettings } : {}) }));
  const proc = Bun.spawn(["bun", `${process.cwd()}/${cli.tool}`, ...args], {
    stdout: "pipe", stderr: "pipe", cwd,
    env: { ...process.env, [NAMES.settingsEnv]: settingsDir, ...env },
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exit };
}

describe("the tool CLI wrapper", () => {
  test("no args (or --list): the tool catalog, one 'name — description' line each", async () => {
    const { stdout, exit } = await run([]);
    expect(exit).toBe(0);
    expect(stdout).toContain("- file-read — ");
    expect(stdout).toContain("- skill — ");
    const { stdout: viaFlag } = await run(["--list"]);
    expect(viaFlag).toBe(stdout);
  });

  test("tool modules import the canonical Env façade explicitly", async () => {
    const tools = mkdtempSync("./ai-tmp/ai-tool-env-import-");
    writeFileSync(`${tools}/explicit.js`, `
import Env from "../../lib/env.js";
const loadedAt = typeof Env.open;
export function explicit() { return loadedAt; }
export function toolDescription() {
  return { explicit: { description: "explicit Env import probe", inputSchema: { type: "object", properties: {} } } };
}
`);
    const { stdout, stderr, exit } = await run(["--list"], { tools });
    expect(exit).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain("- explicit — explicit Env import probe");
  });

  test("closes real MCP servers after successful and failed tool calls", async () => {
    const tools = mkdtempSync("./ai-tmp/ai-tool-cleanup-");
    const marker = `${process.cwd()}/${tools}/closed`;
    const server = `${process.cwd()}/${tools}/server.js`;
    writeFileSync(server, `
import { writeFileSync } from "node:fs";
process.stdin.setEncoding("utf8");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\\n")) >= 0) {
    const message = JSON.parse(buffer.slice(0, newline));
    buffer = buffer.slice(newline + 1);
    if (message.method === "initialize") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id,
      result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "probe", version: "1" } } }) + "\\n");
    else if (message.method === "server/discover") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id,
      error: { code: -32601, message: "legacy" } }) + "\\n");
    else if (message.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id,
      result: { content: [{ type: "text", text: "ok" }] } }) + "\\n");
  }
});
process.stdin.on("end", () => writeFileSync(${JSON.stringify(marker)}, "closed"));
`);
    writeFileSync(`${tools}/cleanup.js`, `
export async function cleanup(args, context) {
  await context.env.toolCall("mcp", { action: "servers" });
  await context.env.toolCall("mcp", { action: "call", server: "probe", tool: "echo" });
  if (args.fails) throw new Error("expected failure");
  return "ok";
}
export function toolDescription() {
  return { cleanup: { description: "cleanup probe", inputSchema: { type: "object", properties: { fails: { type: "boolean" } } } } };
}
`);
    for (const fails of [false, true]) {
      const result = await run(["cleanup", JSON.stringify({ fails })], {
        tools, mcpSettings: { probe: { command: process.execPath, args: [server] } },
      });
      expect(result.exit).toBe(fails ? 2 : 0);
      expect(existsSync(marker)).toBe(true);
    }
  });

  test("--help prints usage and exits 0", async () => {
    const { stdout, exit } = await run(["--help"]);
    expect(exit).toBe(0);
    expect(stdout).toContain(`Usage: ${binName("tool")}`);
  });

  test("a JSON OBJECT passes through as-is: read '{\"path\":...}'", async () => {
    const { stdout, exit } = await run(["file-read", JSON.stringify({ path: `${process.cwd()}/README.md` })]);
    expect(exit).toBe(0);
    expect(stdout).toContain("A transparent agent harness");
  });

  test("direct calls accept paths outside the launch folder without a traversal refusal", async () => {
    const folder = mkdtempSync("./ai-tmp/ai-tool-from-");
    const source = mkdtempSync("./ai-tmp/ai-tool-source-");
    writeFileSync(`${source}/source.txt`, "outside launch folder\n");
    const result = await run(["file-read", JSON.stringify({ path: `${process.cwd()}/${source}/source.txt` })], { cwd: folder });
    expect(result.exit).toBe(0);
    expect(result.stdout.trim()).toContain("outside launch folder");
    const confined = await run(["file-read", JSON.stringify({ path: `${process.cwd()}/${source}/source.txt` })], {
      cwd: folder, env: { [NAMES.toolWorkerEnv]: "1", [NAMES.toolRootEnv]: `${process.cwd()}/${folder}` },
    });
    expect(confined.exit).toBe(2);
    expect(confined.stderr).toContain("path traversal refused");
  });

  test("shell-style args support arrays and spaced or joined object values", async () => {
    const array = await run(["skill", "core"]);
    expect(array.exit).toBe(0);
    expect(array.stdout.trim()).not.toBe("");
    const spaced = await run(["file-read", "path:", `${process.cwd()}/README.md`]);
    expect(spaced.exit).toBe(0);
    expect(spaced.stdout).toContain("A transparent agent harness");
    const joined = await run(["file-read", `path:${process.cwd()}/README.md`]);
    expect(joined.exit).toBe(0);
    expect(joined.stdout).toContain("A transparent agent harness");
  });

  test("a bare JSON value shorthands into the tool's FIRST schema property — the skill example", async () => {
    const { stdout, stderr, exit } = await run(["skill", '["core"]']);
    expect(exit).toBe(0);
    expect(stdout.trim()).not.toBe("");
    expect(stderr).toContain("[system]"); // the payload is side-channeled
  });

  test("no json-args at all calls the tool with {}", async () => {
    const { stdout, exit } = await run(["skill"]); // {} -> lists the catalog
    expect(exit).toBe(0);
    expect(stdout).toContain("skill");
  });

  test("an unknown tool is a usage error (exit 1), never a crash", async () => {
    const { stderr, exit } = await run(["nope-not-a-tool"]);
    expect(exit).toBe(1);
    expect(stderr).toContain('unknown tool "nope-not-a-tool"');
  });

  test("non-JSON args are single shell strings; unknown skill names fail activation", async () => {
    const known = await run(["skill", "core"]);
    expect(known.exit).toBe(0);
    expect(known.stdout).toContain("Loaded skills: core.");
    const unknown = await run(["skill", "not json"]);
    expect(unknown.exit).toBe(2);
    expect(unknown.stderr).toContain("Unknown skills: not json");
  });

  test("resource reads and copies through the real scanned tool CLI", async () => {
    const root = mkdtempSync("./ai-tmp/resource-cli-");
    mkdirSync(`${root}/web`);
    writeFileSync(`${root}/web/SKILL.md`, "---\nname: web\ndescription: test\n---\nbody\n");
    writeFileSync(`${root}/web/example.js`, "exact example\n");
    const options = { env: { [NAMES.skillsEnv]: root } };
    const listed = await run(["resource", JSON.stringify({ name: "web", list: true })], options);
    expect(listed.exit).toBe(0);
    expect(listed.stdout).toContain("example.js");
    const read = await run(["resource", JSON.stringify({ name: "web", path: "example.js" })], options);
    expect(read.exit).toBe(0);
    expect(read.stdout).toContain("skill web:\nexact example");
    const saved = await run(["resource", JSON.stringify({ name: "web", path: "example.js", list: true, target: `${process.cwd()}/${root}/saved.js` })], options);
    expect(saved.exit).toBe(0);
    expect(readFileSync(`${root}/saved.js`, "utf8")).toBe("exact example\n");
    const copied = await run(["resource", JSON.stringify({ name: "web", list: true, target: `${process.cwd()}/${root}/copied` })], options);
    expect(copied.exit).toBe(0);
    expect(readFileSync(`${root}/copied/example.js`, "utf8")).toBe("exact example\n");
    const defaultRoot = await run(["resource", JSON.stringify({ name: "web", list: false, target: null })], options);
    expect(defaultRoot.exit).toBe(0);
    expect(defaultRoot.stdout).toContain("example.js");
  });

  test("file ranges and whole writes execute through the real CLI", async () => {
    const root = mkdtempSync("./ai-tmp/read-query-cli-");
    writeFileSync(`${root}/source.txt`, "one\nTODO\nthree");
    const query = { path: `${process.cwd()}/${root}/source.txt`, offset: -2 };
    const selected = await run(["file-read", JSON.stringify(query)]);
    expect(selected.exit).toBe(0);
    expect(selected.stdout.trim()).toContain("TODO\nthree");
    const saved = await run(["file-write", JSON.stringify({ path: `${process.cwd()}/${root}/out.txt`, content: "TODO\nthree" })]);
    expect(saved.exit).toBe(0);
    expect(readFileSync(`${root}/out.txt`, "utf8")).toBe("TODO\nthree");
  });

  test("a tool call that throws is exit 2, never a stack trace", async () => {
    const { stderr, exit } = await run(["file-write", '{"path":"x.txt"}']); // missing required "content"
    expect(exit).toBe(2);
    expect(stderr).toContain("write failed:");
  });
});

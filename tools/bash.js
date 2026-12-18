/**
 * tools/bash.js — run a bash command from the working folder.
 *
 * The scanner refuses visible paths outside Agent and project trees, `cd`,
 * and `ln`; the Agent's OS sandbox denies writes outside its own folder. This cannot prevent a
 * command from reading through a symlink created or supplied inside the tree:
 * see SECURITY.md. The `read` tool does reject symlinks directly.
 */

import Sandbox from "../lib/sandbox.js";
import { bashResult, stdoutSaved } from "../lib/sandbox/bash-result.js";
// The tiny MCP-runtime module carries the shared tool revision: Bun
// resolves it to ONE instance across cache-busted imports, so this
// tool stamps its helper imports WITHOUT loading the whole library —
// a forked sandbox worker stays process + jail + settings + this file.
import { toolRevision } from "../lib/tool-runtime.js";
import { childEnv } from "../lib/util.js";


const timestamp = toolRevision();
const { findCommandTraversal } = await import(`./guard/paths.js?now=${timestamp}`);

const CD_WORDS = new Set(["cd"]);
const LINK_WORDS = new Set(["ln"]);
const PREFIX_WORDS = new Set(["command", "builtin", "exec", "env", "time", "nice", "sudo", "xargs"]);

function refusal(message) {
  return new Error(message);
}

function commandWord(segment) {
  const words = segment.trim().split(/\s+/).filter(Boolean);
  let index = 0;
  while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index])) index++;
  if (index >= words.length) return null;
  let word = words[index];
  while (PREFIX_WORDS.has(word) && index + 1 < words.length) {
    word = words[++index];
    if (word.startsWith("-")) return null;
  }
  return word;
}

export function hasCdCommand(command) {
  return String(command).split(/[;&|()\n`]+/).some((segment) => CD_WORDS.has(commandWord(segment)));
}

/** True when a command segment invokes ln, which can author links. */
export function hasLinkCommand(command) {
  return String(command).split(/[;&|()\n`]+/).some((segment) => LINK_WORDS.has(commandWord(segment)));
}

export async function bash({ command, env, background = false, target } = {}, context) {
  if (typeof background !== "boolean") throw new TypeError("background must be a boolean");
  if (typeof command !== "string" || command.trim() === "") {
    throw new TypeError("Provide a non-empty Bash command, then try again.");
  }
  if (hasCdCommand(command)) {
    throw refusal("Remove cd and use paths relative to the working folder instead.");
  }
  if (hasLinkCommand(command)) {
    throw refusal("Remove ln and use a regular file or folder instead.");
  }
  const cwd = context?.agent?.folder ?? context?.env?.folder ?? context?.agent?.env?.folder ?? process.cwd();
  const boundary = context?.env?.folder ?? context?.agent?.env?.folder ?? cwd;
  const violations = await findCommandTraversal(command, { cwd, boundary });
  if (violations.length > 0) {
    throw refusal("Keep every visible path inside the agent or project folder, then try again.");
  }
  // Loaded on demand: the save helper pulls in the whole library.
  const openTarget = async () => target === undefined ? undefined
    : (await import(`./write/save.js?now=${timestamp}`)).streamTarget(target, context);
  if (background) {
    if (context?.safe) throw refusal("Background bash is not available in safe mode.");
    if (!context?.background?.start || !context?.osSandbox) throw refusal("Background bash requires an Agent with OS sandbox enforcement.");
    return context.background.start({ command, cwd, env, stdoutOpen: await openTarget() });
  }
  const stdoutOpen = await openTarget();
  const onData = typeof context?.onData === "function" ? context.onData : null;
  return new Promise((resolve, reject) => {
    let child;
    let saved;
    try {
      saved = stdoutOpen?.();
      child = (context?.sandbox ?? Sandbox).spawn("bash", ["-c", command], {
        cwd, env: childEnv(context?.env?.settings, env),
        stdio: ["ignore", saved?.fd ?? "pipe", "pipe"],
      });
    } catch (error) { if (saved) stdoutSaved(saved); reject(error); return; }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (settle) => {
      if (settled) return;
      settled = true;
      if (saved) stdout = stdoutSaved(saved);
      settle();
    };
    // LIVE STREAMING: complete output lines ride to the binding
    // DURING execution (context.onData — the TUI shows the command
    // isn't stuck), while the full output still collects for the
    // final result. One-line records only: a chunk's trailing partial
    // line waits for its terminator.
    const stream = { out: "", err: "" };
    const emitLines = (which, chunk) => {
      if (onData === null) return;
      stream[which] += String(chunk);
      let nl;
      while ((nl = stream[which].indexOf("\n")) >= 0) {
        const line = stream[which].slice(0, nl);
        stream[which] = stream[which].slice(nl + 1);
        if (line !== "") onData(line);
      }
    };
    child.stdout?.on("data", (chunk) => { stdout += chunk; emitLines("out", chunk); });
    child.stderr.on("data", (chunk) => { stderr += chunk; emitLines("err", chunk); });
    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", (code) => {
      finish(() => resolve(bashResult(stdout, stderr, code)));
    });
  });
}

export function toolDescription() {
  return { bash: {
    // The worker relays complete output records through its one-way stderr
    // protocol, so bash remains forked and OS-sandboxed while streaming.
    sandbox: true,
    inProcess: ({ background }) => background === true,
    description: "Run a Bash command in the working folder; return output and any exit code. Prefer file-list to inspect folders.",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      command: { type: "string", description: "Shell command using paths within the working folder. No cd or ln; save complex commands as scripts before running them." },
      timeout: { type: "integer", description: "Requested milliseconds timeout (default: 120000; capped at 1200000)" },
      env: { type: "object", additionalProperties: { type: "string" }, description: "Extra environment variables for the command." },
      background: { type: "boolean", description: "Use for processes intended to keep running (servers, daemons, etc'); not a timeout extension. Returns process id. Inspect with process-list/process-output or stop with process-stop." },
      target: { type: "string", description: "Save raw stdout to this file, replacing it, instead of returning it; missing folders are created. stderr is still returned. Default: none." },
    }, required: ["command"] },
  } };
}

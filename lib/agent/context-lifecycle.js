/**
 * lib/agent/context-lifecycle.js — the agent's context lifecycle (private
 * to Agent): constructor session validation/settings restoration and the seeded
 * system prompt every NEW context starts with. Contexts are named from an
 * id (the CLI's --session/--resume) and logged in env.settings.sessions.
 */

import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import Context from "../context.js";
const { messageSystem, messageAppend } = Context;
import { setThinking } from "./thinking.js";
import { nameReserved } from "./names.js";
import { contactsRestore, contactsSnapshot } from "./request.js";

/**
 * Compare folder paths by their real paths when available, otherwise by resolved paths.
 * @param {string} a - First folder path.
 * @param {string} b - Second folder path.
 * @returns {boolean} Whether both paths identify the same folder.
 */
function sameFolder(a, b) {
  // Resolve p to its real path when it exists, otherwise return its resolved path.
  const identity = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
  return identity(a) === identity(b);
}

/**
 * Whether a session may restore this folder. Agents may be able to edit session
 * files, so a stored folder counts only inside the project or when it is an open
 * or saved project.
 * @param {object} env - The Agent's Env.
 * @param {string} folder - Stored folder path.
 * @returns {boolean}
 */
function folderKnown(env, folder) {
  let path;
  try { path = relative(realpathSync(env.folder), realpathSync(folder)); } catch { return false; }
  if (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)) return true;
  const { envs, settings } = env.constructor;
  return [...Object.keys(envs), ...Object.values(settings.projects ?? {}).map((project) => project?.folder)]
    .some((known) => typeof known === "string" && sameFolder(known, folder));
}

/**
 * Apply a resumed session's stored AGENT SETTINGS snapshot to the agent
 * (the resume contract: a session reloads its configuration with its
 * context). AGENT-LOCAL ONLY: nothing here touches the environment
 * (settings layers, registries, env.folder) — can.write observes
 * constructor/platform/parent enforcement, thinking
 * through setThinking, and the stored endpoint/model is merely validated
 * against the env's live registry (a vanished endpoint keeps the
 * caller's selection). Caller-supplied configuration wins for endpoint/
 * model: a launch's --model (or a host's explicit option)
 * overrides the stored selection; the stored one fills in only when
 * nothing was asked for. A stored agent name restores only while the
 * agent still carries its DEFAULT `agent-N` name (an explicitly given
 * name wins) — and only a NON-default name is ever stored (see
 * agentSettingsSnapshot).
 * @param {object} agent - Agent whose settings are restored from the snapshot.
 * @param {object} [s] - Store settings snapshot; omitted when none was recorded.
 * @returns {void}
 */
export function applyContextSettings(agent, s) {
  if (!s || typeof s !== "object") return;
  if (agent.model === undefined && typeof s.model === "string") {
    try { (agent.model = s.model); } catch { /* the recorded endpoint is gone from the env — keep the caller's selection */ }
  }
  // Legacy sessions stored `safe`; only restoration reads that spelling.
  // An explicit constructor write choice overrides stored state.
  const savedWrite = typeof s.can?.write === "boolean" ? s.can.write
    : typeof s.safe === "boolean" ? !s.safe : undefined;
  if (savedWrite !== undefined && !agent._constructorWriteSpecified) agent.can.write = savedWrite;
  // A worker's folder is chosen by its parent; a missing or unknown folder leaves the project's own.
  if (typeof s.folder === "string" && !agent.worker && !agent._constructorFolderSpecified && folderKnown(agent.env, s.folder)) {
    try { agent.folder = s.folder; } catch { /* no longer a folder */ }
  }
  setThinking(agent, s.thinking);
  if (typeof s.name === "string" && !nameReserved(s.name) && /^agent-\d+$/.test(agent.name)) (agent.name = s.name); // an older session's reserved name is not restored
  if (typeof s.description === "string") (agent.description = s.description);
  if (s.can && typeof s.can === "object" && !Array.isArray(s.can)) {
    for (const [key, value] of Object.entries(s.can)) {
      if (key !== "read" && key !== "write" && key !== "__proto__" && key !== "constructor" && key !== "prototype") agent.can[key] = value;
    }
  }
  contactsRestore(agent, s.contacts);
}

/**
 * The session-owned AGENT SETTINGS snapshot the store persists (Agent's
 * own session record): only values worth restoring on resume. Read
 * live from the agent at record time. The DEFAULT `agent-N` name is
 * meaningless and never rides the file (resume regenerates it, and
 * listing already suppresses it) — only an explicitly chosen name is
 * stored.
 * @param {object} agent - Agent whose current session settings are read.
 * @returns {object} A sparse snapshot of defined settings eligible for resume restoration.
 */
export function agentSettingsSnapshot(agent) {
  const s = {
    model: agent.model,
    thinking: agent.thinking,
    folder: agent.folder === agent.env?.folder ? undefined : agent.folder, // only when changed
    name: /^agent-\d+$/.test(agent.name ?? "") ? undefined : agent.name,
    description: agent.description,
    can: Object.fromEntries(Object.entries(agent._can).filter(([key]) => key !== "read")),
    contacts: contactsSnapshot(agent),
  };
  for (const key of Object.keys(s)) if (s[key] === undefined) delete s[key];
  return s;
}

/**
 * Start a NEW context with the seeded system prompt (Agent-owned,
 * always the FIRST message(s) of the context array — the contract is
 * "an agent is created with its system prompt already in place,
 * awaiting further input"). Called by the constructor (non-resumed)
 * only; an adopted or resumed Context retains its own messages. env.systemPrompt() reads
 * its sources fresh every call, so editing them before the agent (or
 * the /new session) is created is honored.
 * @param {object} agent - Agent whose context receives the seeded prompt.
 * @returns {void}
 */
export function seedSystemPrompt(agent) {
  const texts = agent.env?.systemPrompt?.() ?? [];
  if (texts.length === 0) return;
  // the same append-merge as the live context: multiple sources fold
  // into one system message before they take the front position
  const seeded = [];
  for (const text of texts) messageAppend(seeded, messageSystem(text));
  if (seeded.length === 0) return;
  agent.context.prepend(seeded);
}

/**
 * Prepare a copied conversation for another project: the target's system
 * prompt replaces the seeded one (always the first message); the rest,
 * including skills loaded later, stays as it was.
 * @param {Array<object>} messages - Copied messages; not mutated.
 * @param {object} env - Env the copy will work in.
 * @returns {Array<object>} New message list.
 */
export function projectMessages(messages, env) {
  const seeded = [];
  for (const text of env.systemPrompt()) messageAppend(seeded, messageSystem(text));
  return [...seeded, ...(messages[0]?.type === Context.MessageType.System ? messages.slice(1) : messages)];
}

/**
 * A session resumes only in its own project: refuse one whose recorded
 * ORIGIN folder is not `env.folder` (a session without an origin is allowed).
 * @param {object} env - The resuming Agent's Env.
 * @param {string} id - Session id.
 * @param {string} dir - Sessions folder.
 * @returns {void}
 * @throws {Error} For a session of another folder.
 */
export function resumeOriginCheck(env, id, dir) {
  const origin = Context.originOf({ id, dir });
  if (origin && env && !sameFolder(origin, env.folder)) {
    throw new Error(`session ${id} belongs to ${origin}; resume it in that project (this one is ${env.folder})`);
  }
}


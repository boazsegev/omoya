/**
 * tools/read.js — the `read` tool: a cwd-rooted file access tool,
 * read-only unless `target` saves the result. Thin WRAPPER publishing the callable
 * implemented under tools/read/. The tool scan is NOT recursive:
 * sub-folders are never scanned. read/ owns query normalization,
 * guarded execution and serialization; `target` saves through write/save.js.
 * Shared contracts stay explicit. No helper is independently published as a tool.
 *
 * One exception BY DESIGN: tools/guard/ is the shared guard layer
 * EVERY tool imports (read, write, edit, bash) — the deterministic
 * path resolver (guard/resolve.js) and the fast-path content
 * trip-wire (guard/paths.js); path traversal policy is global,
 * never per-tool (see those files).
 *
 * Helper imports are stamped with the shared refresh revision
 * (toolRevision() — lib/tool-runtime.js, the tiny dependency-free
 * runtime the tool scan publishes it through): every refreshTools()
 * bumps it, the wrapper re-runs, and the helpers re-import fresh —
 * editing any read/* module applies on refresh without touching this
 * wrapper.
 */

import { toolRevision } from "../../../lib/tool-runtime.js"; // the tool-runtime leaf: one instance across cache-busted imports — no whole-library load for a timestamp

const timestamp = toolRevision(); // shared tool-registry revision
const { read, readDescription, readSettingsSchema } = await import(`../../../tools/read/read.js?now=${timestamp}`);

export { read };

export function toolDescription() {
  return { read: readDescription() };
}

/** This tool's own contribution to env.settingsSchema(). */
export function settingsSchema() {
  return readSettingsSchema();
}

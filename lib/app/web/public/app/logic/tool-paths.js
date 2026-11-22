import { parseArgs } from "../../format.js";
import { localLinkPath } from "../../local-links.js";

// Published file tool names; same literal-name policy as read-preview.js.
const FILE_TOOLS = new Set(["read", "write", "edit", "splice", "edit-undo", "file-read", "file-list", "file-search", "file-write", "file-edit", "file-splice", "file-edit-undo"]);

/** Encode a project-relative path as a Markdown-style local link destination. */
const destination = (path) => path.split("/").map(encodeURIComponent).join("/");

/**
 * File and folder paths named by a file tool call, in argument order
 * (`path`, then `source.path`, then `target.path`), ready for `a[data-local-file]`.
 * Pure: inputs are not mutated. Other tools, non-string paths, absolute paths
 * outside `root`, and paths escaping the project yield nothing.
 * @param {string} name Published tool name.
 * @param {unknown} args Arguments object or its JSON text.
 * @param {string} [root=""] Agent folder; absolute paths inside it become project-relative.
 * @returns {Array<{path: string, local: string}>} Distinct targets; `path` is the original text, `local` the link destination.
 */
export function toolFilePaths(name, args, root = "") {
  if (!FILE_TOOLS.has(name)) return [];
  const value = parseArgs(args);
  if (!value || typeof value !== "object") return [];
  const base = root.replace(/\/+$/, "");
  const found = new Map();
  for (const path of [value.path, value.source?.path, value.target?.path]) {
    if (typeof path !== "string" || !path) continue;
    const relative = path.startsWith("/") ? (base && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : null) : path;
    if (relative === null) continue;
    const local = destination(relative);
    const clean = localLinkPath(local);
    if (clean && !found.has(clean)) found.set(clean, { path, local });
  }
  return [...found.values()];
}

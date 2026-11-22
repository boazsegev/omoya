import { fileUrl } from "../../file-opening.js";
import { fileReference } from "./file-reference.js";

/** Resolve a hidden-path browser File against one project's bytes. No input mutation.
 * @param {File} file Dropped file.
 * @param {string} project Public project name.
 * @returns {Promise<string|null>} Sidebar-compatible reference or null; service failures reject.
 */
export async function droppedFileReference(file, project) {
  if (file.size > 10 * 1024 * 1024) return null;
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const response = await fetch(fileUrl("match", { project, path: "" }), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: file.name, size: file.size, sha256 }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Could not match dropped file");
  return typeof data.path === "string" ? fileReference(data.path, project, true) : null;
}

/** Process external drops serially, cancelling after any awaited operation if the
 * originating draft/project/connection is no longer current. Inputs are retained
 * only during this call. Matching errors fall back to normal attachments.
 * @param {Iterable<File>} files Files to resolve.
 * @param {{isCurrent: function(): boolean, match: function(File): Promise<string|null>, insert: function(string): void, attach: function(File): Promise<void>}} actions Draft-bound effects.
 * @returns {Promise<void>}
 */
export async function processDroppedFiles(files, { isCurrent, match, insert, attach }) {
  for (const file of files) {
    if (!isCurrent()) return;
    let reference = null;
    try { reference = await match(file); } catch { /* Offline/unsupported lookup: retain ordinary attachment behavior. */ }
    if (!isCurrent()) return;
    if (reference) insert(reference);
    else await attach(file);
  }
}

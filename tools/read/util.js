/**
 * tools/read/util.js — INTERNAL shared helpers of the `read` tool
 * (never a tool itself: the scan is not recursive).
 */

/**
 * Format one path without allowing control characters to create rows or terminal commands.
 * Ordinary paths are unchanged; escaped paths use JSON string syntax.
 * @param {string} path - Path to display; not mutated or retained.
 * @returns {string} A single-line, control-character-safe path.
 */
export function escapedPath(path) {
  return /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/.test(path)
    ? JSON.stringify(path).replace(/[\u007F-\u009F\u2028\u2029]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`)
    : path;
}

/**
 * info:true summary — metadata + what the query would have returned.
 * `extra` (FILE-specific: characters/lines of the whole file, never a
 * folder's — a directory's own byte size and no text content to
 * count) prints right after size, before the timestamps.
 * @param {string} path
 * @param {import("node:fs").Stats} stat
 * @param {"file"|"folder"} kind
 * @param {string} query
 * @param {{characters?: number, lines?: number}} [extra]
 */
export function infoBlock(path, stat, kind, query, extra) {
  const more = extra
    ? `characters: ${extra.characters}\nlines: ${extra.lines}\n`
    : "";
  return `info for ${escapedPath(path)}:\n` +
    `type: ${kind}\n` +
    `size: ${stat.size} bytes\n` +
    more +
    `created: ${stat.birthtime.toISOString()}\n` +
    `modified: ${stat.mtime.toISOString()}\n` +
    `the requested ${query}`;
}

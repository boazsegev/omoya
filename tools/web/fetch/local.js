import { isAbsolute } from "node:path";
import { toolRevision } from "../../../lib/tool-runtime.js";
const revision = toolRevision();
const { createReadState, guardedPath, openReadFile, readChunk, readError } = await import(`../../read/fs.js?revision=${revision}`);

/** Parse Omoya's file://<agent-relative-path> shorthand, not a host-based file URL. */
export function localFetchPath(url) {
  if (typeof url !== "string" || !/^file:\/\//i.test(url)) return undefined;
  let path;
  try { path = decodeURIComponent(url.slice(7)); } catch { throw new TypeError("web-fetch: invalid file path encoding"); }
  if (!path || isAbsolute(path) || path.includes("\\") || path.includes("\0") || /^[A-Za-z]:/.test(path)) {
    throw new TypeError("web-fetch: file:// requires an agent-relative path");
  }
  return path;
}

/** Read a bounded local regular file under the Agent folder. Never follows symlinks. */
export async function readLocalFetch(url, context, maxBytes) {
  const path = localFetchPath(url);
  const state = createReadState(context);
  // Full saved artifacts are not read-query scans; retain path/time guards but
  // do not impose the inline scan byte budget on the complete local file.
  if (maxBytes === Infinity) state.budgets.scanBytes = Infinity;
  try {
    const { abs } = await guardedPath(path, state);
    const { handle, metadata } = await openReadFile(abs, state);
    try {
      if (metadata.size > maxBytes) throw new Error(`web-fetch response exceeded ${maxBytes} bytes`);
      const bytes = await readChunk(handle, 0, metadata.size, state);
      return bytes;
    } finally { await handle.close(); }
  } catch (error) { throw readError(error, state); }
}

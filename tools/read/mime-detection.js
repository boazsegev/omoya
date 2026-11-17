/** Lightweight MIME presentation helpers; classification belongs to the text decoder, not the filename. */
import { detectMime } from "../../lib/context/mime.js";

/** Legacy explicit byte reads retain filename-first MIME presentation. Inputs are not retained or mutated. */
export function mimeDetect(options = {}) {
  return detectMime(options);
}

/** Text content never advertises binary media solely because of a filename extension. */
export function textMime(path) {
  const mime = detectMime({ path });
  if (mime === "image/svg+xml") return "application/xml";
  if (mime.startsWith("text/") || ["application/json", "application/x-ndjson", "application/xml", "application/yaml", "application/toml"].includes(mime)) return mime;
  return "text/plain";
}

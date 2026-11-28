const PREFIX_BYTES = 1024;

/**
 * Decode textual bytes without mutating or retaining them. Supports declared
 * encodings, not heuristic/browser-complete sniffing. Precedence: Unicode BOM,
 * HTTP charset, format-specific declaration in the first 1024 bytes, UTF-8.
 * @param {Uint8Array} bytes Original document bytes.
 * @param {string} mediaType Lowercase MIME type without parameters.
 * @param {string} [contentType=""] HTTP Content-Type, if available.
 * @returns {string} Decoded Unicode text.
 * @throws {Error} If the selected encoding label is unsupported by the runtime.
 */
export function decodeText(bytes, mediaType, contentType = "") {
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? "utf-8"
    : bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : undefined;
  const prefix = new TextDecoder("windows-1252").decode(bytes.subarray(0, PREFIX_BYTES));
  const encoding = bom ?? charset(contentType) ?? declaration(prefix, mediaType) ?? "utf-8";
  let decoder;
  try { decoder = new TextDecoder(encoding); }
  catch { throw new Error(`web-fetch unsupported text encoding: ${encoding}`); }
  return decoder.decode(bytes);
}

function charset(value) {
  return /(?:^|;)\s*charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s]+))/i.exec(value)?.slice(1).find((part) => part)?.trim() || undefined;
}

function declaration(prefix, mediaType) {
  if (mediaType === "application/xml" || mediaType === "text/xml" || mediaType.endsWith("+xml")) {
    return /^<\?xml\s+[^?]*\bencoding\s*=\s*(?:"([^"]+)"|'([^']+)')[^?]*\?>/.exec(prefix)?.slice(1).find((part) => part);
  }
  if (mediaType !== "text/html") return undefined;
  // Ignore comments and raw-text elements; only actual meta tags declare HTML encodings.
  const cleaned = prefix.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|title|textarea)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "");
  for (const tag of cleaned.matchAll(/<meta\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const attributes = new Map();
    for (const attribute of tag[1].matchAll(/([^\s=/'"<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const name = attribute[1].toLowerCase();
      if (!attributes.has(name)) attributes.set(name, attribute[2] ?? attribute[3] ?? attribute[4] ?? "");
    }
    const direct = attributes.get("charset")?.trim();
    if (direct) return direct;
    if (attributes.get("http-equiv")?.trim().toLowerCase() === "content-type") {
      const label = charset(attributes.get("content") ?? "");
      if (label) return label;
    }
  }
  return undefined;
}

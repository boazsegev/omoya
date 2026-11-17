/** Strict text codec for file mutations; read classification remains the single source of truth. */
import { toolRevision } from "../../lib/tool-runtime.js";
const { textEncoding } = await import(`../read/binary.js?revision=${toolRevision()}`);

/**
 * Recognize a bounded byte-zero sample using the shared read classifier; bytes are not retained or mutated.
 * @param {Buffer} bytes Byte-zero sample.
 * @param {boolean} complete Whether the sample reaches EOF.
 * @returns {{encoding: string, bom: boolean}|null} Supported format, or null for binary.
 */
export function textFormat(bytes, complete = true) {
  const encoding = textEncoding(bytes, { complete });
  if (!encoding) return null;
  const bom = encoding === "utf-8" ? bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    : encoding === "utf-16le" ? bytes[0] === 0xff && bytes[1] === 0xfe : bytes[0] === 0xfe && bytes[1] === 0xff;
  return { encoding, bom };
}

/**
 * Strictly decode complete mutation bytes, removing only their format BOM. Controls are valid text.
 * @param {Buffer} bytes Complete file bytes; not mutated or retained.
 * @param {{encoding: string, bom: boolean}|null} [format] Previously verified format, otherwise detected.
 * @returns {{encoding: string, bom: boolean, text: string}} Decoded text and format.
 * @throws {Error} For unsupported or malformed text.
 */
export function decodeText(bytes, format = textFormat(bytes.subarray(0, 64 * 1024), bytes.length <= 64 * 1024)) {
  if (!format) throw new Error("Mutation requires supported UTF-8/UTF-16 text");
  try {
    const raw = new TextDecoder(format.encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
    return { ...format, text: format.bom ? raw.slice(1) : raw };
  } catch { throw new Error("Mutation requires supported UTF-8/UTF-16 text; malformed input refused"); }
}

/**
 * Encode well-formed Unicode without changing format; a leading text U+FEFF is content, not a format override.
 * @param {string} text Text; not mutated or retained.
 * @param {{encoding: string, bom: boolean}} [format] Defaults to BOM-less UTF-8.
 * @returns {Buffer} Newly allocated encoded bytes.
 * @throws {Error} For unpaired Unicode surrogates (rather than silently replacing them).
 */
export function encodeText(text, { encoding = "utf-8", bom = false } = {}) {
  validateText(text);
  const bytes = Buffer.from(`${bom ? "\uFEFF" : ""}${text}`, encoding === "utf-8" ? "utf8" : "utf16le");
  if (encoding === "utf-16be") bytes.swap16();
  return bytes;
}

/** Reject malformed Unicode strings; valid controls, including NUL, are allowed. Inputs are not retained. */
export function validateText(text) {
  if (!text.isWellFormed()) throw new Error("Malformed Unicode text: unpaired surrogate refused");
}

/** Compare encoding and BOM identity without conflating normalized content or newline style. */
export function sameFormat(left, right) {
  return left.encoding === right.encoding && left.bom === right.bom;
}

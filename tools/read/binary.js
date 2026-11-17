/** Content-only text classification shared by reads; extensions never choose an encoding. */
const SCAN_LIMIT = 64 * 1024;

function readableWide(buffer, encoding, complete, hasBom) {
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(buffer, { stream: !complete });
    return hasBom || !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text);
  } catch { return false; }
}

/**
 * Detect valid UTF-8, BOM-declared UTF-16, or readable NUL-pattern UTF-16. UTF-8 and BOM-declared UTF-16 permit controls.
 * BOM-less UTF-16 needs a readable NUL-pattern to avoid treating arbitrary binary byte pairs as wide text.
 * Bytes are neither retained nor mutated.
 * @param {Uint8Array} buffer Sample beginning at byte zero.
 * @param {{complete?: boolean}} [options] Whether the sample reaches EOF (default true).
 * @returns {string|null} Decoder encoding, or null for binary. Incomplete trailing units are allowed only before EOF.
 */
export function textEncoding(buffer, { complete = true } = {}) {
  let encoding;
  if (buffer[0] === 0xff && buffer[1] === 0xfe) encoding = "utf-16le";
  else if (buffer[0] === 0xfe && buffer[1] === 0xff) encoding = "utf-16be";
  else {
    let even = 0;
    let odd = 0;
    const pairs = Math.floor(buffer.length / 2);
    for (let i = 0; i < pairs * 2; i += 2) {
      if (buffer[i] === 0) even++;
      if (buffer[i + 1] === 0) odd++;
    }
    if (pairs && odd / pairs > 0.3) encoding = "utf-16le";
    else if (pairs && even / pairs > 0.3) encoding = "utf-16be";
  }
  const hasBom = buffer[0] === 0xff && buffer[1] === 0xfe || buffer[0] === 0xfe && buffer[1] === 0xff;
  if (encoding && readableWide(buffer, encoding, complete, hasBom)) return encoding;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buffer, { stream: !complete });
    return "utf-8";
  } catch { return null; }
}

/** Content-only bounded judgment. A sample boundary may end within a Unicode sequence. */
export function isBinary(buffer) {
  const sample = buffer.subarray(0, SCAN_LIMIT);
  return textEncoding(sample, { complete: sample.length === buffer.length }) === null;
}

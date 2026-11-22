/** File inspection presentation over a single shared read-engine operation. */
import { toolRevision } from "../../lib/tool-runtime.js";
const revision = toolRevision();
const { executeFileReadQuery } = await import(`../read/engine.js?revision=${revision}`);
const { sourceLines } = await import(`../read/text.js?revision=${revision}`);
const { escapedPath } = await import(`../read/util.js?revision=${revision}`);

function statusText(result) {
  return result.status.length ? `\n[${result.status.join("; ")}]` : "";
}

function boundedText(text, limit) {
  if (Buffer.byteLength(text) <= limit) return text;
  const notice = "\n[raise read.outputBytes]";
  const suffix = Buffer.byteLength(notice) <= limit ? notice : "";
  const bytes = Buffer.from(text);
  let end = Math.min(bytes.length, limit - Buffer.byteLength(suffix));
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8") + suffix;
}

function metadataText(args, result) {
  const disk = `${result.metadata.size} disk bytes (whole file)`;
  const suffix = `${disk}, ${result.mime ?? "MIME unavailable"}, modified ${result.metadata.mtime.toISOString()}`;
  if (result.classification === "binary") return `${escapedPath(args.path)}: ${result.byteCount ?? "unavailable"} bytes selected, ${suffix}${statusText(result)}`;
  if (!result.complete || !result.selectionComplete) return `${escapedPath(args.path)}: ${suffix}; selected lines unavailable, characters unavailable, UTF-8 bytes unavailable${statusText(result)}`;
  let text = result.payload;
  if (args.offset < 0 && args.limit !== undefined) {
    text = args.lines === false ? Array.from(text).slice(0, args.limit).join("") : selectedLines(text, args.limit);
  }
  return `${escapedPath(args.path)}: ${sourceLines(text).length} lines, ${Array.from(text).length} characters, ${Buffer.byteLength(text)} UTF-8 bytes, ${suffix}`;
}

function selectedLines(text, count) {
  const lines = sourceLines(text);
  return lines.slice(0, count).join("\n") + (count > 0 && lines.length > 0 && (count < lines.length || text.endsWith("\n")) ? "\n" : "");
}

function incomplete(result) {
  if (result.status.some((status) => status.startsWith("Selected line exceeds"))) return "Line too large; use lines: false with offset/limit";
  return `Read incomplete; ${result.classification === "text" ? "narrow offset/limit" : "inspect available metadata or increase read budgets"}${statusText(result)}`;
}

function binaryText(result) {
  const { start, total } = result.location;
  const payload = result.payload;
  if (!payload.length) return `[${result.mime}; empty selection]${statusText(result)}`;
  const rows = [];
  let rowBytes = 0;
  let shown = 0;
  for (let i = 0; i < payload.length; i += 16) {
    const chunk = payload.subarray(i, i + 16);
    const row = `${start + i}: ${chunk.toString("hex").match(/../g).join(" ")} ${Array.from(chunk, (byte) => byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ".").join("")}`;
    const next = start + i + chunk.length;
    const suffix = next <= total ? `\nmore: offset ${next}` : "";
    const framing = Buffer.byteLength(`[${result.mime}; bytes ${start}-${next - 1} of ${total}]\n${statusText(result)}${suffix}`);
    const cost = Buffer.byteLength(row) + Number(rows.length > 0);
    if (framing + rowBytes + cost > result.outputLimit) break;
    rows.push(row);
    rowBytes += cost;
    shown += chunk.length;
  }
  if (!shown) return "Raise read.outputBytes or request limit: 1";
  const next = start + shown;
  return `[${result.mime}; bytes ${start}-${next - 1} of ${total}]\n${rows.join("\n")}${statusText(result)}${next <= total ? `\nmore: offset ${next}` : ""}`;
}

function textResponse(args, result) {
  const { location } = result;
  const lines = location.unit === "lines";
  const units = lines ? sourceLines(result.payload) : Array.from(result.payload);
  if (args.limit !== undefined && units.length > args.limit) units.length = args.limit;
  if (!units.length) return `[${result.mime}; empty selection]${statusText(result)}`;
  const endRelative = location.endRelative;
  const start = endRelative ? location.offset : location.start;
  const status = statusText(result);
  const frame = (count) => {
    const end = start + count - 1;
    const header = endRelative
      ? `end-relative ${location.unit} ${start} to ${end}; absolute coordinates unavailable`
      : `${location.unit} ${start}-${end}${location.total === undefined ? " (total unknown; prefix scan)" : ` of ${location.total}`}`;
    const next = start + count;
    const more = endRelative ? next < 0 : count < units.length || (location.total === undefined ? !result.sourceComplete : next <= location.total);
    return { prefix: `[${result.mime}; ${header}]\n`, suffix: `${status}${more ? `\nmore: offset ${next}` : ""}` };
  };
  let shown = 0;
  let used = 0;
  for (let index = 0; index < units.length; index++) {
    used += Buffer.byteLength(units[index]);
    const count = index + 1;
    const trailing = lines && (count < units.length || result.payload.endsWith("\n"));
    const selectedBytes = used + (lines ? index + Number(trailing) : 0);
    const { prefix, suffix } = frame(count);
    if (selectedBytes + Buffer.byteLength(prefix) + Buffer.byteLength(suffix) > result.outputLimit) {
      // Only the final candidate can shrink framing by dropping a continuation.
      if (count < units.length) {
        const full = units.join(lines ? "\n" : "") + (lines && result.payload.endsWith("\n") ? "\n" : "");
        const final = frame(units.length);
        if (Buffer.byteLength(final.prefix) + Buffer.byteLength(full) + Buffer.byteLength(final.suffix) <= result.outputLimit) shown = units.length;
      }
      break;
    }
    shown = count;
  }
  if (!shown) return lines ? "Line too large; use lines: false with offset/limit" : "Raise read.outputBytes or narrow offset/limit";
  const selected = units.slice(0, shown).join(lines ? "\n" : "") + (lines && (shown < units.length || result.payload.endsWith("\n")) ? "\n" : "");
  const { prefix, suffix } = frame(shown);
  return prefix + selected + suffix;
}

/**
 * Inspect normalized file-read input without rereading to obtain decorative totals. Inputs are not mutated or retained.
 * @param {{path: string, offset?: number, limit?: number, lines?: boolean, info?: boolean, binary?: string|boolean}} args Normalized input.
 * @param {object} context Borrowed read scope, cancellation and host budgets.
 * @returns {Promise<string|object[]>} Text with truthful coordinates/status, or a complete provider-native file block.
 * @throws {Error} Invalid paths, folders, offsets, or line selection on binary content. Queries are retry-safe.
 */
export async function inspect(args, context) {
  const fileSupports = (mime) => {
    try { return context.io?.fileSupports?.(mime) === true; }
    catch { return false; } // No active provider: use ordinary text/byte inspection.
  };
  const result = await executeFileReadQuery(args, context, { fileSupports });
  const output = inspectionResponse(args, result);
  return typeof output === "string" ? boundedText(output, result.outputLimit) : output;
}

function inspectionResponse(args, result) {
  if (args.info) return metadataText(args, result);
  if (result.classification === "binary") {
    if (result.nativeFile) {
      if (!result.selectionComplete || !Buffer.isBuffer(result.payload)) return `File not sent; reduce its size or use binary: force${statusText(result)}`;
      return [{ type: "binary", mime: result.mime, filename: args.path.split("/").pop(), content: result.payload.toString("base64") }];
    }
    if (!Buffer.isBuffer(result.payload)) return incomplete(result);
    return binaryText(result);
  }
  if (!result.complete || !result.selectionComplete) return incomplete(result);
  return textResponse(args, result);
}

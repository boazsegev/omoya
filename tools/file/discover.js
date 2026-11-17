/** File discovery execution and file-tool text response framing. */
import { toolRevision } from "../../lib/tool-runtime.js";
const revision = toolRevision();
const { executeReadQuery } = await import(`../read/engine.js?revision=${revision}`);
const { escapedPath } = await import(`../read/util.js?revision=${revision}`);

function notices(result) {
  return [...Object.entries(result.skips).filter(([, count]) => count).map(([kind, count]) => `${count} ${kind} skipped`), ...result.status.map((status) => status.replace("narrow the query or use annotate:false", "use file-read with lines: false and offset/limit").replace("use binary: true to read or search bytes", "use file-read with lines: false"))];
}

/**
 * Bound a file-tool text body and append operational notices/continuation separately.
 * @param {string} body - Serialized payload, not retained.
 * @param {object} result - Read-engine result, not mutated or retained.
 * @param {number} [next] - First position of the next page, when known.
 * @returns {string} Byte-bounded response. Truncation keeps complete rows and
 *   requests narrowing; no continuation is given that could skip omitted rows.
 */
export function bounded(body, result, next) {
  const cap = result.outputLimit ?? 65536;
  const status = notices(result);
  const output = `${body}${status.length ? `\n[${status.join("; ")}]` : ""}${next === undefined ? "" : `\nmore: offset ${next}`}`;
  if (Buffer.byteLength(output) <= cap) return output;
  const notice = "[output truncated; narrow the selection]";
  // Extremely small host limits cannot hold a complete recovery sentence.
  const marker = cap >= notice.length ? notice : cap >= 14 ? "[narrow query]" : "!";
  const rows = [];
  let used = Buffer.byteLength(marker);
  for (const row of body.split("\n")) {
    const cost = Buffer.byteLength(row) + 1;
    if (used + cost > cap) break;
    rows.push(row);
    used += cost;
  }
  return [...rows, marker].join("\n");
}

/**
 * Execute a normalized file-list/file-search query within the shared read budgets.
 * @param {"file-list"|"file-search"} name - Discovery tool name.
 * @param {object} args - Schema-normalized arguments, not mutated or retained.
 * @param {object} context - Read context; borrowed for this operation only.
 * @returns {Promise<string>} Escaped rows plus completeness and paging notices.
 * @throws {Error} Invalid patterns or guarded-read failures; callers may narrow/retry.
 */
export async function discover(name, args, context) {
  const search = name === "file-search";
  if (search && !args.literal) {
    try { new RegExp(args.pattern); } catch (error) { throw new Error(`${error.message}; use literal: true for plain text`); }
  }
  const result = await executeReadQuery({ path: args.path || ".", glob: args.glob, exclude: args.exclude, ignore: args.ignore,
    recursive: search || Boolean(args.glob), limit: args.limit,
    offset: args.offset,
    ...(search ? { info: args.files, search: { [args.literal ? "text" : "regex"]: args.pattern, ignoreCase: args.ignoreCase, invert: args.invert, before: args.context, after: args.context } } : { info: true }),
  }, context, { rowPagination: search && !args.files });
  let rows;
  if (search && args.files) rows = result.matchingFiles.map((record) => `${escapedPath(record.path)}: ${record.count} matches`);
  else if (search) rows = result.records.map((record) => `${result.kind === "folder" ? `${escapedPath(record.path)}:` : ""}${record.line}${record.context ? "- " : ": "}${record.text}${record.excerpt ? " [excerpt; use file-read lines: false]" : ""}`);
  else if (result.kind === "file") rows = args.offset === 0 && args.limit > 0 ? [`${escapedPath(args.path)} (${result.metadata.size} bytes)`] : [];
  else rows = result.records.map((record) => `${escapedPath(record.path)}${record.size === undefined ? "" : ` (${record.size} bytes)`}`);
  const total = search ? result.matchingFileCount : result.selected;
  const more = search && !args.files ? result.pageFull || result.outputFull : args.offset + rows.length < total;
  const empty = args.limit === 0 ? "No rows requested; set limit above 0." : !result.complete || !result.selectionComplete ? "No rows on this page; scan incomplete. Narrow path or pattern." : args.offset > 0 ? "No rows on this page; scan complete. Use offset 0 to restart." : search ? "No matches; scan complete." : "No entries; scan complete.";
  return bounded(rows.join("\n") || empty, result,
    more && args.limit > 0 && rows.length > 0 ? args.offset + rows.length : undefined);
}

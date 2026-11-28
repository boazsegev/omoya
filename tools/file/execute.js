import { findEditMatches, localNewlines } from "./matching.js";
import Agent from "../../lib/agent.js";
/** New file-tool boundary: normalize once, reuse guarded read and save engines. */
import { randomUUID, createHash } from "node:crypto";
import { toolRevision } from "../../lib/tool-runtime.js";
const revision = toolRevision();
const { fileDescriptions } = await import(`./schema.js?revision=${revision}`);
const { executeReadQuery } = await import(`../read/engine.js?revision=${revision}`);
const { inspect } = await import(`./inspect.js?revision=${revision}`);
const { discover } = await import(`./discover.js?revision=${revision}`);
const { sourceLines } = await import(`../read/text.js?revision=${revision}`);
const { escapedPath } = await import(`../read/util.js?revision=${revision}`);
const { saveTarget, savePayload } = await import(`../write/save.js?revision=${revision}`);
const { enforceContentPolicy } = await import(`../guard/paths.js?now=${revision}`);
const { queueEdit } = await import(`../edit/queue.js?now=${revision}`);
const { recordEdit, peekEdit, removeEdit, unifiedPatch } = await import(`../edit/diff.js?now=${revision}`);
const { textFormat, decodeText, encodeText, validateText, sameFormat } = await import(`./codec.js?revision=${revision}`);
const { readBudgets } = await import(`../read/fs.js?revision=${revision}`);

function normalize(value, schema, label) {
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
    for (const key of Object.keys(value)) if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unknown ${label} field: ${key}`);
    const result = {};
    for (const [key, spec] of Object.entries(schema.properties)) {
      const input = value[key] ?? spec.default;
      if (input !== undefined) result[key] = normalize(input, spec, `${label}.${key}`);
      else if (schema.required?.includes(key)) throw new Error(`${label}.${key} is required`);
    }
    return result;
  }
  if (schema.type === "array") {
    const items = Array.isArray(value) ? value : [value];
    if (items.length < (schema.minItems ?? 0)) throw new Error(`${label} needs at least ${schema.minItems} item(s)`);
    return items.map((item) => normalize(item, schema.items, label));
  }
  if (schema.type === "integer" && typeof value === "string" && /^-?\d+$/.test(value)) value = Number(value);
  if (schema.type === "boolean" && ["true", "false"].includes(value)) value = value === "true";
  if (schema.type === "integer" ? !Number.isSafeInteger(value) : typeof value !== schema.type) throw new TypeError(`${label} must be ${schema.type}`);
  if (schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum) throw new RangeError(`${label} is outside ${schema.minimum ?? "unbounded"}..${schema.maximum ?? "unbounded"}`);
  if (typeof value === "string" && (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity))) throw new Error(`${label} has invalid length`);
  return value;
}

async function snapshot(path, context) {
  const result = await executeReadQuery({ path, binary: true, base64: true, bytes: { from: 0, to: readBudgets(context).fileBytes } }, context, { artifact: true });
  if (result.kind !== "file" || !result.complete || !result.selectionComplete || !Buffer.isBuffer(result.payload) || result.payload.length !== result.metadata.size) throw new Error("Mutation requires complete supported UTF-8/UTF-16 text within read budgets");
  return result.payload;
}

function normalizedText(text) {
  return { ending: (text.match(/\r\n/g) ?? []).length > (text.match(/(?<!\r)\n/g) ?? []).length ? "\r\n" : "\n", text: text.replace(/\r\n/g, "\n") };
}

async function overwriteFormat(path, context) {
  const budgets = readBudgets(context);
  const limit = Math.min(64 * 1024, budgets.fileBytes, budgets.scanBytes, budgets.artifactBytes);
  try {
    const result = await executeReadQuery({ path, binary: true, base64: true, bytes: { from: 0, to: limit } }, context, { artifact: true });
    if (result.kind !== "file" || !result.complete || !result.selectionComplete || !Buffer.isBuffer(result.payload)) throw new Error("Cannot recognize overwrite encoding within read budgets");
    // Whole-file replacement discards the old body; only recognize its bounded prefix.
    return { exists: true, format: textFormat(result.payload, result.payload.length === result.metadata.size) ?? { encoding: "utf-8", bom: false } };
  } catch (error) {
    if (error.code === "ENOENT") return { exists: false, format: { encoding: "utf-8", bom: false } };
    throw error;
  }
}

async function mutate(name, args, context) {
  const target = await saveTarget(name === "file-splice" ? args.target.path : args.path, context);
  const targetLabel = escapedPath(target.path);
  const id = context?.call?.callId ?? randomUUID();
  let source;
  if (name === "file-splice") {
    const src = await saveTarget(args.source.path, context);
    if (src.resolved === target.resolved) throw new Error("source and target must differ");
    source = normalizedText(decodeText(await snapshot(args.source.path, context)).text).text;
  }
  return queueEdit(target.resolved, async () => {
    let approvalRequested = false;
    const ask = context?.agent?.can?.interact !== false && typeof context?.question?.ask === "function" ? context.question.ask : undefined;
    const policyContext = ask ? { agent: context?.agent, question: { ask: async (questions) => {
      approvalRequested = true;
      return await ask(questions);
    } } } : context;
    const approve = (content) => enforceContentPolicy({ path: target.path, content, context: policyContext, ask: Boolean(ask), askable: true, cwd: target.scope.boundary, lax: true });
    if (name === "file-write") {
      // Whole-file replacement is deliberate, including updates made during approval.
      validateText(args.content);
      await approve(args.content);
      const { exists, format } = await overwriteFormat(target.path, context);
      // Full-file text may already include the existing BOM; never prepend it twice.
      const content = format.bom ? args.content.replace(/^\uFEFF/, "") : args.content;
      await savePayload(target, { payload: encodeText(content, format), binary: true }, context);
      return `Wrote ${sourceLines(args.content).length} lines to ${targetLabel} (${exists ? "replaced" : "created"})`;
    }
    const original = await snapshot(target.path, context);
    const recordedUndo = name === "file-edit-undo" ? peekEdit(args.editId, context) : undefined;
    // Exact post-image bytes disambiguate BOM-less UTF-16 that became empty or lost its NUL pattern.
    const exactRecorded = recordedUndo?.format && recordedUndo.postBytesHash === createHash("sha256").update(original).digest("hex");
    const decoded = exactRecorded ? decodeText(original, recordedUndo.format) : decodeText(original);
    const format = { encoding: decoded.encoding, bom: decoded.bom };
    const normalized = normalizedText(decoded.text);
    const before = decoded.text;
    const ending = exactRecorded ? recordedUndo.ending ?? normalized.ending : normalized.ending;
    let after;
    let undoEntry;
    let records;
    let confirmation;
    let introduced;
    if (name === "file-edit-undo") {
      undoEntry = recordedUndo;
      if (!undoEntry) throw new Error("Unknown edit id; use a recent successful edit id");
      const recorded = await saveTarget(undoEntry.path, context);
      if (recorded.resolved !== target.resolved) throw new Error("Edit id path mismatch");
      if (undoEntry.format && !sameFormat(format, undoEntry.format)) throw new Error("File drifted: text encoding or BOM changed; read it and make a targeted edit");
      confirmation = `Reverted ${args.editId} in ${targetLabel}. Redo id: ${id}`;
      introduced = undoEntry.edits.map((edit) => edit.oldText);
      // Invert each region, translating its offset into the restored text for redo.
      records = [];
      let delta = 0;
      let beforeHash;
      for (const edit of undoEntry.edits) {
        if (before.slice(edit.at, edit.at + edit.newText.length) !== edit.newText || edit.newText === "" && edit.postHash !== (beforeHash ??= createHash("sha256").update(before).digest("hex"))) throw new Error("File drifted; read it and make a targeted edit");
        records.push({ oldText: edit.newText, newText: edit.oldText, at: edit.at + delta });
        delta += edit.oldText.length - edit.newText.length;
      }
      after = before;
      for (const edit of [...undoEntry.edits].reverse()) after = after.slice(0, edit.at) + edit.oldText + after.slice(edit.at + edit.newText.length);
    } else if (name === "file-edit") {
      introduced = args.edits.map((edit) => edit.newText);
      const matches = args.edits.flatMap((edit) => findEditMatches(before, edit));
      matches.sort((a, b) => a.at - b.at);
      for (let i = 1; i < matches.length; i++) if (matches[i].at < matches[i - 1].at + matches[i - 1].oldText.length) throw new Error("Overlapping edits; merge them");
      confirmation = `Replaced ${matches.length} matches in ${targetLabel}${matches.some((match) => match.fuzzy) ? " (fuzzy matching used)" : ""}. Edit id: ${id}`;
      let delta = 0;
      records = matches.map((edit) => {
        const record = { oldText: edit.oldText, newText: edit.newText, at: edit.at + delta };
        delta += edit.newText.length - edit.oldText.length;
        return record;
      });
      after = before;
      for (const edit of matches.reverse()) after = after.slice(0, edit.at) + edit.newText + after.slice(edit.at + edit.oldText.length);
    } else {
      const srcLines = sourceLines(source);
      const dstLines = sourceLines(before);
      const { source: src, target: dst } = args;
      const sourceTo = src.to ?? srcLines.length;
      const insert = dst.to === undefined || dst.to < dst.from;
      const targetTo = insert ? dst.from - 1 : dst.to;
      const count = sourceTo - src.from + 1;
      if (count < 1 || src.from > srcLines.length || sourceTo > srcLines.length || dst.from > dstLines.length + (insert ? 1 : 0) || targetTo > dstLines.length) throw new Error(`Invalid coordinates: source ${srcLines.length} lines; target ${dstLines.length} lines`);
      const offsets = [0];
      for (const line of dstLines) offsets.push(Math.min(before.length, offsets.at(-1) + line.length + 1));
      let copied = srcLines.slice(src.from - 1, sourceTo).join("\n");
      if (sourceTo < srcLines.length || source.endsWith("\n")) copied += "\n";
      const from = offsets[dst.from - 1];
      const to = offsets[targetTo];
      if (to < before.length && !copied.endsWith("\n")) copied += "\n";
      if (from === before.length && before && !before.endsWith("\n")) copied = `\n${copied}`;
      copied = localNewlines(copied, before, from);
      introduced = [copied];
      after = before.slice(0, from) + copied + before.slice(to);
      confirmation = `${insert ? "Inserted" : `Replaced ${targetTo - dst.from + 1} lines at ${targetLabel}:${dst.from} with`} ${count} lines from ${escapedPath(args.source.path)}:${src.from}${insert ? ` at ${targetLabel}:${dst.from}` : ""}; now ${targetLabel}:${dst.from}-${dst.from + count - 1} of ${sourceLines(after).length}. Edit id: ${id}`;
    }
    if (after === before) return { result: `No change to ${targetLabel}`, display: "" };
    for (const content of introduced) await approve(content);
    // Only an actual approval wait needs a second snapshot; compare raw BOM/newlines too.
    if (approvalRequested && !(await snapshot(target.path, context)).equals(original)) throw new Error("File drifted while preparing the change; read it and make a targeted edit");
    const payload = encodeText(after, format);
    await savePayload(target, { payload, binary: true }, context);
    if (!records) {
      let start = 0;
      while (start < before.length && start < after.length && before[start] === after[start]) start++;
      let suffix = 0;
      while (suffix < before.length - start && suffix < after.length - start && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
      records = [{ oldText: before.slice(start, before.length - suffix), newText: after.slice(start, after.length - suffix), at: start }];
    }
    let postHash;
    for (const record of records) if (record.newText === "") record.postHash = postHash ??= createHash("sha256").update(after).digest("hex");
    recordEdit(id, { path: target.path, ending, format, postBytesHash: createHash("sha256").update(payload).digest("hex"), edits: records }, context);
    if (undoEntry) removeEdit(args.editId, context);
    return { result: confirmation, display: unifiedPatch(target.path, before, after) };
  });
}

/** Validate and execute a new file tool; inputs are not mutated or retained. */
export async function executeFile(name, input = {}, context) {
  // Liberal insertion sentinels never turn into a destructive replacement.
  if (name === "file-splice" && input?.target && typeof input.target === "object") {
    const to = input.target.to;
    const numericTo = typeof to === "string" && /^-?\d+$/.test(to) ? Number(to) : to;
    if (to === false || to === null || to === "" || to === "false" || Number.isSafeInteger(numericTo) && numericTo < Number(input.target.from)) input = { ...input, target: { ...input.target, to: 0 } };
  }
  if (name === "file-read" && [true, false, "true", "false"].includes(input?.binary)) {
    input = { ...input, binary: input.binary === true || input.binary === "true" ? "force" : "auto" };
  }
  const args = normalize(input, fileDescriptions()[name].inputSchema, name);
  if (name === "file-edit") for (const edit of args.edits) {
    validateText(edit.oldText);
    validateText(edit.newText);
    edit.oldText = edit.oldText.replace(/\r\n/g, "\n");
    edit.newText = edit.newText.replace(/\r\n/g, "\n");
  }
  if (name === "file-read") {
    const result = await inspect(args, context);
    Agent.fileActivityRecord(name, args, context);
    return result;
  }
  if (["file-list", "file-search"].includes(name)) return discover(name, args, context);
  try {
    const result = await mutate(name, args, context);
    Agent.fileActivityRecord(name, args, context);
    return result;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("path traversal refused:")) {
      const approval = context?.agent?.can?.interact !== false && typeof context?.question?.ask === "function"
        ? "Permission was not granted" : "Interactive approval is unavailable";
      error.message = error.message.replace(", or call again with ask: true to request the user's permission.", `. ${approval}; remove the flagged reference or use a relative reference within the working folder.`);
    }
    throw error;
  }
}

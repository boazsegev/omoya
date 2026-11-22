/** Shared read-query execution contract. Wrappers serialize results; write never dispatches a provider tool. */
import { toolRevision } from "../../lib/tool-runtime.js";
const revision = toolRevision();
import { lstat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
const { normalizeReadQuery } = await import(`./query.js?revision=${revision}`);
const { relativeCwdPath } = await import(`../guard/resolve.js?now=${revision}`);
const { createReadState, selectReadBoundary, guardedPath, openReadFile, readChunk, directoryEntries, charge, checkReadState, relativeReadPath, readError, ReadBudgetError } = await import(`./fs.js?revision=${revision}`);
const { matchesGlob } = await import(`./glob.js?revision=${revision}`);
const { ancestorIgnores, loadIgnore, isIgnored, isSystemFile } = await import(`./ignore.js?revision=${revision}`);
const { loadText, selectText, sourceLines, rangeBounds, BinaryFileError } = await import(`./text.js?revision=${revision}`);
const { matchSearch, closeSearch } = await import(`./search.js?revision=${revision}`);
const { mimeDetect, textMime } = await import(`./mime-detection.js?revision=${revision}`);
const { textEncoding } = await import(`./binary.js?revision=${revision}`);
const { escapedPath } = await import(`./util.js?revision=${revision}`);

function accepts(path, query) {
  return (!query.glob.length || query.glob.some((glob) => matchesGlob(path, glob))) && !query.exclude.some((glob) => matchesGlob(path, glob));
}

function excludedDirectory(path, query) {
  return query.exclude.some((glob) => matchesGlob(path, glob) || matchesGlob(`${path}/`, glob));
}

async function* walk(abs, query, state, skips, stack) {
  checkReadState(state);
  const base = relative(state.scope.boundary, abs).split(sep).join("/");
  const own = query.ignore ? await loadIgnore(abs, base, state) : null;
  const ignores = own ? [...stack, own] : stack;
  for (const entry of await directoryEntries(abs, state)) {
    checkReadState(state);
    const target = join(abs, entry.name);
    const path = relative(state.root, target).split(sep).join("/");
    const projectPath = relative(state.scope.boundary, target).split(sep).join("/");
    if (entry.isSymbolicLink()) { skips.symlink++; continue; }
    const dir = entry.isDirectory();
    if (!dir && !entry.isFile()) { skips.special++; continue; }
    if (query.ignore && (isSystemFile(projectPath) || isIgnored(ignores, `${projectPath}${dir ? "/" : ""}`, state))) { skips.ignored++; continue; }
    if (dir && excludedDirectory(path, query)) continue;
    // Dirents decide relevance before metadata I/O; directories are guarded when opened.
    if (!dir && !accepts(path, query)) continue;
    let metadata;
    try { metadata = dir ? entry : await lstat(target); }
    catch (error) {
      if (["ENOENT", "EACCES", "EPERM"].includes(error.code)) { skips.unreadable++; continue; }
      throw error;
    }
    if (metadata.isSymbolicLink()) { skips.symlink++; continue; }
    if (!metadata.isFile() && !metadata.isDirectory()) { skips.special++; continue; }

    if (dir) {
      if (!query.glob.length && !query.search) yield { abs: target, path: `${path}/`, metadata };
      if (query.recursive) {
        try { yield* walk(target, query, state, skips, ignores); }
        catch (error) {
          if (["ENOENT", "EACCES", "EPERM"].includes(error.code)) skips.unreadable++;
          else throw error;
        }
      }
    } else yield { abs: target, path, metadata };
  }
}

function skipped() { return { symlink: 0, special: 0, ignored: 0, binary: 0, oversized: 0, unreadable: 0 }; }

function rootHint(state, path) {
  if (![".", "./"].includes(path) || state.scope.cwd === state.scope.project) return null;
  const folder = relative(state.scope.project, state.scope.cwd).split(sep).join("/");
  const up = relative(state.scope.cwd, state.scope.project).split(sep).join("/");
  return `Hint: you're in \`./${folder}\`, use \`${up}/\` to read files from the root project.`;
}

/** Normalize and execute within finite host budgets. Result payload and completeness/status are separate. */
export async function executeReadQuery(args, context, { artifact = false, rowPagination = false } = {}) {
  const state = createReadState(context, artifact);
  state.rowPagination = rowPagination;
  return await runQuery(normalizeReadQuery(args, { artifact }), state);
}

/**
 * Inspect a file through one guarded open: classify bytes, select content, return known coordinates and stat facts.
 * @param {{path: string, offset?: number, limit?: number, lines?: boolean, info?: boolean, binary?: string|boolean}} args Normalized file-read input; not retained or mutated.
 * @param {object} context Read scope, cancellation and finite host budgets.
 * @param {{fileSupports?: function(string): boolean}} [options={}] Pure synchronous native-file capability predicate; defaults to unsupported.
 * @returns {Promise<object>} Shared read result; unknown totals/absolute tail positions stay undefined.
 * @throws {Error} For invalid paths, folders, zero offsets, or lines:true on binary content. Safe to retry queries.
 */
export async function executeFileReadQuery(args, context, { fileSupports = () => false } = {}) {
  const state = createReadState(context);
  state.fileSelection = args;
  state.fileSupports = fileSupports;
  return await runQuery(normalizeReadQuery({ path: args.path, info: args.info }), state);
}

async function runQuery(query, state) {
  try {
    try { return await executeQuery(query, state); }
    finally { await closeSearch(state); }
  } catch (error) { throw readError(error, state); }
}

async function executeQuery(query, state) {
  selectReadBoundary(query.path, state.scope);
  query.path = relativeCwdPath(query.path, state.scope);
  let inspected;
  try { inspected = await guardedPath(query.path, state); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    const safe = readError(error, state);
    safe.message = `ENOENT: no such file or directory, '${escapedPath(query.path)}'${rootHint(state, ".") ? ` ${rootHint(state, ".")}` : ""}`;
    safe.stack = `Error: ${safe.message}`;
    throw safe;
  }
  const result = { query, source: inspected.abs, metadata: inspected.metadata, kind: inspected.metadata.isDirectory() ? "folder" : "file",
    records: [], payload: "", binary: false, complete: true, selectionComplete: true, status: [], skips: skipped(),
    selected: 0, returned: 0, scannedBytes: 0, totals: null, matchingFiles: [], hint: rootHint(state, query.path) };
  state.root = inspected.abs;
  if (result.kind === "folder" && state.fileSelection) throw new Error("Use file-list for folders");
  if (result.kind === "folder") validateFolder(query);
  if (!query.info && result.kind === "folder" && query.limit === 0) return { ...result, outputLimit: state.outputLimit };
  try {
    if (result.kind === "folder") await folderQuery(result, state);
    else await fileQuery(result, state);
  } catch (error) {
    if (error instanceof BinaryFileError && result.kind === "file" && !query.binary) {
      result.binarySkipped = true;
      result.selectionComplete = false;
      result.status.push(error.message);
    } else {
      if (!(error instanceof ReadBudgetError)) throw error;
      result.complete = false;
      result.selectionComplete = false;
      result.status.push(error.message);
    }
  }
  result.scannedBytes = state.scanned;
  result.outputLimit = state.outputLimit;
  return result;
}

async function fileQuery(result, state) {
  const { query } = result;
  if (!accepts(relativeReadPath(result.source, state), query)) throw new Error("The requested file does not match glob/exclude filters");
  charge(state, "files", 1);
  const opened = await openReadFile(result.source, state);
  try {
    result.metadata = opened.metadata;
    let detected;
    if (state.fileSelection) {
      detected = await fileSelectionPrepare(result, opened, state);
      if (query.binary) return await byteQuery(result, opened, state, detected.sample);
    }
    if (query.binary && !query.search) return await byteQuery(result, opened, state);
    result.mime = textMime(result.source);
    let loaded;
    try { loaded = await loadText(opened, query, state, detected); }
    catch (error) {
      if (!(error instanceof BinaryFileError) || !state.fileSelection) throw error;
      detected = await fileSelectionPrepare(result, opened, state, { sample: detected.sample, encoding: null });
      return await byteQuery(result, opened, state, detected.sample);
    }
    const selection = query.search && !query.info && !query.lines && !query.characters && !query.bytes
      ? { text: loaded.text, lineOffset: 1 } : selectText(loaded, query, { location: Boolean(state.fileSelection) });
    result.totals = selection.totals;
    result.descriptions = selection.descriptions;
    result.location = selection.location;
    result.sourceComplete = loaded.complete;
    result.encoding = loaded.encoding;
    if (query.search) await searchFile(result, { path: query.path, ...selection }, state);
    else result.payload = selection.text;
  } finally { await opened.handle.close(); }
}

async function fileSelectionPrepare(result, opened, state, detected) {
  const args = state.fileSelection;
  const offset = args.offset ?? 1;
  if (!Number.isSafeInteger(offset) || offset === 0) throw new Error("offset starts at 1; negative counts from the end");
  const sample = detected?.sample ?? await readChunk(opened.handle, 0, Math.min(65536, state.budgets.fileBytes, opened.metadata.size), state);
  const forceBinary = args.binary === true || args.binary === "force";
  const encoding = forceBinary ? null : detected ? detected.encoding : textEncoding(sample, { complete: sample.length === opened.metadata.size });
  const sniffedMime = mimeDetect({ buffer: sample });
  const filenameMime = mimeDetect({ path: result.source });
  const mediaMime = sniffedMime !== "application/octet-stream" ? sniffedMime
    : /^(audio|video)\//.test(filenameMime) || (!encoding && filenameMime !== "application/octet-stream" && !filenameMime.startsWith("text/") && !filenameMime.startsWith("image/")) ? filenameMime : null;
  const nativeFile = !args.info && !forceBinary && Boolean(mediaMime) && state.fileSupports(mediaMime) === true;
  result.classification = encoding && !nativeFile ? "text" : "binary";
  result.nativeFile = nativeFile;
  if (mediaMime && !nativeFile && !forceBinary && !args.info) result.status.push(`native file not sent: no declared provider/model support for ${mediaMime}`);
  result.mime = nativeFile ? mediaMime : encoding ? textMime(result.source) : mimeDetect({ buffer: sample });
  if (!encoding && args.lines === true && !nativeFile) throw new Error("Binary files require lines: false");
  const lines = args.lines ?? Boolean(encoding);
  const { query } = result;
  if (!encoding || nativeFile) {
    const start = Math.max(0, Math.min(opened.metadata.size, offset < 0 ? opened.metadata.size + offset : offset - 1));
    query.binary = true;
    query.lines = undefined;
    query.characters = undefined;
    query.base64 = !nativeFile;
    query.bytes = nativeFile ? { from: 0, to: opened.metadata.size } : { from: start, to: Math.min(opened.metadata.size, start + (args.limit ?? opened.metadata.size)) };
    if (nativeFile) result.nativeMime = mediaMime;
  } else if (lines) {
    const limit = args.limit ?? (!args.info && offset > 0 ? state.outputLimit : undefined);
    const to = limit === undefined ? undefined : offset + limit - 1;
    query.lines = { from: offset, ...(to !== undefined && (offset > 0 || to < 0) ? { to } : {}) };
  } else {
    const start = offset > 0 ? offset - 1 : offset;
    const limit = args.limit ?? (!args.info && offset > 0 ? state.outputLimit : undefined);
    const to = limit === undefined ? undefined : start + limit;
    query.characters = { from: start, ...(to !== undefined && (offset > 0 || to < 0) ? { to } : {}) };
  }
  return { sample, encoding };
}

async function byteQuery(result, opened, state, sample) {
  const [from, to] = rangeBounds(result.query.bytes, opened.metadata.size);
  result.descriptions = [`bytes ${from}–${to} (exclusive end) of ${opened.metadata.size}`];
  result.location = { unit: "bytes", start: from + 1, count: to - from, total: opened.metadata.size };
  result.mime = result.nativeMime ?? (sample ? mimeDetect({ buffer: sample }) : mimeDetect({ path: result.source }));
  result.byteCount = to - from;
  if (result.query.info) return;
  const prefix = !sample && result.mime === "application/octet-stream" && from === 0
    ? await readChunk(opened.handle, from, Math.min(16, to - from, state.outputLimit), state) : Buffer.alloc(0);
  if (!sample) result.mime = mimeDetect({ path: result.source, buffer: prefix });
  const count = binaryReadCount(result, opened.metadata.size, state, from, to);
  if (count === null) return;
  const cached = sample ? sample.subarray(from, Math.min(to, from + count)) : prefix;
  const rest = await readChunk(opened.handle, from + cached.length, count - cached.length, state);
  result.payload = cached.length ? Buffer.concat([cached, rest]) : rest;
  if (!sample) result.mime = mimeDetect({ path: result.source, buffer: result.payload });
  result.binary = true;
}

function binaryReadCount(result, size, state, from, to) {
  const image = (result.nativeFile || result.mime.startsWith("image/")) && !result.query.base64 && !state.artifact;
  const count = Math.min(to - from, image ? state.budgets.fileBytes : state.outputLimit);
  if (count < to - from) {
    result.selectionComplete = false;
    result.status.push(image ? "image fileBytes budget exhausted; resize the image" : "binary output budget exhausted; narrow bytes");
  }
  // Vision decoders need a whole file, never a text-budget preview or byte slice.
  if (image && (size === 0 || from !== 0 || to !== size || count !== size)) {
    result.selectionComplete = false;
    result.status.push("image not sent: empty or incomplete file; use a complete image within read.fileBytes, or base64:true to inspect bytes as text");
    return null;
  }
  return count;
}

function validateFolder(query) {
  if (query.lines || query.characters || query.bytes) throw new Error("File ranges do not apply to folders; use limit/offset");
  if (query.binary && !query.search) throw new Error("binary applies only to files or byte searches");
}

async function folderQuery(result, state) {
  const { query } = result;
  const ignores = query.ignore ? await ancestorIgnores(state.scope.boundary, result.source, state) : [];
  for await (const entry of walk(result.source, query, state, result.skips, ignores)) {
    if (query.search) {
      await folderSearchFile(result, entry, state);
      if (state.rowPagination && !query.info) {
        if (result.pageFull || result.outputFull) break;
      } else if (!query.info && (!result.selectionComplete || result.selected > query.offset + query.limit)) { result.complete = false; break; }
    } else {
      const index = result.selected++;
      if (index >= query.offset && result.returned < query.limit) {
        if (!addRecord(result, { path: entry.path, size: entry.metadata.isFile() ? entry.metadata.size : undefined }, state)) break;
      }
      if (!query.info && result.selected > query.offset + query.limit) { result.complete = false; break; }
    }
  }
  if (!result.complete && result.selectionComplete) result.status.push("selection limit reached; total count is not exact");
}

async function folderSearchFile(result, entry, state) {
  if (entry.metadata.size > state.budgets.grepFileSizeLimit) { result.skips.oversized++; return; }
  charge(state, "files", 1);
  let opened;
  try {
    opened = await openReadFile(entry.abs, state);
    if (opened.metadata.size > state.budgets.grepFileSizeLimit) { result.skips.oversized++; return; }
    const loaded = await loadText(opened, result.query, state);
    await searchFile(result, { path: entry.path, text: loaded.text, lineOffset: 1 }, state);
  } catch (error) {
    if (error instanceof ReadBudgetError || state.signal?.aborted) throw error;
    if (error instanceof BinaryFileError && !result.query.binary) result.skips.binary++;
    else if (error.code === "EACCES" || error.code === "EPERM" || error.code === "ENOENT") result.skips.unreadable++;
    else throw error;
  } finally { await opened?.handle.close(); }
}

function excerpt(text, position = 0) {
  const max = 2048;
  if (text.length <= max) return { text, omitted: false };
  let from = Math.max(0, Math.min(position - max / 2, text.length - max));
  // Match positions use UTF-16 offsets; keep that bounded window without splitting a code point.
  if (from > 0 && /[\uD800-\uDBFF]/.test(text[from - 1]) && /[\uDC00-\uDFFF]/.test(text[from])) from--;
  let to = from + max;
  if (/[\uD800-\uDBFF]/.test(text[to - 1]) && /[\uDC00-\uDFFF]/.test(text[to])) to--;
  return { text: `${from ? "..." : ""}${text.slice(from, to)}${to < text.length ? "..." : ""}`, omitted: true };
}

function addRecord(result, record, state) {
  const size = Buffer.byteLength(record.text ?? record.path) + Buffer.byteLength(record.path ?? "") + 64;
  if (state.output + size > state.outputLimit) {
    result.selectionComplete = false;
    result.complete = false;
    if (!result.status.includes("output budget exhausted; narrow the query")) result.status.push("output budget exhausted; narrow the query");
    return false;
  }
  state.output += size;
  result.records.push(record);
  if (!record.context) result.returned++;
  return true;
}

async function searchFile(result, selection, state) {
  const { query } = result;
  const matched = await matchSearch(selection.text, query.search, state);
  if (!matched.indexes.length) return;
  const lines = query.info ? null : sourceLines(selection.text);
  const lineCount = matched.lineCount;
  // A trailing newline does not manufacture an extra source line.
  const indexes = matched.indexes.filter((index) => index < lineCount);
  const base = result.selected;
  result.selected += indexes.length;
  if (indexes.length && query.info) {
    const record = { path: selection.path, count: indexes.length };
    const fileIndex = result.matchingFileCount ?? 0;
    result.matchingFileCount = fileIndex + 1;
    if (fileIndex >= query.offset && result.matchingFiles.length < query.limit && addRecord(result, record, state)) result.matchingFiles.push(record);
  }
  if (query.info) return;
  const chosen = state.rowPagination ? indexes : indexes.filter((_, index) => base + index >= query.offset && base + index < query.offset + query.limit);
  const print = new Map();
  for (const index of chosen) {
    for (let i = Math.max(0, index - query.search.before); i <= Math.min(lineCount - 1, index + query.search.after); i++) {
      if (!print.has(i)) print.set(i, true);
    }
    print.set(index, false);
  }
  const positions = new Map(matched.positions);
  for (const [index, context] of [...print].sort((a, b) => a[0] - b[0])) {
    if (state.rowPagination) {
      const row = result.rowCount ?? 0;
      result.rowCount = row + 1;
      if (row < query.offset) continue;
      if (result.records.length >= query.limit) {
        result.pageFull = true;
        break;
      }
    }
    const shown = query.annotate && !state.artifact ? excerpt(lines[index], positions.get(index)) : { text: lines[index], omitted: false };
    if (shown.omitted) {
      result.selectionComplete = false;
      if (!result.status.includes("long lines excerpted; narrow the query or use annotate:false")) result.status.push("long lines excerpted; narrow the query or use annotate:false");
    }
    if (!addRecord(result, { path: selection.path, line: selection.lineOffset + index, text: shown.text, context, excerpt: shown.omitted }, state)) {
      if (state.rowPagination) result.outputFull = true;
      break;
    }
  }
  if (!state.rowPagination && result.kind === "file" && base + indexes.length > query.offset + query.limit) result.status.push("selection limit reached");
}

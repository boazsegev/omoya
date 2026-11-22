import { toolRevision } from "../lib/tool-runtime.js";
const revision = toolRevision();
const { markdownToDocx } = await import(`./docx/convert.js?revision=${revision}`);
const { createReadState, guardedPath, openReadFile, readChunk, readError } = await import(`./read/fs.js?revision=${revision}`);
const { saveTarget, savePayload } = await import(`./write/save.js?revision=${revision}`);

/** Convert Markdown files to sibling DOCX files using guarded reads and atomic writes. */
export async function md2docx({ path } = {}, context = {}) {
  const paths = typeof path === "string" ? [path] : path;
  if (!Array.isArray(paths) || paths.length === 0 || paths.some((value) => typeof value !== "string" || !/\.md$/i.test(value))) {
    throw new TypeError("md2docx: path must be a .md path string or a non-empty array of .md path strings; received " + JSON.stringify(path));
  }
  const files = [];
  for (const path of paths) {
    const target = await saveTarget(path.replace(/\.md$/i, ".docx"), context);
    const state = createReadState(context);
    let source;
    try {
      const { abs } = await guardedPath(path, state);
      const { handle, metadata } = await openReadFile(abs, state);
      try {
        if (metadata.size > state.budgets.fileBytes) throw new Error("md2docx input exceeds read.fileBytes");
        source = (await readChunk(handle, 0, metadata.size, state)).toString("utf8");
      } finally { await handle.close(); }
    } catch (error) { throw readError(error, state); }
    const payload = await markdownToDocx(source);
    await savePayload(target, { payload, binary: true }, context);
    files.push({ path: target.path, bytes: payload.length });
  }
  return { files };
}

export function toolDescription() {
  return {
    md2docx: {
      fn: md2docx,
      sandbox: true,
      description: "Convert Markdown files to styled Word DOCX files beside the inputs, replacing existing outputs. Supports headings, lists, tables, hyperlinks and RTL text.",
      inputSchema: { type: "object", properties: {
        path: { type: "array", items: { type: "string" }, minItems: 1, description: "Markdown path or array of paths relative to the Agent folder; a single string is accepted." },
      }, required: ["path"], additionalProperties: false },
    },
  };
}

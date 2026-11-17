// Direct file reads declare a MIME header; names alone never enable Markdown.
// Do not infer the type from filenames, arguments, or the file's contents.
const READ_COMMANDS = new Set(["read", "file-read"]);
const HEADER = /^\[([a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+)(?:;[^\]\r\n]*)?\]\r?\n/i;
const MARKDOWN_TYPES = new Set(["text/markdown", "text/plain"]);

/**
 * Split a successful file-read result into display text and declared MIME metadata.
 *
 * @param {string} name - Published command name (`read` or `file-read`).
 * @param {string} output - Output with an optional leading `[type/subtype; range]`
 *   header; legacy `[type/subtype]` headers are supported. Inputs are not mutated
 *   or retained. Unrelated commands and outputs without a valid header are unchanged.
 * @returns {{text: string, mime: string|null, markdown: boolean}} Display text,
 *   the MIME type without range metadata, and whether it supports Markdown preview.
 */
export function readPreview(name, output) {
  if (!READ_COMMANDS.has(name)) return { text: output, mime: null, markdown: false };
  const match = HEADER.exec(output);
  if (!match) return { text: output, mime: null, markdown: false };
  const mime = match[1].toLowerCase();
  return { text: output.slice(match[0].length), mime, markdown: MARKDOWN_TYPES.has(mime) };
}

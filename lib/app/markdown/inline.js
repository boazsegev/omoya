/**
 * lib/markdown/inline.js — the builtin INLINE tokenizer (private to
 * Markdown): markdown inline markup -> a flat span list, zero
 * presentation knowledge. This is the fallback engine's inline half
 * (used when `marked` is unavailable) and the primitive incremental
 * renderers style complete lines with.
 *
 * Deliberately NOT CommonMark: code spans, links, bold, and italic,
 * scanned left-to-right; the earliest match wins (ties break in
 * pattern order: codespan > link > strong > em), a consumed span is
 * atomic (its content is never re-scanned — no nesting), and anything
 * unrecognized is plain text. Good enough for chat-model output.
 *
 * A span: { type: "text" | "codespan" | "strong" | "em" | "link" | "math_inline",
 *           text, href? } — `text` is the span's literal content
 * (markers stripped), `href` only on links. Math spans also carry their
 * original delimiter-wrapped `source` and parsed `tree`.
 */

import { findInlineMath } from "./math.js";

const SPAN_RES = [
  ["strong", /\*\*([^*]+)\*\*/],
  ["em", /(?<![*\w])_([^_]+)_(?![*\w])/],
  ["em", /(?<!\*)\*([^*]+)\*(?!\*)/],
];

/**
 * Find the first non-empty code span closed by a backtick run matching its opener.
 * @param {string} text - source text to scan; required, with no default
 * @returns {{index: number, raw: string, text: string} | null} Match offsets/content, or null if none
 * @throws {TypeError} If text does not support string matching and slicing operations
 */
export function findCodeSpan(text) {
  const runs = [...text.matchAll(/`+/g)];
  for (let opener = 0; opener < runs.length; opener += 1) {
    const start = runs[opener];
    for (let closer = opener + 1; closer < runs.length; closer += 1) {
      const end = runs[closer];
      if (end[0].length !== start[0].length) continue;
      const contentStart = start.index + start[0].length;
      if (end.index === contentStart) break;
      return {
        index: start.index,
        raw: text.slice(start.index, end.index + end[0].length),
        text: text.slice(contentStart, end.index),
      };
    }
  }
  return null;
}

/**
 * Find the first Markdown link with a non-empty label and balanced destination parentheses.
 * Backslash escapes skip the following destination character.
 * @param {string} text - source text to scan; required, with no default
 * @returns {{index: number, raw: string, text: string, href: string} | null} Link match, or null if none
 * @throws {TypeError} If text does not support regular-expression and string operations
 */
function findLink(text) {
  const start = /\[((?:\\.|[^\]\\])+)\]\(/g;
  for (let match; (match = start.exec(text));) {
    const hrefStart = start.lastIndex;
    let depth = 1;
    let i = hrefStart;
    for (; i < text.length; i += 1) {
      if (text[i] === "\\") { i += 1; continue; }
      if (text[i] === "(") depth += 1;
      if (text[i] === ")" && --depth === 0) {
        return { index: match.index, raw: text.slice(match.index, i + 1), text: match[1].replace(/\\([\[\]\\])/g, "$1"), href: text.slice(hrefStart, i) };
      }
    }
    start.lastIndex = match.index + 1;
  }
  return null;
}

/**
 * Tokenize inline markdown into flat, non-nested spans, choosing the earliest recognized markup.
 * Code spans, links, math, strong, and emphasis are recognized; unrecognized content remains text.
 * @param {string|null|undefined} text - one line/fragment; nullish values are treated as empty, otherwise converted with String
 * @returns {Array<{type: string, text: string, href?: string, source?: string, tree?: object}>} Ordered spans; math spans also contain source and parsed tree
 * @throws {Error} May propagate errors raised by inline-math parsing
 */
export function parseInline(text) {
  const spans = [];
  let rest = String(text ?? "");
  while (rest !== "") {
    let first = null;
    const code = findCodeSpan(rest);
    if (code) first = { type: "codespan", ...code };
    const link = findLink(rest);
    if (link && (!first || link.index < first.index)) first = { type: "link", ...link };
    const math = findInlineMath(rest);
    if (math && (!first || math.index < first.index)) first = { type: "math_inline", ...math };
    for (const [type, re] of SPAN_RES) {
      const match = re.exec(rest);
      if (!match) continue;
      if (!first || match.index < first.index) {
        first = { type, index: match.index, raw: match[0], text: match[1], href: match[2] };
      }
    }
    if (!first) {
      spans.push({ type: "text", text: rest });
      break;
    }
    if (first.index > 0) spans.push({ type: "text", text: rest.slice(0, first.index) });
    spans.push(first.type === "link"
      ? { type: "link", text: first.text, href: first.href }
      : first.type === "math_inline" ? { type: "math_inline", text: first.text, tree: first.tree, source: first.raw }
        : { type: first.type, text: first.text });
    rest = rest.slice(first.index + first.raw.length);
  }
  return spans;
}

/**
 * Convert spans to marked-shaped inline tokens ({type, text?, href?, tokens?}),
 * allowing the same walker to serve the builtin engine and marked's lexer.
 * Strong, emphasis, and links receive nested text tokens; other types map directly.
 * @param {Array<{type: string, text: string, href?: string, source?: string, tree?: object}>|null|undefined} spans - input spans; nullish values default to an empty array
 * @returns {Array<object>} New token array in input order
 * @throws {TypeError} If a non-nullish input lacks map(), or mapping fails on an invalid span
 */
export function spansToTokens(spans) {
  return (spans ?? []).map((s) => {
    switch (s.type) {
      case "strong": return { type: "strong", tokens: [{ type: "text", text: s.text }] };
      case "em": return { type: "em", tokens: [{ type: "text", text: s.text }] };
      case "codespan": return { type: "codespan", text: s.text };
      case "link": return { type: "link", href: s.href, tokens: [{ type: "text", text: s.text }] };
      case "math_inline": return { type: "math_inline", text: s.text, source: s.source, tree: s.tree };
      default: return { type: "text", text: s.text };
    }
  });
}

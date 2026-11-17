/** Map a conservative matching view back to original UTF-16 string spans. */
export function matchingView(text, { fuzzy = false } = {}) {
  const chars = [];
  const starts = [];
  const ends = [];
  for (let at = 0; at < text.length;) {
    const start = at;
    let char = text[at++];
    if (char === "\r" && text[at] === "\n") { at++; char = "\n"; }
    if (fuzzy) {
      if (/[\u2018-\u201b]/u.test(char)) char = "'";
      else if (/[\u201c-\u201f]/u.test(char)) char = '"';
      else if (/[\u2010-\u2015\u2212]/u.test(char)) char = "-";
      else if (/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/u.test(char)) char = " ";
      if (char === "\n") {
        while (chars.length && /[ \t]/u.test(chars.at(-1))) { chars.pop(); starts.pop(); ends.pop(); }
      }
    }
    chars.push(char); starts.push(start); ends.push(at);
  }
  if (fuzzy) while (chars.length && /[ \t]/u.test(chars.at(-1))) { chars.pop(); starts.pop(); ends.pop(); }
  return { text: chars.join(""), starts, ends };
}

/** Find exact-first matches, retaining original substrings for byte-faithful undo. */
export function findEditMatches(text, edit) {
  for (const fuzzy of [false, true]) {
    const view = matchingView(text, { fuzzy });
    const needle = matchingView(edit.oldText, { fuzzy }).text;
    if (!needle) throw new Error("oldText has no non-whitespace matching content");
    const hits = [];
    for (let from = 0;;) {
      const index = view.text.indexOf(needle, from);
      if (index < 0) break;
      const at = view.starts[index];
      const end = view.ends[index + needle.length - 1];
      hits.push({ at, oldText: text.slice(at, end), newText: localNewlines(edit.newText, text, at), fuzzy });
      if (!edit.matchAll && hits.length === 2) break;
      from = index + 1;
    }
    if (!hits.length) continue;
    if (hits.length > 1 && !edit.matchAll) {
      const lines = hits.slice(0, 2).map(({ at }) => text.slice(0, at).split("\n").length);
      throw new Error(`Multiple matches at lines ${lines.join(", ")} (at least 2 matches); use more surrounding text or matchAll:true`);
    }
    return hits;
  }
  throw new Error("oldText not found; read current text");
}

/** Convert introduced newlines to the containing line's ending; leave original data alone. */
export function localNewlines(value, text, at) {
  let lf = text.indexOf("\n", at);
  if (lf < 0) lf = text.lastIndexOf("\n", at);
  const ending = lf > 0 && text[lf - 1] === "\r" ? "\r\n" : "\n";
  return value.replace(/\r\n/g, "\n").replace(/\n/g, ending);
}

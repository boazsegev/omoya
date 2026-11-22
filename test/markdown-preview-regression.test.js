import { test, expect } from "bun:test";
import { renderMarkdown } from "../lib/app/web/public/markdown.js";
import { markdownRows } from "../lib/app/tui/markdown-view.js";
import { lexBuiltin } from "../lib/app/markdown/lexer.js";

const signature = "| | |\n|-|:-:|\n| name | **signature** |";
test("short separators render tables in Web and TUI", () => {
  expect(renderMarkdown(signature)).toContain("<table>");
  expect(markdownRows(signature).some((row) => row.table)).toBe(true);
  expect(lexBuiltin(signature).some((token) => token.type === "table")).toBe(true);
});
test("email links and bare addresses render without nesting or touching code", () => {
  const html = renderMarkdown("[Email](mailto:contact@example.com) support@example.org `code@example.com`");
  expect(html).toContain('href="mailto:contact@example.com"');
  expect(html).toContain('href="mailto:support@example.org"');
  expect(html).toContain("<code>code@example.com</code>");
  expect(html.match(/<a\b/g)).toHaveLength(2);
  expect(renderMarkdown("[unsafe](javascript:alert)")).not.toContain("<a");
});

test("escaped brackets in mid-word Hebrew links render as literal label text", () => {
  const prefix = "אבגד הוז";
  const label = 'אבגד הוז [חטיכ למנס], עפצ"קר';
  const href = "https://example.com/lorem/ipsum.html";
  const source = prefix + `[${label.replace("[", "\\[").replace("]", "\\]")}](${href})`;
  expect(lexBuiltin(source)[0].tokens).toEqual([
    { type: "text", text: prefix },
    { type: "link", href, tokens: [{ type: "text", text: label }] },
  ]);
  const html = renderMarkdown(source);
  expect(html).toContain(`${prefix}<a href="${href}"`);
  expect(html).toContain('>אבגד הוז [חטיכ למנס], עפצ&quot;קר</a>');
  expect(html.match(/<a\b/g)).toHaveLength(1);
});

test("escaped label brackets work independently of language or preceding whitespace", () => {
  for (const prefix of ["", "word", "word ", "צ"]) {
    for (const [source, label] of [[String.raw`lorem \[text\]`, "lorem [text]"], [String.raw`lorem \] text`, "lorem ] text"], [String.raw`lorem \\`, "lorem \\"], ["lorem", "lorem"]]) {
      const markdown = `${prefix}[${source}](https://example.com)`;
      const tokens = lexBuiltin(markdown)[0].tokens;
      expect(tokens.at(-1)).toEqual({ type: "link", href: "https://example.com", tokens: [{ type: "text", text: label }] });
      expect(renderMarkdown(markdown)).toContain(`>${label}</a>`);
    }
  }
});

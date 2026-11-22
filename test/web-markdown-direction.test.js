import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { renderMarkdown } from "../lib/app/web/public/markdown.js";

test("paragraphs independently delegate direction to the browser", () => {
  expect(renderMarkdown("וצלז תלצז\n\nHello world\n\nثحخدذ دذعدذعث")).toBe(
    '<p dir="auto">וצלז תלצז</p>\n<p dir="auto">Hello world</p>\n<p dir="auto">ثحخدذ دذعدذعث</p>'
  );
});

test("neutral prefixes and inline markup retain native direction detection", () => {
  expect(renderMarkdown('123 — **וצלז**\nתלי סגשס')).toBe(
    '<p dir="auto">123 — <strong>וצלז</strong><br>תלי סגשס</p>'
  );
  expect(renderMarkdown('[ثحخدذ](https://example.com)')).toContain('<p dir="auto"><a href="https://example.com"');
});

test("direction markup does not change escaping or fenced code", () => {
  expect(renderMarkdown('<script>וצלז</script>')).toBe('<p dir="auto">&lt;script&gt;וצלז&lt;/script&gt;</p>');
  const code = renderMarkdown('```text\nוצלז\n```');
  expect(code).toContain('<code>וצלז</code>');
  expect(code).not.toContain('dir="auto"');
  expect(code).toContain('<pre class="md-code" dir="ltr" data-lang="text">');
  expect(renderMarkdown('```js\nconst x = 1;')).toContain('<pre class="md-code" dir="ltr" data-lang="js">');
});

test("paragraph alignment follows its own direction without inline styles", async () => {
  const css = await readFile(new URL('../lib/app/web/public/style.css', import.meta.url), 'utf8');
  expect(css).toMatch(/\.md p\s*\{[^}]*text-align:\s*start;/);
  expect(renderMarkdown('וצלז')).not.toContain('style=');
});

test("prose blocks and lists detect direction while items inherit", () => {
  const html = renderMarkdown('# וצלז\n\n> ثحخدذ\n\n- וצלז\n- Hello\n  - ثحخدذ\n\n1. וצלז\n2. Hello\n\n- [x] וצלז\n\n| וז | Name |\n| --- | ---: |\n| וצלז | Hello |');
  for (const fragment of ['<h1 dir="auto">וצלז', '<blockquote dir="auto">ثحخدذ', '<ul dir="auto">', '<ol dir="auto">', '<li>וצלז', '<li>Hello', '<li>ثحخدذ', '<li class="task done">וצלז', '<th dir="auto">וז', '<th dir="auto" class="align-right">Name', '<td dir="auto">וצלז']) {
    expect(html).toContain(fragment);
  }
});

test("UI and preview shells establish LTR without overriding independent Markdown blocks", async () => {
  for (const name of ["index.html", "markdown-preview.html", "mermaid-frame.html"]) {
    const shell = await readFile(new URL(`../lib/app/web/public/${name}`, import.meta.url), "utf8");
    expect(shell).toContain('<html lang="en" dir="ltr">');
    if (name === "markdown-preview.html") expect(shell).toContain('<article class="md" dir="auto">');
    else expect(shell).not.toContain('dir="auto"');
  }
  const html = renderMarkdown("- **וצלז**\n  - Hello\n\n| וז | Name |\n| --- | --- |\n| וצלז | Hello |");
  for (const tag of ["li", "table", "thead", "tbody", "tr", "strong"]) {
    expect(html).not.toContain(`<${tag} dir=`);
  }
  expect(html).toContain('<strong>וצלז</strong>');
  expect(html).toContain('<li>Hello');
  expect(html).toContain('<ul dir="auto">');
});

test("dynamic Markdown containers set auto and plain file code stays LTR", async () => {
  for (const [path, statement] of [
    ["app/markdown-copy.js", 'node.dir = "auto";'],
    ["app/views/panels/panels.js", 'description.dir = "auto";'],
    ["markdown-preview.js", 'pre.dir = "ltr";'],
  ]) {
    const source = await readFile(new URL(`../lib/app/web/public/${path}`, import.meta.url), "utf8");
    expect(source).toContain(statement);
  }
});

test("RTL spacing uses logical sides and table alignment remains explicit", async () => {
  const css = await readFile(new URL('../lib/app/web/public/style.css', import.meta.url), 'utf8');
  expect(css).toMatch(/\.md ul, \.md ol\s*\{[^}]*padding-inline:\s*1\.4rem;/);
  expect(css).toMatch(/\.md li\.task\s*\{[^}]*margin-inline-start:/);
  expect(css).toMatch(/\.md blockquote\s*\{[^}]*border-inline-start:/);
  expect(css).toContain('.align-left { text-align: left; }');
  expect(css).toContain('.align-right { text-align: right; }');
  expect(css).toContain('h6, li, blockquote, th, td) { text-align: start; }');
});

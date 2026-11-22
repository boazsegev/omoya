import { expect, test } from "bun:test";
import { renderMarkdown } from "../lib/app/web/public/markdown.js";

test("ordered lists honor their first explicit number", () => {
  expect(renderMarkdown("2. text")).toBe('<ol dir="auto" start="2">\n<li>text</li>\n</ol>');
  expect(renderMarkdown("1. one\n2. two")).toBe("<ol dir=\"auto\">\n<li>one</li>\n<li>two</li>\n</ol>");
  expect(renderMarkdown("0) zero\n1) one")).toBe('<ol dir="auto" start="0">\n<li>zero</li>\n<li>one</li>\n</ol>');
});

test("tight and spaced lists each stay a single list", () => {
  expect(renderMarkdown("Tight list:\n1. item one\n2. item two \n\nSpaced list:\n\n1. item one\n\n2. item two ")).toBe(
    '<p dir="auto">Tight list:</p>\n<ol dir="auto">\n<li>item one</li>\n<li>item two </li>\n</ol>\n<p dir="auto">Spaced list:</p>\n<ol dir="auto">\n<li>item one</li>\n<li>item two </li>\n</ol>'
  );
});

test("spacing after the first two items does not change a list's style", () => {
  expect(renderMarkdown("- one\n- two\n\n- three")).toBe("<ul dir=\"auto\">\n<li>one</li>\n<li>two</li>\n</ul>\n<ul dir=\"auto\">\n<li>three</li>\n</ul>");
  expect(renderMarkdown("- one\n\n- two\n\n- three\n\nend")).toBe("<ul dir=\"auto\">\n<li>one</li>\n<li>two</li>\n<li>three</li>\n</ul>\n<p dir=\"auto\">end</p>");
  expect(renderMarkdown("- one\n\nprose\n\n- two")).toBe("<ul dir=\"auto\">\n<li>one</li>\n</ul>\n<p dir=\"auto\">prose</p>\n<ul dir=\"auto\">\n<li>two</li>\n</ul>");
  expect(renderMarkdown("2. one\n\n3. two\n\n- another")).toBe('<ol dir="auto" start="2">\n<li>one</li>\n<li>two</li>\n</ol>\n<ul dir="auto">\n<li>another</li>\n</ul>');
});

test("indented unordered items belong to their parent item", () => {
  expect(renderMarkdown("List:\n- item\n- item\n  - sub-item\n  - sub-item\n- item")).toBe(
    "<p dir=\"auto\">List:</p>\n<ul dir=\"auto\">\n<li>item</li>\n<li>item\n<ul dir=\"auto\">\n<li>sub-item</li>\n<li>sub-item</li>\n</ul></li>\n<li>item</li>\n</ul>"
  );
});

test("deep and mixed nested lists close before returning to their parent", () => {
  expect(renderMarkdown("- parent\n  - child\n    - deep\n  3. numbered\n- sibling\n\nend")).toBe(
    '<ul dir="auto">\n<li>parent\n<ul dir="auto">\n<li>child\n<ul dir="auto">\n<li>deep</li>\n</ul></li>\n</ul>\n<ol dir="auto" start="3">\n<li>numbered</li>\n</ol></li>\n<li>sibling</li>\n</ul>\n<p dir="auto">end</p>'
  );
});

test("nested task items retain their checkbox classes and inline formatting", () => {
  expect(renderMarkdown("- parent\n  - [x] **done**")).toBe(
    '<ul dir="auto">\n<li>parent\n<ul dir="auto">\n<li class="task done"><strong>done</strong></li>\n</ul></li>\n</ul>'
  );
});

test("indented paragraphs stay inside their numbered item", () => {
  expect(renderMarkdown("1. First paragraph.\n\n    Second **paragraph**.\n    Continued.\n\n2. Next item.\n\nOutside.")).toBe('<ol dir="auto">\n<li><p>First paragraph.</p><p dir="auto">Second <strong>paragraph</strong>.<br>Continued.</p></li>\n<li>Next item.</li>\n</ol>\n<p dir="auto">Outside.</p>');
});
test("unordered and nested items retain multiple continuation paragraphs", () => {
  const html = renderMarkdown("- Parent\n  1. Child\n\n     Child paragraph.\n\n     Another paragraph.\n  2. Sibling\n- End");
  expect(html).toContain('<li><p>Child</p><p dir="auto">Child paragraph.</p><p dir="auto">Another paragraph.</p></li>');
  expect((html.match(/<ol dir="auto">/g) ?? []).length).toBe(1);
  expect(renderMarkdown("- First\n  continued\n\n  Second paragraph.")).toContain('<p>First<br>continued</p><p dir="auto">Second paragraph.</p></li>');
});

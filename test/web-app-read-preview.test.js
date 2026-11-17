import { describe, expect, test } from "bun:test";
import { readPreview } from "../lib/app/web/public/read-preview.js";
import { renderMarkdown } from "../lib/app/web/public/markdown.js";

const preview = (name, output) => readPreview(name, output);

describe("Web read tool collapsed preview", () => {
  test("renders declared Markdown and plain text safely for legacy and file reads", () => {
    for (const name of ["read", "file-read"]) {
      for (const mime of ["text/markdown", "text/plain"]) {
        for (const range of ["", "; lines 1-2 of 2", "; characters 1-20 (total unavailable within read budgets)"]) {
          const result = preview(name, `[${mime}${range}]\n# Heading\n**bold** <script>alert(1)</script>`);
          expect(result).toMatchObject({ mime, markdown: true });
          expect(result.text).toBe("# Heading\n**bold** <script>alert(1)</script>");
          expect(renderMarkdown(result.text)).toContain("<strong>bold</strong> &lt;script&gt;alert(1)&lt;/script&gt;");
        }
      }
    }
  });

  test("keeps MIME separate from range metadata, including binary and empty selections", () => {
    expect(preview("file-read", "[text/javascript; lines 3-4 of 10]\nconst x = 1;")).toEqual({
      text: "const x = 1;", mime: "text/javascript", markdown: false,
    });
    expect(preview("file-read", "[application/octet-stream; bytes 1-2 of 2]\n1: 00 ff ..")).toEqual({
      text: "1: 00 ff ..", mime: "application/octet-stream", markdown: false,
    });
    expect(preview("file-read", "[text/plain; empty selection]\r\n")).toEqual({ text: "", mime: "text/plain", markdown: true });
  });

  test("arbitrary declared text MIME is parsed without enabling Markdown by content", () => {
    const text = "**not Markdown**\n\u0000\u0001\t\r🙂";
    for (const mime of ["text/csv", "text/x-unlisted", "application/json", "application/xml", "application/vnd.example+json"]) {
      expect(preview("file-read", `[${mime}; lines 1-2 of 2]\n${text}`)).toEqual({ text, mime, markdown: false });
    }
    expect(preview("file-read", `[text/plain; characters 1-30 of 30]\n${text}`)).toEqual({ text, mime: "text/plain", markdown: true });
  });

  test("leaves other types, searches, base64 and unrelated tools as plain text", () => {
    for (const output of ["[text/javascript]\n**bold**", "[application/octet-stream]\n**bold**", "grep file /x/:\n**bold**", "[base64]\naGVsbG8="]) {
      expect(preview("read", output).markdown).toBe(false);
    }
    for (const name of ["bash", "file-list", "file-search", "other-read"]) {
      expect(preview(name, "[text/markdown; lines 1-1 of 1]\n**bold**")).toMatchObject({ markdown: false, mime: null });
    }
    for (const name of ["read", "file-read"]) {
      for (const output of ["[text/markdown] no newline", "# looks like Markdown", "notes.md: # heading", "[not a/type]\n**bold**", "[text/plain\n; lines 1-1]\ntext"]) {
        expect(preview(name, output)).toEqual({ text: output, markdown: false, mime: null });
      }
    }
  });
});

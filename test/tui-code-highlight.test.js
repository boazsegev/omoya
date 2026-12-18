// test/tui-code-highlight.test.js — the table-driven code highlighter:
// language entries plus a fallback, mapped onto EXISTING theme roles only.
import { expect, test } from "bun:test";
import { HIGHLIGHT_ROLE, createHighlighter, highlightLine } from "../lib/app/tui/code-highlight.js";
import { markdownRows } from "../lib/app/tui/markdown-view.js";
import { DEFAULT_THEME } from "../lib/app/tui/theme-data.js";

const describeRanges = (line, ranges) => ranges.map((range) => `${range.kind}:${line.slice(range.start, range.end)}`);
const kinds = (line, lang) => describeRanges(line, highlightLine(line, lang));
/** Tokens of consecutive lines, one array per line. */
const block = (text, lang) => {
  const highlight = createHighlighter(lang);
  return text.split("\n").map((line) => describeRanges(line, highlight(line)));
};
const types = (line, lang) => kinds(line, lang).filter((kind) => kind.startsWith("type:")).map((kind) => kind.slice(5));

test("keywords, numbers, strings, and line comments per the fence language", () => {
  expect(kinds("const answer = 42; // the answer", "js")).toEqual(["keyword:const", "number:42", "comment:// the answer"]);
  expect(kinds('url = "http://x#y"  # note', "python")).toEqual(['string:"http://x#y"', "comment:# note"]);
  expect(kinds('if (a /* b */) return "x";', "c")).toEqual(["keyword:if", "comment:/* b */", "keyword:return", 'string:"x"']);
  expect(kinds("SELECT id FROM t -- c", "sql")).toEqual(["keyword:SELECT", "keyword:FROM", "comment:-- c"]);
});

test("C standard and custom types are recognized by name, declaration, cast and literal", () => {
  expect(types("size_t n; int64_t i; unsigned long x;", "c")).toEqual(["size_t", "int64_t", "unsigned", "long"]);
  expect(types("static foo_s make(const bar_s *b, baz_s* z, uint8_t **out) {", "c")).toEqual(["foo_s", "bar_s", "baz_s", "uint8_t"]);
  expect(types("p = (foo_s *)q; r = (bar_s){.a = 1};", "c")).toEqual(["foo_s", "bar_s"]);
  expect(types("typedef struct node_s {", "c")).toEqual(["node_s"]);
  expect(types("} node_s;", "c")).toEqual(["node_s"]);
});

test("C expressions, conditions and macros are not mistaken for declarations", () => {
  expect(types("x = a * b; if (ready) { y = c; }", "c")).toEqual([]);
  expect(types("#define LIMIT other", "c")).toEqual([]);
  expect(kinds("#include <stdio.h>", "c")).toEqual(["keyword:#include", "string:<stdio.h>"]);
});

test("other languages recognize their own types, calls and literals", () => {
  expect(kinds("def go(x: int) -> Foo: # c", "py")).toEqual(["keyword:def", "title:go", "type:int", "type:Foo", "comment:# c"]);
  expect(types("let x: Vec<u8> = f::<MyType>();", "rust")).toEqual(["Vec", "u8", "MyType"]);
  expect(types("const x: string = y as Foo;", "ts")).toEqual(["string", "Foo"]);
  expect(kinds('{"key": "v", "ok": true}', "json")).toEqual(['attr:"key"', 'string:"v"', 'attr:"ok"', "literal:true"]);
  expect(kinds("name: don't # c", "yaml")).toEqual(["attr:name", "comment:# c"]);
  expect(kinds("ls src/local/for --if", "bash")).toEqual([]);
});

test("members, object keys and contextual words are not keywords", () => {
  expect(kinds("map.delete(k)", "js")).toEqual(["title:delete"]);
  expect(kinds("x = { class: y }; of = from;", "js")).toEqual([]);
  expect(kinds("function(a) {} function go(b) {}", "js")).toEqual(["keyword:function", "keyword:function", "title:go"]);
  expect(kinds("import a from 'b'", "js")).toEqual(["keyword:import", "keyword:from", "string:'b'"]);
});

test("comments and strings continue across the lines of one highlighter only", () => {
  expect(block("/* a\nif b\n*/ if", "c")).toEqual([["comment:/* a"], ["comment:if b"], ["comment:*/", "keyword:if"]]);
  expect(block('x = """a\n\n if \\""" b""" if', "python")).toEqual([['string:"""a'], [], ['string: if \\""" b"""', "keyword:if"]]);
  expect(block("`a\nb` if", "js")).toEqual([["string:`a"], ["string:b`", "keyword:if"]]);
  expect(kinds("if b", "c")).toEqual(["keyword:if"]);
});

test("quotes inside regular expressions and lone apostrophes do not open strings", () => {
  expect(kinds("a = /['\"`]/g; if", "js")).toEqual(["string:/['\"`]/g", "keyword:if"]);
  expect(kinds("a / b / c", "js")).toEqual([]);
  expect(kinds("fn f<'a>(x: &'a str)", "rust")).toEqual(["keyword:fn", "title:f", "type:str"]);
});

test("unknown languages use the generic fallback", () => {
  expect(kinds("fn go(x: Bar) { return 'a'; } // c", "brandnew")).toEqual(["keyword:fn", "title:go", "type:Bar", "keyword:return", "string:'a'", "comment:// c"]);
  expect(kinds("# note", "brandnew")).toEqual(["comment:# note"]);
  expect(kinds("src/* if", "brandnew")).toEqual(["keyword:if"]);
  expect(kinds("if x", "constructor")).toEqual(["keyword:if"]);
});

test("labels accept aliases, attributes and file names", () => {
  for (const lang of ["c++", "CPP", "cpp {1,3}", "cpp{1,3}", "{.cpp}", "src/main.cpp", "cpp title=x"]) expect(kinds("namespace", lang), lang).toEqual(["keyword:namespace"]);
});

test("every language entry compiles and returns ordered ranges with known roles", () => {
  const source = "/* a */ <a b=\"c\"> 'd' if x.y(1) # e -- f // g ; h";
  for (const lang of "c cpp js ts json py rb sh go rs zig java kt cs swift php sql lua css html yaml toml make docker ignore perl hs lisp".split(" ")) {
    let cursor = 0;
    for (const { start, end, kind } of highlightLine(source, lang)) {
      expect(start, lang).toBeGreaterThanOrEqual(cursor);
      expect(end, lang).toBeGreaterThan(start);
      expect(HIGHLIGHT_ROLE[kind], lang).toBeDefined();
      cursor = end;
    }
    expect(cursor, lang).toBeLessThanOrEqual(source.length);
  }
});

test("output, prose, diff, and unlabeled fences stay plain", () => {
  for (const lang of ["", "text", "log", "diff", "console"]) expect(highlightLine("if x // y", lang)).toEqual([]);
});

test("every highlight role is one the default theme already defines — no new theme keys", () => {
  for (const role of Object.values(HIGHLIGHT_ROLE)) expect(DEFAULT_THEME[role], role).toBeDefined();
});

test("highlighted code rows keep exact source offsets", () => {
  const raw = "```js\nconst s = \"a\"; // c\n```";
  const code = markdownRows(raw)[1];
  expect(code.content.map((span) => span.role ?? "")).toEqual(["muted", "accent", "", "md.em", "", "muted"]);
  for (const span of code.content.filter((part) => part.source)) expect(raw.slice(span.source.start, span.source.end)).toBe(span.text);
});

test("a fence carries comments across rows, and the next fence starts clean", () => {
  const rows = markdownRows("```c\n/* a\nb */\n```\n```c\n/* open\n```\n```c\nint x;\n```");
  const roles = (index) => rows[index].content.slice(1).map((span) => span.role ?? "");
  expect(roles(2)).toEqual(["muted"]);
  expect(roles(8)).toEqual(["queue", ""]);
});

test("a windowed fence does not carry an unclosed comment over omitted lines", () => {
  const rows = markdownRows("```c\n/* a\nb\nc */\nint x;\n```", { head: 2, tail: 2 });
  expect(rows.at(-2).content.map((span) => span.role ?? "")).toEqual(["muted", "queue", ""]);
});

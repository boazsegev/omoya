/**
 * lib/app/tui/code-highlight.js — small table-driven code highlighter, shared by
 * TUI fences and (served as /code-tokenizer.js) the Web file preview.
 *
 * Each language is one declarative entry in LANGUAGES: word lists plus the few
 * patterns that differ from the defaults. An entry compiles, on first use, into a
 * single regular expression that scans a line once. Unknown languages use FALLBACK,
 * a language-light entry. Comments and strings that span lines are carried by the
 * highlighter createHighlighter() returns; nothing is parsed or validated.
 *
 * It introduces no theme keys: each token kind maps onto a role every theme
 * already styles, so all themes pick it up as they are.
 */

/** Token kind -> existing theme role (layered over the code line's own role).
 * `type` borrows "queue", the amber that themes keep apart from accent and emphasis. */
export const HIGHLIGHT_ROLE = Object.freeze({
  keyword: "accent", attr: "accent", type: "queue", comment: "muted", string: "md.em",
  number: "md.strong", literal: "md.strong", title: "md.strong", variable: "md.strong",
});

/** Fences that are output, prose, or already colored (diff) stay plain. */
const PLAIN = new Set(["", "text", "txt", "plain", "plaintext", "log", "output", "console", "diff", "patch", "markdown", "md"]);

// Pattern pieces. Entries must not contain capturing groups: compile() adds one per kind.
// Scans that may fail to find their end are bounded, so long lines stay linear.
const DOUBLE = /"[^"\\]*(?:\\.[^"\\]*)*"?/.source;
// A lone apostrophe is prose, a Rust lifetime or a digit separator, so ' must close.
const SINGLE = /'[^'\\]*(?:\\.[^'\\]*)*'/.source;
const BACKTICK = /`[^`\\]*(?:\\.[^`\\]*)*`/.source;
const QUOTED = `${DOUBLE}|${SINGLE}`;
const NUMBER = /\b(?:0[xX][\da-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)\w*/.source;
const WORD = /[A-Za-z_$\u00c0-\uffff][\w$\u00c0-\uffff]*/.source;
const SLASHES = /\/\/.*/.source;
const HASH = /(?<![\w$&{])#.*/.source;
const DASHES = "--.*";
const ANNOTATION = /@[A-Za-z_][\w.]*/.source;
const SHELL_VARIABLE = /\$(?:\w+|\{[^}]{0,256}\}|[@#?*!$-])/.source;
/** Names with an inner lowercase letter after a capital: Foo, HTTPServer; not MAX_SIZE. */
const PASCAL = /^_*[A-Z]\w*[a-z]/;
const PASCAL_OR_T = /^_*[A-Z]\w*[a-z]|_t$/;

// Constructs that may span lines: [open, close, kind, whether backslash escapes the close].
const BLOCK_COMMENT = ["/*", "*/", "comment", false];
const TEMPLATE = ["`", "`", "string", true];
const TRIPLE = [['"""', '"""', "string", true], ["'''", "'''", "string", true]];

const C_STRING = `${QUOTED}|${/<[\w.\/+-]+>(?<=#\s*(?:include|import)\s*<[^<]*)/.source}`;
const C_WORDS = {
  keywords: `if else for while do break continue return goto switch case default struct enum union typedef const
    static extern inline volatile restrict register sizeof typeof alignas alignof constexpr asm
    _Atomic _Alignas _Alignof _Generic _Noreturn _Static_assert _Thread_local static_assert thread_local`,
  types: `void int char short long float double signed unsigned bool auto _Bool _Complex __int128 FILE DIR va_list
    uint ulong ushort uchar u8 u16 u32 u64 i8 i16 i32 i64 s8 s16 s32 s64 f32 f64`,
  literals: "NULL true false nullptr",
};
const JS_WORDS = {
  keywords: `if else for while do break continue return switch case default function class extends const let var new delete
    typeof instanceof in void this super import export try catch finally throw yield await static debugger with`,
  // Ordinary names unless another word, brace or string follows.
  soft: "async of from as get set",
  literals: "null undefined true false NaN Infinity",
};
const FALLBACK_WORDS = {
  keywords: `if else elif elsif elseif unless for foreach while do loop until break continue return yield goto
    function fn fun func def sub proc lambda class struct enum union interface trait impl typedef module namespace
    const let var val mut static pub public private protected internal extern inline abstract final override virtual
    import export package use using require include define extends implements new delete this self super
    try catch finally throw throws raise except rescue ensure defer go async await switch case when match
    where with and or not then end begin done local echo select`,
  soft: "type in is as of from",
  types: `void int char short long float double signed unsigned bool boolean string byte rune auto any
    int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float32 float64 usize isize u8 u16 u32 u64 i8 i16 i32 i64 f32 f64`,
  literals: "null nil None NULL undefined true false True False",
};

/**
 * Language entries. `names` are fence labels and file extensions. Pattern fields
 * (comment, attr, keyword, type, string, variable, number, word) are regular
 * expression sources; `null` drops a default. `keywords`, `soft`, `types` and
 * `literals` are word lists; `typeName` recognizes types by their spelling;
 * `declares` also recognizes them by position (`name other`, `name *other`).
 */
const LANGUAGES = [
  { names: "c h", ...C_WORDS, typeName: PASCAL_OR_T, declares: true,
    keyword: /^\s*#\s*\w+/.source, string: C_STRING },
  { names: "cpp c++ cc cxx hpp hh hxx h++ ino cu cuda objc objective-c objectivec m mm glsl hlsl metal", typeName: PASCAL_OR_T, declares: true,
    keyword: /^\s*#\s*\w+|@[a-z]+/.source, string: C_STRING,
    keywords: `${C_WORDS.keywords} class namespace template typename using public private protected virtual override final friend
      operator noexcept explicit mutable new delete this try catch throw concept requires decltype consteval constinit
      static_cast dynamic_cast const_cast reinterpret_cast co_await co_return co_yield and or not in out inout uniform varying`,
    types: `${C_WORDS.types} string string_view vector unique_ptr shared_ptr weak_ptr unordered_map unordered_set
      optional id instancetype vec2 vec3 vec4 mat3 mat4`, literals: `${C_WORDS.literals} nil YES NO` },
  { names: "js javascript mjs cjs jsx node", ...JS_WORDS, open: [BLOCK_COMMENT, TEMPLATE], keys: true, keyword: ANNOTATION,
    // A slash is a regular expression only where a value may start.
    string: `${QUOTED}|${/\/(?<=(?:^|[=(,:;!&|?{[]|=>|\breturn)\s*\/)(?![*\/])(?:[^\\\/[]|\\.|\[(?:[^\]\\]|\\.)*\])+\/[a-z]*/.source}` },
  { names: "ts typescript tsx mts cts", base: "js",
    keywords: `${JS_WORDS.keywords} interface enum implements public private protected`,
    soft: `${JS_WORDS.soft} type namespace declare abstract readonly keyof infer is satisfies override module`,
    types: "string number boolean any unknown never object symbol bigint" },
  { names: "json jsonc json5 jsonl ndjson webmanifest", literals: "null true false", attr: /"[^"\\]*(?:\\.[^"\\]*)*"(?=\s*:)/.source, typeName: null },
  { names: "py python pyw py3 python3 pyi", comment: HASH, open: TRIPLE, keyword: ANNOTATION,
    string: `\\b[rbfuRBFU]{1,2}(?:${QUOTED})|${QUOTED}`,
    keywords: `if elif else for while break continue return yield def class lambda import from as with try except finally raise
      pass del global nonlocal assert async await in is and or not self cls`, soft: "match case type",
    types: "int float str bool bytes bytearray list dict set tuple frozenset object complex", literals: "None True False" },
  { names: "rb ruby rake gemspec erb crystal cr", comment: HASH, open: [["=begin", "=end", "comment", false]], keys: true,
    string: `${QUOTED}|${BACKTICK}`, variable: /@{1,2}\w+|\$\w+|(?<![:\w]):[A-Za-z_]\w*[?!]?/.source, word: /[A-Za-z_]\w*[?!]?/.source,
    keywords: `if elsif else unless case when in then for while until loop do break next redo retry return yield def class module end begin
      rescue ensure raise alias undef super self and or not require require_relative include extend prepend
      attr_reader attr_writer attr_accessor private protected public lambda proc defined?`, literals: "nil true false" },
  { names: "sh bash shell zsh ksh dash fish", comment: /(?<![^\s;(])#.*/.source, open: null, typeName: null,
    string: `${QUOTED}|${BACKTICK}`, variable: `${SHELL_VARIABLE}|[A-Za-z_]\\w*(?=\\+?=)`,
    // Paths, options and hyphenated commands are one word, so /usr/local is not `local`.
    number: /(?<![\w.\/-])\d+(?:\.\d+)?(?![\w.\/:-])/.source, word: /[\w.\/~:@%+-]+/.source,
    keywords: `if then elif else fi for in do done while until case esac select function return break continue exit
      local export declare typeset readonly unset source alias eval exec set shift trap cd echo printf read test sudo`,
    literals: "true false" },
  { names: "go golang", open: [BLOCK_COMMENT, ["`", "`", "string", false]],
    keywords: `if else for range break continue return switch case default fallthrough goto func type struct interface map chan
      const var package import go defer select`,
    types: `int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 complex64 complex128
      string bool byte rune error any`, literals: "nil true false iota" },
  { names: "rs rust", string: `${DOUBLE}|'(?:[^'\\\\]|\\\\[^']+)'`, keyword: /#!?\[[\w:]+/.source,
    keywords: `if else match for in while loop break continue return fn let mut const static struct enum union trait impl type
      pub use mod crate super self as where move ref dyn unsafe extern async await macro_rules`,
    types: `i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str`, literals: "true false" },
  { names: "zig zon", open: null, string: `${/\\\\.*/.source}|${QUOTED}`, keyword: ANNOTATION, typeName: /^_*[A-Z]\w*[a-z]|^[iu]\d+$|^c_\w+$/,
    keywords: `if else for while break continue return switch fn const var pub struct enum union error opaque comptime inline
      noinline export extern packed align threadlocal volatile defer errdefer try catch orelse and or test usingnamespace
      unreachable async await suspend resume asm`,
    types: "void bool usize isize f16 f32 f64 f80 f128 anytype anyerror anyopaque type noreturn comptime_int comptime_float",
    literals: "null undefined true false" },
  { names: "java", keyword: ANNOTATION, open: [BLOCK_COMMENT, TRIPLE[0]],
    keywords: `if else for while do break continue return switch case default class interface enum extends implements package import
      new this super public private protected static final abstract synchronized volatile transient native strictfp
      try catch finally throw throws instanceof assert`, soft: "record sealed permits yield",
    types: "void int long short byte char float double boolean var", literals: "null true false" },
  { names: "kt kotlin kts scala groovy gradle dart", base: "java",
    keywords: `if else when for in while do break continue return fun def val var let class interface object trait enum extends implements
      with package import new this super is as match case default switch try catch finally throw public private protected internal
      open abstract final override sealed data inline suspend companion static const late required async await yield`,
    soft: "by get set type record", types: "void int long short byte char float double boolean bool num dynamic" },
  { names: "cs csharp c#", keyword: `^\\s*#\\s*\\w+`,
    keywords: `if else for foreach in while do break continue return switch case default class struct interface enum namespace using
      new this base public private protected internal static readonly const abstract sealed virtual override partial async await
      try catch finally throw lock is as ref out params typeof sizeof nameof operator event delegate unsafe yield`,
    soft: "record get set init when where from select",
    types: "void int uint long ulong short ushort byte sbyte char float double decimal bool string object var dynamic nint nuint", literals: "null true false" },
  { names: "swift", keyword: `${ANNOTATION}|#\\w+`, open: [BLOCK_COMMENT, TRIPLE[0]],
    keywords: `if else guard for in while repeat break continue return switch case default func class struct enum protocol extension
      actor let var import init deinit self super public private internal fileprivate open static final override mutating
      lazy weak unowned inout throws rethrows throw try catch do defer async await is as where some any typealias`,
    literals: "nil true false" },
  { names: "php php7 php8", comment: `${SLASHES}|#(?!\\[).*`, keyword: /<\?(?:php|=)?|\?>/.source, variable: "\\$\\w+",
    keywords: `if elseif else for foreach as while do break continue return switch case default match function fn class interface trait
      enum extends implements namespace use new clone public private protected static final abstract readonly const global
      try catch finally throw echo print require require_once include include_once instanceof yield and or xor isset unset empty`,
    types: "void int float string bool array object mixed iterable callable never self parent", literals: "null true false NULL TRUE FALSE" },
  { names: "sql psql pgsql mysql sqlite plsql", comment: DASHES, string: `'[^']*'?|"[^"]*"?|${BACKTICK}`, typeName: null, caseless: true,
    keywords: `select from where and or not in is as on join inner left right full outer cross union all distinct group by order having
      limit offset insert into values update set delete create alter drop table view index unique primary key foreign references
      constraint default check cascade if exists between like ilike case when then else end with recursive returning asc desc
      begin commit rollback transaction grant revoke explain analyze over partition using trigger function returns language replace add column`,
    types: `int integer bigint smallint serial bigserial numeric decimal real float double boolean bool char varchar text blob bytea
      date time timestamp timestamptz interval uuid json jsonb`, literals: "null true false" },
  { names: "lua luau", comment: DASHES, open: [["--[[", "]]", "comment", false], ["[[", "]]", "string", false]],
    keywords: "if then elseif else end for in while do repeat until break return function local goto and or not self", literals: "nil true false" },
  { names: "css scss sass less", comment: "(?<!:)//.*", keyword: /@[\w-]+|!important/.source, attr: /[\w-](?<=(?:^|[{;])\s*.)[\w-]*(?=\s*:(?!:))/.source,
    type: /[.#][A-Za-z_][\w-]*(?=[^;]{0,256}(?:[{,]|$))/.source, variable: /\$[\w-]+/.source,
    number: /#[\da-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:%|[a-z]+)?/.source, word: /-*[A-Za-z_][\w-]*/.source, typeName: null },
  { names: "html htm xml svg xhtml vue svelte astro plist rss xsl xsd", comment: null, open: [["<!--", "-->", "comment", false]],
    keyword: /[A-Za-z](?<=<[\/!?]?.)[\w:.-]*/.source, attr: /[\w:@.*-](?<![\w:@.*-].)[\w:@.*-]*(?==["'{])/.source, string: /"(?<=="|=\s")[^"]*"?|'(?<==')[^']*'?/.source,
    variable: /&#?\w+;/.source, number: null, word: null },
  { names: "yaml yml", comment: /(?<!\S)#.*/.source, open: null, typeName: null,
    attr: /[\w"'.\/$@](?<=^[\s-]*.)[^:#]*(?=:(?:\s|$))/.source, string: `(?<![\\w])(?:${QUOTED})`, variable: /(?<!\S)[&*!][\w!.-]+/.source,
    number: /(?<![\w.:\/-])-?\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.:\/-])/.source, word: /[\w.\/:-]+/.source, literals: "true false null yes no on off True False" },
  { names: "toml ini conf cfg properties editorconfig", comment: /(?<!\S)[#;].*/.source, open: TRIPLE, typeName: null,
    attr: /[\w"'-](?<=^\s*.)(?:[\w."' -]*[\w"'-])?(?=\s*=)/.source, keyword: /^\s*\[+[^[\],=]+\]+/.source, literals: "true false null yes no on off" },
  { names: "make makefile mk gnumakefile", base: "sh", comment: HASH,
    attr: /[\w.%$(\/](?<=^.)[^:=#]*(?=:(?!=))|\w(?<=^\s*.)[\w.-]*(?=\s*[:+?!]?=)/.source, variable: /\$(?:\([^)]{0,256}\)|\{[^}]{0,256}\}|\$?\w+|[@<^*+?%$])/.source,
    keywords: "ifeq ifneq ifdef ifndef else endif include define endef export override if then fi for in do done echo cd" },
  { names: "docker dockerfile containerfile", base: "sh",
    keyword: /^\s*(?:FROM|RUN|CMD|LABEL|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL)\b|\bAS\b/i.source },
  { names: "ignore gitignore dockerignore", comment: /^\s*#.*/.source, open: null, keyword: "^!", string: null, number: null, word: null },
  // Less common languages: shared words with the right comment marker.
  { names: "perl pl pm r nix elixir ex exs nim julia jl tcl awk cmake gd gdscript tf hcl terraform graphql gql ps1 powershell coffee",
    ...FALLBACK_WORDS, comment: HASH, open: null, variable: SHELL_VARIABLE, string: `${QUOTED}|${BACKTICK}` },
  { names: "haskell hs elm ada vhdl purescript", ...FALLBACK_WORDS, comment: DASHES, open: [["{-", "-}", "comment", false]] },
  { names: "lisp clojure clj cljs scheme scm racket elisp el asm nasm", ...FALLBACK_WORDS, comment: ";.*", open: null, string: DOUBLE, word: /[A-Za-z_][\w!?*<>=-]*/.source },
];
/** Unlisted languages: C-style comments, and line-leading markers that are comments nearly everywhere. */
const FALLBACK = { ...FALLBACK_WORDS, typeName: PASCAL_OR_T, comment: `${SLASHES}|${/^\s*(?:#(?=[\s!#]|$)|--\s|;;).*/.source}`,
  // A glob such as src/* must not comment out the rest of the block.
  opener: /(?<![\w*.\/])\/\*/.source, string: `${QUOTED}|${BACKTICK}` };
const DEFAULTS = { comment: SLASHES, open: [BLOCK_COMMENT], string: QUOTED, number: NUMBER, word: WORD, typeName: PASCAL };

const BY_NAME = new Map(LANGUAGES.flatMap((entry) => entry.names.split(" ").map((name) => [name, entry])));
/** Pattern fields in match priority order; each present one is a capture group. */
const PATTERNS = ["open", "comment", "attr", "keyword", "type", "string", "variable", "number", "word"];
/** Keywords that name what follows them, whatever its spelling. */
const NAMES_NEXT = new Map([
  ..."struct enum union class interface trait impl protocol extension actor new extends implements typename".split(" ").map((word) => [word, "type"]),
  ..."def fn fun func function sub proc".split(" ").map((word) => [word, "title"]),
]);
/** C declarations, casts and compound literals: `name other`, `name *other`, `name* other`, `name *)`, `(name){`. */
const DECLARES = /[ \t]*\*+[ \t]*\)|[ \t]+(?:\*+|&)?(?=[A-Za-z_])|(?:\*+|&)[ \t]+(?=[A-Za-z_])|(?<=[=,(&][ \t]*\(\w+)\)[ \t]*\{/y;
/** The name a multi-line C typedef ends with. */
const TYPEDEF_END = /^\}\s*\w+\s*;/;
const SOFT_FOLLOWS = /[ \t]+[\w"'{*$[]/y;
const SPACE = 32, DOT = 46, COLON = 58, PAREN = 40, CLOSE_BRACE = 125;

/** Test a sticky pattern at an offset. @param {RegExp} pattern @param {string} line @param {number} at @returns {boolean} */
const matchesAt = (pattern, line, at) => { pattern.lastIndex = at; return pattern.test(line); };

const compiled = new Map();
/**
 * Compile a language entry once.
 * @param {object} entry Item of LANGUAGES, or FALLBACK.
 * @returns {object} Scanner, its group kinds, word map and flags.
 */
function compile(entry) {
  let language = compiled.get(entry);
  if (language) return language;
  const spec = { ...DEFAULTS, ...(entry.base ? BY_NAME.get(entry.base) : null), ...entry };
  const open = spec.open ?? [];
  const escapeSource = (text) => text.replace(/[^\w\s]/g, "\\$&");
  const sources = { ...spec, open: spec.opener ?? open.map(([start]) => escapeSource(start)).join("|") };
  const kinds = PATTERNS.filter((kind) => sources[kind]);
  const words = new Map();
  for (const [list, kind] of [["keywords", "keyword"], ["soft", "soft"], ["types", "type"], ["literals", "literal"]]) {
    for (const word of spec[list]?.trim().split(/\s+/) ?? []) words.set(word, kind);
  }
  language = { scanner: new RegExp(kinds.map((kind) => `(${sources[kind]})`).join("|"), "g"), kinds, words, open,
    typeName: spec.typeName, declares: spec.declares === true, keys: spec.keys === true, caseless: spec.caseless === true };
  compiled.set(entry, language);
  return language;
}

/**
 * Find where a multi-line construct ends.
 * @param {string} line Source line.
 * @param {number} from Offset just inside the construct.
 * @param {Array} construct Entry of an `open` list.
 * @returns {number} Exclusive end offset, or -1 when it continues on the next line.
 */
function closeOf(line, from, [, close, , escapes]) {
  for (let at = line.indexOf(close, from); at !== -1; at = line.indexOf(close, at + 1)) {
    let slashes = 0;
    if (escapes) while (at - slashes > from && line[at - slashes - 1] === "\\") slashes++;
    if (slashes % 2 === 0) return at + close.length;
  }
  return -1;
}

/**
 * Classify one word from the word lists, its spelling, and its neighbors.
 * @param {object} language Compiled language.
 * @param {string} line Source line.
 * @param {string} text The word.
 * @param {number} start Its offset.
 * @param {string|undefined} named Kind promised by the preceding keyword, if any.
 * @param {boolean} declares Whether position may mark a type.
 * @returns {string|null} Token kind, or null for plain text.
 */
function wordKind(language, line, text, start, named, declares) {
  const end = start + text.length;
  const next = line.charCodeAt(end);
  // Members (`map.delete`) and keys (`{ default: 1 }` aside, `{ type: 1 }`) are names, not keywords.
  const member = line.charCodeAt(start - 1) === DOT && line.charCodeAt(start - 2) !== DOT;
  const key = language.keys && next === COLON && text !== "default";
  const known = member || key ? undefined : language.words.get(language.caseless ? text.toLowerCase() : text);
  if (named === "title" && next === PAREN) return named; // `fn go(` names a function even where `go` is a keyword
  if (known === "soft") { if (matchesAt(SOFT_FOLLOWS, line, end)) return "keyword"; }
  else if (known) return known;
  if (named) return named;
  if (next === PAREN) return "title";
  if (language.typeName?.test(text)) return "type";
  if (!declares || member) return null;
  return matchesAt(DECLARES, line, end) || (line.charCodeAt(0) === CLOSE_BRACE && TYPEDEF_END.test(line)) ? "type" : null;
}

/**
 * Create a highlighter for consecutive lines of one source text. Comments and strings
 * left open by a line continue on the next call, so use a new highlighter per text.
 *
 * @param {string} [lang=""] - Fence info string, language name, file name or extension; only
 *   its first word is used, case-insensitively. Output, prose, diff and empty labels
 *   highlight nothing; unknown languages use a generic tokenizer.
 * @returns {(line: string) => Array<{start: number, end: number, kind: string}>} Function
 *   returning sorted, non-overlapping ranges with zero-based, end-exclusive offsets into
 *   `line`; `kind` is a key of HIGHLIGHT_ROLE. It throws TypeError for a non-string line.
 */
export function createHighlighter(lang = "") {
  const label = /^[\s{.]*([^\s{},:]*)/.exec(String(lang).toLowerCase())[1];
  const name = label.slice(label.lastIndexOf(".") + 1);
  if (PLAIN.has(name)) return () => [];
  const language = compile(BY_NAME.get(name) ?? FALLBACK);
  const { scanner, kinds, open } = language;
  let pending = null;
  return (line) => {
    const ranges = [];
    let at = 0;
    if (pending) {
      const end = closeOf(line, 0, pending);
      if (line.length > 0) ranges.push({ start: 0, end: end === -1 ? line.length : end, kind: pending[2] });
      if (end === -1) return ranges;
      pending = null;
      at = end;
    }
    let declares = language.declares;
    let named;
    let namedAt = -1;
    scanner.lastIndex = at;
    for (let match; (match = scanner.exec(line)) !== null;) {
      const text = match[0];
      const start = match.index;
      let end = start + text.length;
      let group = 1;
      while (match[group] === undefined) group++;
      let kind = kinds[group - 1];
      if (kind === "word") {
        kind = wordKind(language, line, text, start, start === namedAt ? named : undefined, declares);
        if (kind === "keyword") { named = NAMES_NEXT.get(text); namedAt = line.charCodeAt(end) === SPACE ? end + 1 : -1; }
      } else if (kind === "open") {
        const construct = open.find(([opening]) => text.endsWith(opening));
        const close = closeOf(line, end, construct);
        kind = construct[2];
        if (close === -1) pending = construct;
        end = close === -1 ? line.length : close;
        scanner.lastIndex = end;
      } else if (kind === "keyword") declares = false; // a preprocessor line is not a declaration
      if (kind) ranges.push({ start, end, kind });
    }
    return ranges;
  };
}

/**
 * Highlight one line on its own; see createHighlighter for multi-line text.
 * @param {string} line - Source line to scan.
 * @param {string} [lang=""] - Language label as accepted by createHighlighter.
 * @returns {Array<{start: number, end: number, kind: string}>} Sorted, non-overlapping ranges.
 * @throws {TypeError} If `line` is not a string and the language is highlighted.
 */
export function highlightLine(line, lang = "") {
  return createHighlighter(lang)(line);
}

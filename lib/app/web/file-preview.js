/** Languages supported by the project file preview, keyed by extension. */
const languages = new Map(Object.entries({ json: "json", jsonc: "json", css: "css", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript", py: "python", pyw: "python", c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", "c++": "cpp", hh: "cpp", hpp: "cpp", hxx: "cpp", "h++": "cpp", mk: "makefile", yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini", zig: "zig", rb: "ruby", rake: "ruby", sh: "bash", bash: "bash", zsh: "bash" }));

/** Browser-renderable image MIME types; shared by detection and byte serving. */
export function fileImageType(name) {
  const extension = name.split(".").at(-1)?.toLowerCase();
  const types = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif", ico: "image/x-icon", bmp: "image/bmp" };
  return Object.hasOwn(types, extension) ? types[extension] : null;
}

const filenames = new Map(Object.entries({
  makefile: "makefile", gnumakefile: "makefile", "bsdmakefile": "makefile",
  rakefile: "ruby", gemfile: "ruby", dockerfile: "dockerfile",
  ".gitignore": "ignore", ".gitattributes": "ignore", ".gitmodules": "ini",
  ".dockerignore": "ignore", ".npmignore": "ignore", ".prettierignore": "ignore",
  ".clang-format": "yaml", ".clang-tidy": "yaml", ".editorconfig": "ini",
  ".bashrc": "bash", ".bash_profile": "bash", ".zshrc": "bash", ".profile": "bash",
  ".env": "bash", ".npmrc": "ini",
}));

/** Detect preview kind from a filename and optional first line. Does not mutate inputs.
 * @param {string} name File name.
 * @param {string} [head=""] Initial file contents, used only for extensionless shebangs.
 * @returns {string|null} image, markdown, html, a code language, or null when unsupported.
 */
export function filePreviewKind(name, head = "") {
  name = name.split(/[\\/]/).at(-1);
  if (fileImageType(name)) return "image";
  if (name === ".DS_Store" || head.includes("\0")) return null;
  const known = filenames.get(name.toLowerCase());
  if (known) return known;
  const extension = /\.([^.\/]+)$/.exec(name)?.[1].toLowerCase();
  if (["md", "markdown"].includes(extension)) return "markdown";
  if (["html", "htm"].includes(extension)) return "html";
  if (extension && languages.has(extension)) return languages.get(extension);
  const dotfile = name.startsWith(".");
  if (extension && !dotfile) return null;
  const line = head.split(/\r?\n/, 1)[0];
  if (!line.startsWith("#!")) return dotfile ? "plaintext" : null;
  const interpreter = line.slice(2).trim().split(/\s+/);
  let executable = interpreter.shift()?.split("/").at(-1);
  if (executable === "env") executable = interpreter.find((part) => !part.startsWith("-") && !part.includes("="));
  if (/^python(?:\d+(?:\.\d+)*)?$/.test(executable ?? "")) return "python";
  if (/^ruby(?:\d+(?:\.\d+)*)?$/.test(executable ?? "")) return "ruby";
  if (["node", "nodejs", "bun", "deno"].includes(executable)) return "javascript";
  if (["bash", "sh", "zsh", "dash", "ksh"].includes(executable)) return "bash";
  return dotfile ? "plaintext" : null;
}

/** Read only a small prefix for extensionless script detection; always closes its handle. */
export async function detectFilePreview(path, name, openFile) {
  const kind = filePreviewKind(name);
  if (name === ".DS_Store") return null;
  if (!name.startsWith(".") && (kind || name.includes("."))) return kind;
  const handle = await openFile(path, "r");
  try {
    const buffer = Buffer.alloc(512);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return filePreviewKind(name, buffer.toString("utf8", 0, bytesRead));
  } finally { await handle.close(); }
}

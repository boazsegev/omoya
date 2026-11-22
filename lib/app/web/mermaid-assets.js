/** Optional installed Mermaid, bundled once for same-origin browser delivery. */
import { readFile, realpath } from "node:fs/promises";
import { createRequire, globalPaths as nodeGlobalPaths } from "node:module";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";

const BROWSER_ENTRY = "dist/mermaid.esm.min.mjs";
const bundles = new Map();

/** Node's local node_modules lookup order, without its implicit global fallback. */
function projectModulePaths(projectPath, projectRoot) {
  const paths = [];
  let directory = resolve(projectPath);
  const boundary = projectRoot === undefined ? null : resolve(projectRoot);
  if (boundary !== null && !inside(boundary, directory)) return paths;
  for (;;) {
    if (basename(directory) !== "node_modules") paths.push(join(directory, "node_modules"));
    const parent = dirname(directory);
    if (parent === directory || directory === boundary) return paths;
    directory = parent;
  }
}

/** Conventional runtime locations only; discovery never installs or runs commands. */
function runtimeGlobalPaths() {
  const env = process.env;
  const home = homedir();
  const bun = env.BUN_INSTALL || join(home, ".bun");
  const prefix = env.npm_config_prefix || env.NPM_CONFIG_PREFIX || env.PREFIX;
  const executablePrefix = dirname(dirname(process.execPath));
  return [
    ...(env.NODE_PATH ?? "").split(delimiter),
    ...nodeGlobalPaths,
    ...(prefix ? [join(prefix, "lib", "node_modules"), join(prefix, "node_modules")] : []),
    join(executablePrefix, "lib", "node_modules"),
    join(executablePrefix, "node_modules"),
    ...(process.platform === "win32" ? [] : [
      join(parse(process.execPath).root, "usr", "local", "lib", "node_modules"),
      join(parse(process.execPath).root, "usr", "lib", "node_modules"),
    ]),
    join(home, ".local", "lib", "node_modules"),
    join(home, ".npm-global", "lib", "node_modules"),
    join(bun, "install", "global", "node_modules"),
    ...(env.BUN_INSTALL_GLOBAL_DIR ? [join(env.BUN_INSTALL_GLOBAL_DIR, "node_modules")] : []),
    ...(env.APPDATA ? [join(env.APPDATA, "npm", "node_modules")] : []),
  ];
}

function inside(directory, file) {
  const path = relative(directory, file);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`));
}

/** Resolve installed dist files without importing/evaluating the installed package. */
async function entryResolve(modulePath) {
  try {
    const packageDirectory = await realpath(join(modulePath, "mermaid"));
    const manifest = JSON.parse(await readFile(join(packageDirectory, "package.json"), "utf8"));
    if (manifest?.name !== "mermaid") return null;
    const require = createRequire(join(packageDirectory, "package.json"));
    // Absolute resolution also works when package exports hide the dist subpath.
    const entry = await realpath(require.resolve(join(packageDirectory, BROWSER_ENTRY)));
    return inside(packageDirectory, entry) ? entry : null;
  } catch {
    return null;
  }
}

/** Bundle relative (including dynamic) chunks into one browser ESM response. */
async function entryBundle(entry) {
  try {
    const runtime = globalThis.Bun;
    if (typeof runtime?.build !== "function") return null;
    const result = await runtime.build({
      entrypoints: [entry],
      target: "browser",
      format: "esm",
      splitting: false,
      minify: true,
      write: false,
    });
    if (!result.success || result.outputs.length !== 1) return null;
    const source = await result.outputs[0].text();
    const scanned = new runtime.Transpiler({ loader: "js" }).scan(source);
    // Never deliver unresolved browser imports or a non-Mermaid module shape.
    if (scanned.imports.length !== 0 || !scanned.exports.includes("default")) return null;
    return source;
  } catch {
    return null;
  }
}

/**
 * Find an installed Mermaid and return its self-contained browser ESM source.
 * All project directories (in order, using normal ancestor node_modules lookup)
 * are searched before global module directories. Broken candidates are skipped.
 * No package code is evaluated, installed, downloaded, or run in a subprocess.
 *
 * @param {string[]} projectPaths - Host entry.path directories; not mutated or retained.
 * @param {object} [options] - Optional deterministic resolution settings.
 * @param {string[]} [options.globalPaths] - Direct module directories containing
 *   mermaid/, replacing ALL runtime global discovery; [] disables global lookup.
 *   Defaults to Node globalPaths/NODE_PATH and conventional npm/Bun runtime paths.
 * @param {string} [options.projectRoot] - Optional inclusive lookup boundary:
 *   project ancestors and global candidates stay within this directory. Useful
 *   for workspace-contained fixture tests; omitted for normal host discovery.
 * @returns {Promise<string|null>} ESM exporting default Mermaid, or null when no
 *   usable installation/build runtime exists. Filesystem/build failures do not
 *   reject. Bundling is asynchronous, allocates one complete JS string, and may
 *   consume substantial CPU on first use; no files are written. Concurrent calls
 *   share one build per canonical dist entry. Successes AND build failures are
 *   cached for the process lifetime; restart to retry a changed/broken package.
 *   Missing installations are not cached and may be discovered on a later call.
 */
export async function mermaidAsset(projectPaths, options = {}) {
  try {
    const projects = Array.isArray(projectPaths) ? projectPaths : [];
    const globals = options?.globalPaths ?? runtimeGlobalPaths();
    const boundary = options?.projectRoot === undefined ? null : resolve(options.projectRoot);
    const modulePaths = [
      ...projects.filter((path) => typeof path === "string" && path.length > 0)
        .flatMap((path) => projectModulePaths(path, options?.projectRoot)),
      ...(Array.isArray(globals) ? globals : []),
    ];
    const visitedPaths = new Set();
    const visitedEntries = new Set();
    for (const path of modulePaths) {
      if (typeof path !== "string" || path.length === 0) continue;
      const modulePath = resolve(path);
      if ((boundary !== null && !inside(boundary, modulePath)) || visitedPaths.has(modulePath)) continue;
      visitedPaths.add(modulePath);
      const entry = await entryResolve(modulePath);
      if (!entry || visitedEntries.has(entry)) continue;
      visitedEntries.add(entry);
      let pending = bundles.get(entry);
      if (!pending) {
        pending = entryBundle(entry);
        bundles.set(entry, pending);
      }
      const source = await pending;
      if (source !== null) return source;
    }
  } catch {
    // An optional enhancement must never prevent the host from serving Markdown.
  }
  return null;
}

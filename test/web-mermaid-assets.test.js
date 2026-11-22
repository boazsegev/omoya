import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { mermaidAsset } from "../lib/app/web/mermaid-assets.js";
import { startWebHost } from "../lib/app/web/host.js";

/** Every candidate lookup, including missing ancestors, stays inside this fixture. */
async function fixtureRun(run) {
  await mkdir("ai-tmp", { recursive: true });
  const root = resolve(await mkdtemp("ai-tmp/mermaid-assets-"));
  const options = { globalPaths: [], projectRoot: root };
  try {
    await run(root, options);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function fixtureFile(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function packageWrite(modulePath, label, {
  source = `export default { fixture: ${JSON.stringify(label)} };`,
  files = {},
  manifest = {},
} = {}) {
  const directory = join(modulePath, "mermaid");
  await fixtureFile(join(directory, "package.json"), JSON.stringify({
    name: "mermaid",
    type: "module",
    main: "./index.mjs",
    // Deliberately hide package.json AND dist behind exports.
    exports: { ".": "./index.mjs" },
    ...manifest,
  }));
  // Resolving optional assets must never execute installed server entry code.
  await fixtureFile(join(directory, "index.mjs"), 'throw new Error("package entry executed");');
  if (source !== null) await fixtureFile(join(directory, "dist", "mermaid.esm.min.mjs"), source);
  for (const [path, text] of Object.entries(files)) {
    await fixtureFile(join(directory, "dist", path), text);
  }
  return directory;
}

test("only the dedicated Mermaid document permits inline styles and only its module enables opaque-origin CORS", async () => {
  await fixtureRun(async (root) => {
    const project = join(root, "project");
    await packageWrite(join(project, "node_modules"), "HTTP Mermaid fixture");
    const workspace = { stop() {}, themeCss: () => "theme{}" };
    const entry = { path: project, workspace, env: { name: "fixture", agents: () => [] }, owned: false };
    const registry = {
      entries: [entry], url: () => "/project/", members: (group) => group === "team" ? [entry] : [],
    };
    const host = startWebHost(registry, { port: 0 });
    try {
      for (const prefix of ["", "/project", "/group:team"]) {
        const response = await fetch(new URL(`${prefix}/mermaid-frame.html`, host.url));
        expect(response.status).toBe(200);
        const policy = response.headers.get("content-security-policy");
        expect(policy).toContain("default-src 'none'");
        expect(policy).toContain("script-src 'self'");
        expect(policy).toContain("style-src 'unsafe-inline'");
        expect(policy).toContain("sandbox allow-scripts");
        expect(policy).not.toContain("allow-same-origin");
        expect(policy).toContain("frame-ancestors 'self'");
        expect(await response.text()).toContain('<script src="./mermaid-frame.js" defer>');
        const runner = await fetch(new URL(`${prefix}/mermaid-frame.js`, host.url));
        expect(runner.status).toBe(200);
        expect(await runner.text()).toContain("await import(moduleURL.href)");
        const module = await fetch(new URL(`${prefix}/optional-mermaid.js?project=fixture`, host.url), { headers: { Origin: "null" } });
        expect(module.status).toBe(200);
        expect(module.headers.get("access-control-allow-origin")).toBe("*");
        expect(await module.text()).toContain("HTTP Mermaid fixture");
        const app = await fetch(new URL(`${prefix}/`, host.url));
        expect(app.headers.get("content-security-policy")).not.toContain("unsafe-inline");
        expect(app.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
        expect(app.headers.get("access-control-allow-origin")).toBeNull();
        await app.text();
      }
    } finally { await host.stop(); }
  });
});

test("project Mermaid wins over explicit global modules despite hidden package exports", async () => {
  await fixtureRun(async (root, options) => {
    const project = join(root, "project");
    const globalPath = join(root, "global", "node_modules");
    await packageWrite(join(project, "node_modules"), "project fixture");
    await packageWrite(globalPath, "global fixture");
    const source = await mermaidAsset([project], { ...options, globalPaths: [globalPath] });
    expect(source).toBeString();
    expect(source).toContain("project fixture");
    expect(source).not.toContain("global fixture");
    expect(new Bun.Transpiler({ loader: "js" }).scan(source).exports).toContain("default");
  });
});

test("project search honors selected paths, project order, and ancestor node_modules", async () => {
  await fixtureRun(async (root, options) => {
    const first = join(root, "first");
    const second = join(root, "second");
    await packageWrite(join(first, "node_modules"), "first fixture");
    await packageWrite(join(second, "node_modules"), "second fixture");
    expect(await mermaidAsset([second], options)).toContain("second fixture");
    expect(await mermaidAsset([first, second], options)).toContain("first fixture");
    expect(await mermaidAsset([join(first, "nested", "project")], options)).toContain("first fixture");
  });
});

test("explicit global module paths work without any project or ambient global discovery", async () => {
  await fixtureRun(async (root, options) => {
    const missing = join(root, "missing-global", "node_modules");
    const npm = join(root, "npm", "lib", "node_modules");
    const bun = join(root, "bun", "install", "global", "node_modules");
    await packageWrite(npm, "npm global fixture");
    await packageWrite(bun, "bun global fixture");
    expect(await mermaidAsset([], { ...options, globalPaths: [missing, npm, bun] })).toContain("npm global fixture");
    expect(await mermaidAsset([], { ...options, globalPaths: [bun, npm] })).toContain("bun global fixture");
    expect(await mermaidAsset([], options)).toBeNull();
  });
});

test("runtime NODE_PATH discovery finds an installed fixture before ambient global locations", async () => {
  await fixtureRun(async (root) => {
    const globalPath = join(root, "runtime-global", "node_modules");
    await packageWrite(globalPath, "runtime NODE_PATH fixture");
    const saved = { NODE_PATH: process.env.NODE_PATH, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    try {
      process.env.NODE_PATH = globalPath;
      process.env.HOME = root;
      process.env.USERPROFILE = root;
      // No globalPaths override: exercise real runtime discovery. NODE_PATH is
      // first and succeeds, so no ambient global path is ever probed on disk.
      expect(await mermaidAsset([], { projectRoot: root })).toContain("runtime NODE_PATH fixture");
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

test("every project is considered before global fallback", async () => {
  await fixtureRun(async (root, options) => {
    const missing = join(root, "missing-project");
    const project = join(root, "project");
    const globalPath = join(root, "global", "node_modules");
    await packageWrite(join(project, "node_modules"), "second project fixture");
    await packageWrite(globalPath, "global fallback fixture");
    expect(await mermaidAsset([missing, project], { ...options, globalPaths: [globalPath] })).toContain("second project fixture");
  });
});

test("relative static and dynamic mjs chunks become one cached browser ESM", async () => {
  await fixtureRun(async (root, options) => {
    const project = join(root, "project");
    const directory = await packageWrite(join(project, "node_modules"), "unused", {
      source: 'import { fixture } from "./chunks/nested/label.mjs"; export default { fixture, load: () => import("./chunks/lazy.mjs") };',
      files: {
        "chunks/nested/label.mjs": 'export { fixture } from "../label.mjs";',
        "chunks/label.mjs": 'export const fixture = "recursive static fixture";',
        "chunks/lazy.mjs": 'export const fixture = "dynamic fixture";',
      },
    });
    const sources = await Promise.all([
      mermaidAsset([project], options),
      mermaidAsset([join(project, "nested")], options),
    ]);
    expect(sources[0]).toBeString();
    expect(sources[1]).toBe(sources[0]);
    expect(sources[0]).toContain("recursive static fixture");
    expect(sources[0]).toContain("dynamic fixture");
    const scanned = new Bun.Transpiler({ loader: "js" }).scan(sources[0]);
    expect(scanned.imports).toEqual([]);
    expect(scanned.exports).toContain("default");
    await fixtureFile(join(directory, "dist", "mermaid.esm.min.mjs"), "this is no longer JavaScript");
    expect(await mermaidAsset([project], options)).toBe(sources[0]);
  });
});

test("missing and malformed installations are optional and uncached misses can recover", async () => {
  await fixtureRun(async (root, options) => {
    const missing = join(root, "missing");
    expect(await mermaidAsset([missing], options)).toBeNull();
    await packageWrite(join(missing, "node_modules"), "new installation fixture");
    expect(await mermaidAsset([missing], options)).toContain("new installation fixture");

    const malformed = join(root, "malformed");
    await fixtureFile(join(malformed, "node_modules", "mermaid", "package.json"), "{broken");
    expect(await mermaidAsset([malformed], options)).toBeNull();

    const missingEntry = join(root, "missing-entry");
    await packageWrite(join(missingEntry, "node_modules"), "unused", { source: null });
    expect(await mermaidAsset([missingEntry], options)).toBeNull();
  });
});

test("broken bundles and missing default exports fall back, and build failures are cached", async () => {
  await fixtureRun(async (root, options) => {
    const project = join(root, "project");
    const directory = await packageWrite(join(project, "node_modules"), "unused", {
      source: 'import missing from "./chunks/missing.mjs"; export default missing;',
    });
    expect(await mermaidAsset([project], options)).toBeNull();
    await fixtureFile(join(directory, "dist", "chunks", "missing.mjs"), 'export default "repaired fixture";');
    expect(await mermaidAsset([project], options)).toBeNull();

    const noDefault = join(root, "no-default");
    await packageWrite(join(noDefault, "node_modules"), "unused", { source: "export const mermaid = {};" });
    expect(await mermaidAsset([noDefault], options)).toBeNull();

    const globalPath = join(root, "global", "node_modules");
    await packageWrite(globalPath, "working fallback fixture");
    expect(await mermaidAsset([project, noDefault], { ...options, globalPaths: [globalPath] })).toContain("working fallback fixture");
  });
});

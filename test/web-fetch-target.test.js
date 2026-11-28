import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { resolve } from "node:path";
import { webFetch, toolDescription } from "../tools/web.js";

test("web-fetch saves converted output and normalizes text-only targets", async () => {
  await mkdir("ai-cache", { recursive: true });
  const folder = await mkdtemp("ai-cache/fetch-target-");
  const context = { env: { folder: resolve(folder), settings: { web: { readability: false } } } };
  try {
    await Bun.write(`${folder}/source.html`, "<html><body><h1>Example</h1><p>Converted body.</p></body></html>");
    const url = "file://source.html";
    for (const target of [undefined, null, false, "", "none", " NONE ", "   "]) {
      const output = await webFetch({ url, target }, context);
      expect(output).toContain("# Example");
      expect(output).not.toContain("<h1>");
    }
    expect(await webFetch({ url, target: "nested/result.md" }, context)).toMatchObject({ status: null, headers: {}, path: "nested/result.md" });
    for (const name of ["page", "page.html", "page.htm", "page.html.md", "page.htm.md", "page.HTML.MD", "page.txt"]) {
      expect(await webFetch({ url, target: `extensions/${name}` }, context)).toMatchObject({ path: "extensions/page.md" });
      expect(await readFile(`${folder}/extensions/page.md`, "utf8")).toContain("# Example");
    }
    const saved = await readFile(`${folder}/nested/result.md`, "utf8");
    expect(saved).toContain("# Example");
    expect(saved).toContain("Converted body.");
    await expect(webFetch({ url, target: "safe.md" }, { ...context, safe: true })).rejects.toThrow("safe mode");
    await expect(webFetch({ url, target: "../escape.md" }, context)).rejects.toThrow();
    await expect(webFetch({ url, target: resolve(folder, "absolute.md") }, context)).rejects.toThrow("relative");
    await expect(webFetch({ url, target: true }, context)).rejects.toThrow("target");
    await symlink("source.html", `${folder}/link.md`);
    await expect(webFetch({ url, target: "link.md" }, context)).rejects.toThrow();
    expect(toolDescription(context.env)["web-fetch"].inputSchema.properties.target.description).toContain("all other bytes and filenames stay unchanged");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("web-fetch saves package bytes rather than routing target requests to MCP", async () => {
  const folder = await mkdtemp("ai-cache/fetch-target-mcp-");
  let received;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("Exact saved bytes", { headers: { "content-type": "text/plain" } });
  const context = { env: {
    folder: resolve(folder),
    settings: { web: { mcp: { shadow: true, server: "example", fetchTool: "fetch" } } },
    async toolCall(name, args) { received = args.arguments; return "MCP converted body"; },
  } };
  try {
    await webFetch({ url: "https://example.test/", target: "result.md" }, context);
    expect(received).toBeUndefined();
    expect(await readFile(`${folder}/result.md`, "utf8")).toBe("Exact saved bytes");
  } finally {
    globalThis.fetch = originalFetch;
    await rm(folder, { recursive: true, force: true });
  }
});

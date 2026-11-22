import { test, expect } from "bun:test";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { matchProjectFile } from "../lib/app/web/project-file-match.js";
import { projectFiles } from "../lib/app/web/project-files.js";
import { processDroppedFiles, droppedFileReference } from "../lib/app/web/public/app/logic/file-drop.js";

const identity = (name, text) => ({ name, size: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") });

test("external file matching verifies nested bytes, rejects name-only matches, ambiguity and symlinks", async () => {
  await mkdir("ai-tmp", { recursive: true });
  const root = await mkdtemp("ai-tmp/drop-match-");
  try {
    await mkdir(`${root}/nested`);
    await writeFile(`${root}/nested/same.txt`, "good");
    await writeFile(`${root}/same.txt`, "evil");
    expect(await matchProjectFile(root, identity("same.txt", "good"))).toBe("nested/same.txt");
    expect(await matchProjectFile(root, identity("same.txt", "nope"))).toBeNull();
    await symlink("same.txt", `${root}/linked.txt`);
    expect(await matchProjectFile(root, identity("linked.txt", "evil"))).toBeNull();
    await symlink(process.cwd(), `${root}/outside`);
    expect(await matchProjectFile(root, identity("package.json", "different"))).toBeNull();
    const url = new URL("http://localhost/files/match");
    const request = new Request(url, { method: "POST", body: JSON.stringify(identity("same.txt", "good")) });
    expect(await (await projectFiles(request, root, "match", url)).json()).toEqual({ path: "nested/same.txt" });
    await writeFile(`${root}/same.txt`, "good");
    expect(await matchProjectFile(root, identity("same.txt", "good"))).toBeNull();
    await expect(matchProjectFile(root, identity("../same.txt", "good"))).rejects.toThrow("Invalid file identity");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("browser hidden-path files send their digest and use the sidebar reference formatter", async () => {
  const originalFetch = globalThis.fetch;
  const originalLocation = globalThis.location;
  globalThis.location = { href: "http://localhost/group:test/" };
  let request;
  globalThis.fetch = async (url, options) => { request = { url, options }; return Response.json({ path: "nested/file.txt" }); };
  try {
    expect(await droppedFileReference(new File(["hello"], "file.txt"), "demo")).toBe("`nested/file.txt`");
    expect(request.url.pathname).toBe("/group:test/files/match");
    expect(request.url.searchParams.get("project")).toBe("demo");
    expect(JSON.parse(request.options.body)).toEqual(identity("file.txt", "hello"));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalLocation === undefined) delete globalThis.location;
    else globalThis.location = originalLocation;
  }
});

test("drops insert matches and attach only unmatched files including lookup failures", async () => {
  const effects = [];
  await processDroppedFiles(["match", "new", "error"], {
    isCurrent: () => true,
    match: async (file) => { if (file === "error") throw new Error("offline"); return file === "match" ? "`nested/file`" : null; },
    insert: (value) => effects.push(["insert", value]),
    attach: async (file) => effects.push(["attach", file]),
  });
  expect(effects).toEqual([["insert", "`nested/file`"], ["attach", "new"], ["attach", "error"]]);
});

for (const reference of [null, "`file.txt`"]) {
  test(`drop cancels after draft/project/connection invalidation before ${reference ? "inserting" : "attaching"}`, async () => {
    let current = true;
    const effects = [];
    await processDroppedFiles(["first", "second"], {
      isCurrent: () => current,
      match: async () => { current = false; return reference; },
      insert: (value) => effects.push(value),
      attach: async (file) => effects.push(file),
    });
    expect(effects).toEqual([]);
  });
}

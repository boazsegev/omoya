import { test, expect } from "bun:test";
import { renderMarkdown } from "../lib/app/web/public/markdown.js";
import { localLinkPath, resolveLocalLinks } from "../lib/app/web/public/local-links.js";

test("local paths resolve against the source while file shorthand stays project relative", () => {
  expect(localLinkPath("../notes.md", "docs/sub/readme.md")).toBe("docs/notes.md");
  expect(localLinkPath("file://notes%20one.md", "docs/readme.md")).toBe("notes one.md");
  for (const value of ["../../secret", "file:///secret", "file://../secret", "//host/file", "javascript:alert", "%2fsecret", "%", "a%00b"]) expect(localLinkPath(value)).toBeNull();
});

test("only matched files become preview links", async () => {
  const previousFetch = globalThis.fetch;
  const previousLocation = globalThis.location;
  const links = ["notes.md", "missing.bin", "../escape"].map((path) => ({ dataset: { localFile: path } }));
  try {
    globalThis.location = { href: "http://localhost/project/" };
    globalThis.fetch = async (url) => Response.json({ kind: "markdown" }, { status: url.searchParams.get("path") === "notes.md" ? 200 : 400 });
    await resolveLocalLinks({ querySelectorAll: () => links }, { project: "example" });
    expect(links[0].href).toBe("http://localhost/project/markdown-preview.html?project=example&path=notes.md");
    expect(links[0].target).toBe("_blank");
    expect(links[1].href).toBeUndefined();
    expect(links[2].href).toBeUndefined();
  } finally { globalThis.fetch = previousFetch; globalThis.location = previousLocation; }
});

test("Markdown recognizes relative and file shorthand links without unsafe schemes", () => {
  for (const path of ["docs/readme.md", "./source.js", "../notes.md", "file://docs/readme.md"]) expect(renderMarkdown(`[Read](${path})`)).toContain('data-local-file=');
  expect(renderMarkdown("[bad](javascript:alert) [remote](//evil.example/a)")).not.toContain("<a");
  expect(renderMarkdown("`[code](file://notes.md)`")).not.toContain("<a");
});

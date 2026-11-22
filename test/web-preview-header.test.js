import { test, expect } from "bun:test";
import { readFile } from "node:fs/promises";

const root = "lib/app/web/public/";
test("file previews separate the title and explorer action from content with a responsive divider", async () => {
  const html = await readFile(`${root}markdown-preview.html`, "utf8");
  const css = await readFile(`${root}style.css`, "utf8");
  expect(html).toMatch(/<header class="file-preview-header"><h1>File preview<\/h1><button type="button" class="file-preview-show" hidden>Show File<\/button>/);
  expect(html.indexOf("file-preview-feedback")).toBeLessThan(html.indexOf("</header>"));
  expect(html.indexOf("file-preview-loading")).toBeLessThan(html.indexOf("</header>"));
  expect(html.indexOf("</header>")).toBeLessThan(html.indexOf("<article"));
  expect(css).toMatch(/\.file-preview-header \{[^}]*flex-wrap: wrap;[^}]*border-block-end: 1px solid var\(--border\)/);
  expect(css).toMatch(/\.file-preview-show:focus-visible \{[^}]*outline:/);
  expect(css).toMatch(/\.file-preview-show \{[^}]*min-block-size: 44px/);
});

test("preview Show File uses the shared host reveal action with progress and recoverable error feedback", async () => {
  const script = await readFile(`${root}markdown-preview.js`, "utf8");
  expect(script).toContain('import { fileUrl, fileTarget, revealFile }');
  expect(script).toContain('showFile.hidden = !(await fileTarget(target)).revealSupported');
  expect(script).toContain('showFile.addEventListener("click", async () => {');
  expect(script).toContain('await revealFile(target);');
  expect(script).toContain('showFile.disabled = true;');
  expect(script).toContain('showFile.disabled = false;');
  expect(script).toContain('Try Show File again.');
  expect(script).toContain('feedback.textContent = "Opening the file explorer…"');
});

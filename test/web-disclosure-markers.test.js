import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const css = source("../lib/app/web/public/style.css");
const dom = source("../lib/app/web/public/app/dom.js");
const shell = source("../lib/app/web/public/app/views/shell/shell.js");
const files = source("../lib/app/web/public/app/views/shell/files.js");

function declarations(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `Missing CSS rule: ${selector}`).not.toBeNull();
  return match[1];
}

describe("web disclosure markers", () => {
  it("shares the file tree's rounded SVG chevron with sidebar sections", () => {
    expect(dom).toContain('const DISCLOSURE_CHEVRON_PATH = "m9 5 7 7-7 7";');
    expect(files).toContain("return disclosureIcon();");
    expect(shell).toContain('el("span", "disclosure-chevron")');
    expect(shell).toContain("chevron.append(disclosureIcon());");
    expect(css).not.toContain(".project-sessions-head::before");

    const marker = declarations(".disclosure-chevron");
    expect(marker).toContain("width: 1rem;");
    expect(marker).toContain("place-items: center;");
    expect(marker).toContain("color: var(--fg);");
    expect(marker).toContain("height: 1rem;");
    const svg = declarations(".disclosure-chevron .disclosure-chevron-icon");
    for (const declaration of [
      "width: 1rem;", "height: 1rem;", "fill: none;", "stroke: currentColor;",
      "stroke-width: 2.5;", "stroke-linecap: round;", "stroke-linejoin: round;",
    ]) expect(svg).toContain(declaration);
    expect(declarations(".project-sessions[open] > .project-sessions-head > .disclosure-chevron svg")).toContain("transform: rotate(90deg);");
  });

  it("makes transcript chevrons legible without stretching the header line", () => {
    const rule = declarations(".card-head::after");
    expect(rule).toContain("font-size: 1.25em;");
    expect(rule).toContain("line-height: 1;");
  });
});

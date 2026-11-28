import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../lib/app/web/public/app/views/shell/shell.js", import.meta.url), "utf8");
const handler = source.match(/const choice = button\("sidebar-link", label, \(\) => \{([\s\S]*?)\n    \}\);/)[1];

test("switching sidebar modes resets the shared scroller after rendering", () => {
  // Execute the actual mode callback with a persistent scroller: replacing its
  // children does not reset its scroll offset when the next view is also long.
  const switchMode = new Function("mode", "lists", "modes", "choice", "updateSidebar", `let sidebarMode; ${handler}`);
  const choices = Array.from({ length: 4 }, () => ({ setAttribute() {} }));
  const lists = { scrollTop: 480, replaceChildren() {} };
  for (const [index, mode] of ["agents", "files", "links", "media"].entries()) {
    lists.scrollTop = 480;
    let rendered = false;
    switchMode(mode, lists, { children: choices }, choices[index], () => {
      rendered = true;
      lists.scrollTop = 320;
    });
    expect(rendered).toBe(true);
    expect(lists.scrollTop).toBe(0);
  }
});

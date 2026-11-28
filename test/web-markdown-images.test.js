import { expect, test } from "bun:test";
import { renderMarkdown } from "../lib/app/web/public/markdown.js";
import { conversationResources } from "../lib/app/web/public/app/logic/conversation-resources.js";
import { readFileSync } from "node:fs";

test("direct HTTP images render with accessible alt text and remain indexed media", () => {
  const source = "![description](https://example.com/image?id=1&size=2)";
  const html = renderMarkdown(source);
  expect(html).toContain('<img src="https://example.com/image?id=1&amp;size=2" alt="description"');
  expect(html).toContain('referrerpolicy="no-referrer"');
  expect(renderMarkdown("![](http://example.com/image.png)")).toContain('alt=""');
  const resources = conversationResources([{ kind: "assistant", text: source, done: true }]);
  expect(resources.media[0].destination).toBe("https://example.com/image?id=1&size=2");
});

test("image attributes stay escaped and are not parsed as inline formatting", () => {
  const html = renderMarkdown('![**label** " onerror="bad <tag>](https://example.com/a_b.png?x="&y=2)');
  expect(html).toContain('alt="**label** &quot; onerror=&quot;bad &lt;tag&gt;"');
  expect(html).toContain('src="https://example.com/a_b.png?x=&quot;&amp;y=2"');
  expect(html).not.toContain("<strong>");
  expect(html).not.toContain(' onerror="');
});

test("code, unsafe image schemes and local file handling do not load remote images", () => {
  for (const source of ["`![x](https://example.com/a.png)`", "![x](javascript:alert)", "![x](data:image/png;base64,abc)", "![x](file:///a.png)"]) {
    expect(renderMarkdown(source)).not.toContain("<img ");
  }
  expect(renderMarkdown("![x](a.png)")).toContain('data-local-file="a.png"');
});

test("web image policy permits direct HTTP images without broadening other directives", () => {
  const host = readFileSync(new URL("../lib/app/web/host.js", import.meta.url), "utf8");
  expect(host).toContain("img-src 'self' https: http:;");
  expect(host).toContain("default-src 'self';");
  const css = readFileSync(new URL("../lib/app/web/public/style.css", import.meta.url), "utf8");
  expect(css).toContain(".md img { max-inline-size: 100%; block-size: auto; }");
});

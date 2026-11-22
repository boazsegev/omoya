import { expect, test } from "bun:test";
import { renderMarkdown } from "../lib/app/web/public/markdown.js";
import { Markdown } from "../lib/app/markdown/index.js";
import { staticAssets } from "../lib/app/web/host.js";
import { simple, styled } from "./fixtures/mermaid-samples.js";

test("Mermaid fences render a built-in diagram and preserve source", () => {
  const html = renderMarkdown('```mermaid\nflowchart TD\nA[Start] --> B[End]\n```');
  expect(html).toContain("<svg");
  expect(html).toContain('data-mermaid-source=');
  expect(html).not.toContain('<pre');
  expect(renderMarkdown('~~~mermaid\nflowchart LR\nA --> B\n~~~')).toContain('<svg');
  expect(renderMarkdown('````mermaid\nflowchart TD\nA --> B\n```')).not.toContain('<svg');
});

test("unknown syntax and incomplete Mermaid fences remain escaped code", () => {
  for (const source of ['flowchart TD\nA --> B\nunknown token', '<script>alert(1)</script>']) {
    const html = renderMarkdown(`\`\`\`mermaid\n${source}\n\`\`\``);
    expect(html).toContain('<pre class="md-code"');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<script>');
  }
  expect(renderMarkdown('```mermaid\nflowchart TD\nA --> B')).not.toContain('<svg');
});

test("ordinary code fences are unchanged and shared callbacks recognize Mermaid", async () => {
  expect(renderMarkdown('```js\nA --> B\n```')).not.toContain('data-mermaid-source');
  const result = await Markdown.renderMarkdown('```mermaid\nflowchart TD\nA --> B\n```', {
    code: (source, language) => language === 'mermaid' ? Markdown.diagramRender(source) ?? source : source,
  });
  expect(result).toContain('<svg');
});

test("browser shared diagram modules and enhancement are locally served", () => {
  const assets = staticAssets();
  for (const path of ['/markdown/diagram.js', '/mermaid.js', '/mermaid.css']) expect(assets.has(path)).toBe(true);
  expect(assets.get('/mermaid.js')).toContain('frame.setAttribute("sandbox", "allow-scripts")');
});

test("both user regression samples render complete built-in SVG including explicit chart colors", () => {
  for (const source of [simple, styled]) {
    const html = renderMarkdown(`\`\`\`mermaid\n${source}\n\`\`\``);
    expect(html).toContain('<svg');
    expect(html).not.toContain('<pre');
    expect(html).toContain('data-mermaid-source');
  }
  const html = renderMarkdown(`\`\`\`mermaid\n${styled}\n\`\`\``);
  for (const color of ['#ede9fe', '#dbeafe', '#fef3c7', '#dcfce7', '#f5f3ff', '#eff6ff', '#f0fdf4']) expect(html).toContain(color);
});

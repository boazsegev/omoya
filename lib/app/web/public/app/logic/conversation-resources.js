import { renderMarkdown } from "../../markdown.js";
import { localLinkPath } from "../../local-links.js";
import { toolFilePaths } from "./tool-paths.js";

const decode = (text) => text.replace(/&(?:amp|lt|gt|quot|#39);/g, (value) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" })[value]);
const markdownCache = new WeakMap();
const contextCache = new WeakMap();
function messageContext(block) {
  const values = [block.text, block.output, ...(Array.isArray(block.display) ? block.display : [])];
  const cached = contextCache.get(block);
  if (cached && values.length === cached.values.length && values.every((value, index) => value === cached.values[index])) return cached.text;
  const text = values.filter((value) => typeof value === "string").join("\n").toLocaleLowerCase();
  contextCache.set(block, { values, text });
  return text;
}
function renderedSources(block, sources) {
  const cached = markdownCache.get(block);
  if (cached && sources.length === cached.sources.length && sources.every((source, index) => source === cached.sources[index])) return cached.html;
  const html = sources.filter((source) => typeof source === "string" && source).map(renderMarkdown);
  markdownCache.set(block, { sources, html });
  return html;
}
/** Match all query words against one occurrence's message and the resource label/URL.
 * @param {object} entry Indexed resource.
 * @param {string} query User search text; not retained or mutated.
 * @returns {number|null} Matching source block index, or null when no occurrence matches.
 */
export function resourceSearchSource(entry, query) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const identity = `${entry.label} ${entry.destination}`.toLocaleLowerCase();
  return entry.contexts.find(({ text }) => words.every((word) => identity.includes(word) || text.includes(word)))?.source ?? null;
}

const imagePath = (path) => /\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)(?:[?#]|$)/i.test(path);

/** Index rendered conversation content, file-tool references and attachments.
 * @param {object[]} blocks Normalized transcript blocks; not mutated or retained.
 * @param {{root?: string}} [options] Viewed agent project root.
 * @returns {{links: object[], media: object[]}} External HTTP(S) links and all media in first appearance order, with source block indexes.
 */
export function conversationResources(blocks, { root = "" } = {}) {
  const entries = new Map();
  function add(destination, label, index, { local = false, image = false } = {}) {
    const path = local ? localLinkPath(destination) : null;
    if (local ? !path : !/^https?:\/\//i.test(destination) && !/^media\/[a-zA-Z0-9_/-]+$/.test(destination)) return;
    const key = `${local ? "file" : "url"}:${path ?? destination}`;
    const existing = entries.get(key);
    if (existing) { existing.image ||= image; if (!existing.sources.includes(index)) existing.sources.push(index); return; }
    entries.set(key, { key, destination: path ?? destination, local, image, label: label || path || destination, sources: [index] });
  }
  const sources = blocks.flatMap((block, index) => [
    ...(block.resources ?? []).map((resource) => ({ block: { ...resource, done: true }, index })),
    { block, index },
  ]);
  sources.forEach(({ block, index }) => {
    if (block.kind === "system" || block.done === false) return;
    for (const html of renderedSources(block, [block.text, block.output, ...(Array.isArray(block.display) ? block.display : [])])) {
      const prose = html.replace(/<pre\b[\s\S]*?<\/pre>/g, "");
      for (const match of prose.matchAll(/<code>([^<]+)<\/code>(?!@)/g)) {
        const path = decode(match[1]);
        if (/^(?:\.?\/?[\w@.-]+\/)*[\w@.-]+\.[a-zA-Z\d]{1,12}$/.test(path)) {
          const destination = path.split("/").map(encodeURIComponent).join("/");
          add(destination, path, index, { local: true, image: imagePath(path) });
        }
      }
      for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
        const local = /data-local-file="([^"]*)"/.exec(match[1]);
        const href = local ?? /href="([^"]*)"/.exec(match[1]);
        if (!href) continue;
        const destination = decode(href[1]);
        // Only inspect renderer-produced markup; decode alt text once, as plain label text.
        const imageAlt = /<img\b[^>]*\salt="([^"]*)"/.exec(match[2]);
        const label = decode(imageAlt?.[1] ?? match[2].replace(/<[^>]*>/g, ""));
        add(destination, label, index, { local: Boolean(local), image: /data-conversation-image/.test(match[1]) || imagePath(destination) });
      }
    }
    if (block.kind === "tool") for (const file of toolFilePaths(block.name, block.args, root)) add(file.local, localLinkPath(file.local), index, { local: true, image: imagePath(file.local) });
    for (const file of block.attachments ?? []) {
      if (typeof file.url === "string") add(file.url, file.name, index, { image: file.mime?.startsWith("image/") ?? true });
      else if (file.name) {
        const key = `attachment:${index}:${file.name}`;
        entries.set(key, { key, label: file.name, destination: "Attachment · no downloadable link", unavailable: true, sources: [index] });
      }
    }
  });
  const contexts = new Map();
  const resources = [...entries.values()];
  for (const entry of resources) entry.contexts = entry.sources.map((source) => {
    if (!contexts.has(source)) {
      const text = [messageContext(blocks[source]), ...(blocks[source].resources ?? []).map(messageContext)].join("\n");
      contexts.set(source, { source, text });
    }
    return contexts.get(source);
  });
  return {
    links: resources.filter((entry) => !entry.local && /^https?:\/\//i.test(entry.destination)),
    media: resources.filter((entry) => entry.image),
  };
}

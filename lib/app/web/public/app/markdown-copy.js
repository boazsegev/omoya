/** Markdown DOM rendering, source tracking, native copy and clipboard fallback. */
import { el, toast } from "./dom.js";
import { enhanceCodeBlocks } from "./code-blocks.js";
import { renderMarkdown } from "../markdown.js";
import { enhanceMermaid } from "../mermaid.js";
import { resolveLocalLinks } from "../local-links.js";
import { state } from "./state.js";
import { selectionMarkdown } from "../copy-markdown.js";
import { installMarkdownCopy } from "./logic/copy.js";
const markdownSources = new WeakMap();
// Rendered/source choices per container, kept while streaming replaces its contents.
const fenceViews = new WeakMap();
let streamingBlock = null;
let streamingChecks;

/** Project name of the viewed Agent, as the file endpoints expect it. */
export function viewedProjectName() { return state.projects.find((item) => item.path === state.agent?.project)?.name ?? ""; }

/** Release lookups when the active tail finishes or the transcript changes. */
export function syncLinkCache(block) {
  if (streamingBlock !== block || block?.done) {
    streamingBlock = null;
    streamingChecks = undefined;
  }
}

function linkChecks(block) {
  if (!block || block.done) return undefined;
  if (streamingBlock !== block) {
    streamingBlock = block;
    streamingChecks = new Map();
  }
  return streamingChecks;
}
/**
 * Render Markdown source into an element, remembering the source for
 * Markdown-preserving copy and adding controls to fenced code blocks.
 * @param {string} tag - element tag.
 * @param {string} className
 * @param {*} source - Markdown source.
 * @param {object} [block] Active unfinished transcript tail; owns the sole stream cache.
 * @returns {HTMLElement}
 */
function markdownNode(tag, className, source, block) {
  const node = el(tag, className);
  updateMarkdownNode(node, source, block);
  return node;
}

/**
 * Update Markdown inside a mounted container, including its copy source.
 * @param {HTMLElement} node - retained Markdown container.
 * @param {*} source - Markdown source.
 * @param {object} [block] Active unfinished transcript tail; omitted for settled content.
 * @returns {void}
 */
function updateMarkdownNode(node, source, block) {
  node.dir = "auto";
  node.innerHTML = renderMarkdown(source);
  if (!fenceViews.has(node)) fenceViews.set(node, new Map());
  // Before links and diagrams, so those inside rendered Markdown fences are included.
  enhanceCodeBlocks(node, {
    copy: copyText,
    views: fenceViews.get(node),
    onRender: (body) => {
      void enhanceMermaid(body, { project: viewedProjectName() });
      void resolveLocalLinks(body, { project: viewedProjectName() });
    },
  });
  if (!block || block.done) void enhanceMermaid(node, { project: viewedProjectName() });
  void resolveLocalLinks(node, { project: viewedProjectName(), checks: linkChecks(block) });
  if (block?.done) syncLinkCache(null);
  markdownSources.set(node, String(source ?? ""));
}


// Native select+copy keeps the browser's visible selection and writes the
// matching raw Markdown instead of flattening headings, links or emphasis.
function installCopyListener() {
  installMarkdownCopy(document, () => window.getSelection(), (range) => selectionMarkdown(range, (node) => markdownSources.get(node)));
}

/**
 * Copy text to the clipboard and toast the result.
 * @param {*} text
 * @param {string} [message="Copied"] - success toast text.
 * @returns {Promise<void>}
 * Errors: falls back to a hidden-selection `execCommand("copy")` when the
 * Clipboard API is unavailable (insecure context or older browser).
 */
async function copyText(text, message = "Copied") {
  try { await navigator.clipboard.writeText(String(text)); toast(message); }
  catch {
    // Clipboard API needs a secure context; loopback http normally is one,
    // but fall back to a hidden selection for older browsers.
    const area = el("textarea"); area.value = String(text); area.setAttribute("readonly", ""); area.style.position = "fixed"; area.style.opacity = "0";
    document.body.append(area); area.select();
    const ok = document.execCommand?.("copy"); area.remove();
    toast(ok ? message : "Could not copy", !ok);
  }
}


export { markdownSources, markdownNode, updateMarkdownNode, installCopyListener, copyText };

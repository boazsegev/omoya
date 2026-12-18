/** Fenced-code presentation: copy bar, line wrapping, and rendered Markdown fences. */
import { el, button } from "./dom.js";
import { renderMarkdown } from "../markdown.js";
import { readPref, writePref } from "./state.js";

const WRAP_PREF = "omoya.web.codeWrap";
const WRAP_OFF = "code-nowrap";

/**
 * Initial view for a fence that can be rendered as Markdown.
 * Markdown opens rendered. Plain text may hold logs or ASCII art, so it opens as source.
 * @param {string} [lang] Fence language; empty for an unlabelled fence.
 * @returns {"rendered"|"source"|null} Initial view, or null for ordinary code.
 */
export function fenceView(lang = "") {
  if (/^(?:md|markdown|mdown|mkd)$/i.test(lang)) return "rendered";
  return /^(?:|te?xt|plain|plaintext)$/i.test(lang) ? "source" : null;
}

/** Apply the browser's saved wrapping choice to the page; lines wrap by default. */
export function applyCodeWrap() {
  document.documentElement.classList.toggle(WRAP_OFF, readPref(WRAP_PREF, "on") === "off");
}

const wraps = () => !document.documentElement?.classList.contains(WRAP_OFF);

/** Flip wrapping for every code block, keeping the clicked control where it was on screen. */
function toggleWrap(control) {
  const top = control.getBoundingClientRect().top;
  const next = !wraps();
  writePref(WRAP_PREF, next ? "on" : "off");
  document.documentElement.classList.toggle(WRAP_OFF, !next); // also works when storage is unavailable
  for (const node of document.querySelectorAll(".code-wrap")) node.setAttribute("aria-pressed", String(next));
  let scroller = control.parentElement;
  while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  (scroller ?? document.scrollingElement).scrollTop += control.getBoundingClientRect().top - top;
}

/**
 * Add controls to freshly rendered fences and open Markdown fences rendered.
 * Only the visible view stays in the DOM, so selection copy still maps to the source.
 * @param {HTMLElement} root Container just filled by renderMarkdown.
 * @param {object} options
 * @param {(text: string, message: string) => void} options.copy Clipboard writer; receives the raw fence body.
 * @param {(body: HTMLElement) => void} options.onRender Called when the user switches a fence to its rendered view.
 * @param {Map<string, string>} options.views Caller-owned view choices by fence position; updated on toggle.
 * @param {string} [prefix] Position of the enclosing fence.
 * @returns {void}
 */
export function enhanceCodeBlocks(root, options, prefix = "") {
  for (const [index, pre] of [...root.querySelectorAll("pre.md-code")].entries()) enhanceBlock(pre, options, `${prefix}${index}`);
}

function enhanceBlock(pre, options, key) {
  const { copy, onRender, views } = options;
  const lang = pre.dataset.lang ?? "";
  const source = pre.querySelector("code")?.textContent ?? "";
  const initial = fenceView(lang);
  // Controls can sit inside clickable cards; a click must not also toggle the card.
  const control = (className, label, title, action) => button(`code-action ${className}`, label, (event) => { event.stopPropagation(); action(event.currentTarget); }, { title });

  const bar = (view) => {
    const controls = el("span", "code-actions");
    if (initial) {
      const next = view === "rendered" ? "source" : "rendered";
      controls.append(control("code-view", next === "source" ? "Source" : "Render", next === "source" ? "Show the raw text" : "Render as Markdown", () => {
        views.set(key, next);
        const block = show(next);
        if (next === "rendered") onRender(block.lastElementChild);
        block.querySelector(".code-view").focus({ preventScroll: true });
      }));
    }
    if (view === "source") {
      const wrap = control("code-wrap", "Wrap", "Wrap long lines in all code blocks", toggleWrap);
      wrap.setAttribute("aria-pressed", String(wraps()));
      controls.append(wrap);
    }
    controls.append(control("code-copy", "Copy", "Copy the raw text", () => copy(source, "Code copied")));
    const node = el("div", "code-bar");
    node.append(el("span", "code-lang", lang || "text"), controls);
    return node;
  };

  pre.prepend(bar("source"));
  let current = pre;
  const show = (view) => {
    let block = pre;
    if (view === "rendered") {
      block = el("div", "md-code md-code-rendered");
      const body = el("div", "md");
      body.dir = "auto";
      body.innerHTML = renderMarkdown(source);
      enhanceCodeBlocks(body, options, `${key}.`);
      block.append(bar(view), body);
    } else pre.querySelector(".code-wrap").setAttribute("aria-pressed", String(wraps())); // may have changed while detached
    current.replaceWith(block);
    current = block;
    return block;
  };
  if ((views.get(key) ?? initial) === "rendered") show("rendered");
}

import { createHighlighter } from "./code-tokenizer.js";

/** Render the TUI's lightweight tokens as escaped HTML. Inputs are not retained or mutated.
 * @param {string} source Source code.
 * @param {string} language Detected language.
 * @returns {string} Safe code content with token spans.
 */
export function highlightCode(source, language) {
  const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const highlight = createHighlighter(language);
  return source.split("\n").map((line) => {
    let cursor = 0;
    let html = "";
    for (const { start, end, kind } of highlight(line)) {
      html += escape(line.slice(cursor, start));
      html += `<span class="hljs-${kind}">${escape(line.slice(start, end))}</span>`;
      cursor = end;
    }
    return html + escape(line.slice(cursor));
  }).join("\n");
}

let externalPromise;
/** Load a pinned, integrity-checked Highlight.js build only on explicit user request.
 * @returns {Promise<object>} Highlight.js API; rejects on timeout, integrity or network failure.
 */
export function loadExternalHighlighter() {
  externalPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.1/highlight.min.js";
    script.integrity = "sha384-RH2xi4eIQ/gjtbs9fUXM68sLSi99C7ZWBRX1vDrVv6GQXRibxXLbwO2NGZB74MbU";
    script.crossOrigin = "anonymous";
    script.referrerPolicy = "no-referrer";
    const finish = (error) => {
      clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      script.remove();
      if (error) reject(error);
      else if (globalThis.hljs) resolve(globalThis.hljs);
      else reject(new Error("Highlighter unavailable"));
    };
    const timer = setTimeout(() => finish(new Error("Highlighter timed out")), 5000);
    script.onload = () => finish();
    script.onerror = () => finish(new Error("Highlighter unavailable"));
    document.head.append(script);
  });
  return externalPromise;
}

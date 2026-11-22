/** Optional local Mermaid enhancement; built-in diagrams and code work without it. */
const MAX_SOURCE = 32_768;
const MAX_DIMENSION = 1_000_000;
const pending = new WeakMap();
let serial = 0;

// Built-in SVG inherits CSS live; isolated optional SVG must be rendered again.
if (typeof document !== "undefined") document.addEventListener("app-theme-change", () => {
  for (const node of document.querySelectorAll("[data-mermaid-source]")) {
    if (node.querySelector(".md-diagram-frame") || pending.has(node)) {
      void enhanceNode(node.parentElement, node, node.dataset.mermaidProject ?? "");
    }
  }
});

/** Read semantic app colors as hex values Mermaid's color helpers understand.
 * @param {Element} node Chart container whose inherited theme is used.
 * @returns {object} Mermaid theme variables; inputs are not retained or mutated.
 */
export function mermaidPalette(node) {
  const style = getComputedStyle(node);
  const color = (name, fallback) => {
    const value = style.getPropertyValue(name).trim();
    if (/^#[0-9a-f]{6}$/i.test(value)) return value;
    const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
    if (short) return `#${short.slice(1).map((part) => part + part).join("")}`;
    const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(?:1(?:\.0+)?|100%))?\s*\)$/i.exec(value);
    if (rgb && rgb.slice(1).every((part) => Number(part) <= 255)) {
      return `#${rgb.slice(1).map((part) => Math.round(Number(part)).toString(16).padStart(2, "0")).join("")}`;
    }
    return fallback;
  };
  const fg = color("--fg", "#1b1f27");
  const surface = color("--surface", "#ffffff");
  const raised = color("--surface-2", "#f0f1f4");
  const accent = color("--accent", "#4f5bd5");
  return { background: surface, primaryColor: raised, primaryTextColor: fg,
    primaryBorderColor: accent, secondaryColor: surface, secondaryTextColor: fg,
    secondaryBorderColor: accent, tertiaryColor: raised, tertiaryTextColor: fg,
    tertiaryBorderColor: accent, textColor: fg, lineColor: accent,
    actorBkg: raised, actorBorder: accent, actorTextColor: fg, actorLineColor: accent,
    signalColor: fg, signalTextColor: fg, labelBoxBkgColor: raised, labelTextColor: fg,
    noteBkgColor: raised, noteTextColor: fg, noteBorderColor: accent,
    pie1: accent, pie2: color("--ok", "#1f8a4c"), pie3: color("--warn", "#b26a00"),
    pie4: color("--danger", "#c4321f"), pie5: color("--muted", "#667085"),
    pie6: color("--link", accent), pieTitleTextColor: fg, pieSectionTextColor: fg,
    pieLegendTextColor: fg, pieStrokeColor: surface };
}

/** Extract the complete SVG canvas size without mounting untrusted markup.
 * @param {string} source Rendered SVG with a viewBox or numeric width/height.
 * @returns {{width:number,height:number}|null} Rounded canvas size, or null for invalid dimensions.
 */
export function diagramDimensions(source) {
  const svg = new DOMParser().parseFromString(source, "image/svg+xml").documentElement;
  if (svg.localName !== "svg") return null;
  const viewBox = svg.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const length = (name) => {
    const value = svg.getAttribute(name) ?? "";
    return /^\d+(?:\.\d+)?(?:px)?$/.test(value) ? Number.parseFloat(value) : NaN;
  };
  const width = viewBox?.length === 4 ? viewBox[2] : length("width");
  const height = viewBox?.length === 4 ? viewBox[3] : length("height");
  return validDimensions({ width, height }) ? { width: Math.ceil(width), height: Math.ceil(height) } : null;
}

function validDimensions({ width, height }) {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    && width <= MAX_DIMENSION && height <= MAX_DIMENSION;
}

/** Render one fence without exposing Mermaid or its SVG/styles to the app document. */
function enhanceNode(root, node, project) {
  pending.get(node)?.cancel();
  const source = node.dataset.mermaidSource;
  if (!root.contains(node) || !source || source.length > MAX_SOURCE || /%%\s*\{|^\s*---/m.test(source)) return Promise.resolve();
  if (typeof document === "undefined" || typeof window === "undefined") return Promise.resolve();
  node.dataset.mermaidProject = project;
  const generation = ++serial;
  const moduleURL = new URL(import.meta.url);
  moduleURL.pathname = moduleURL.pathname.replace(/mermaid\.js$/, "optional-mermaid.js");
  if (project) moduleURL.searchParams.set("project", project);
  const frame = document.createElement("iframe");
  frame.className = "md-diagram-frame md-diagram-frame-pending";
  frame.title = "Mermaid diagram";
  frame.width = "1024";
  frame.height = "768";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("aria-hidden", "true");
  frame.src = new URL("mermaid-frame.html", import.meta.url).href;
  node.dataset.mermaidStatus = "loading";
  return new Promise((resolve) => {
    let settled = false;
    let sent = false;
    const finish = (dimensions) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      frame.removeEventListener("error", onError);
      observer?.disconnect();
      const current = pending.get(node)?.generation === generation;
      if (current) pending.delete(node);
      if (current && root.contains(node) && dimensions) {
        frame.width = String(dimensions.width);
        frame.height = String(dimensions.height);
        frame.classList.remove("md-diagram-frame-pending");
        frame.removeAttribute("aria-hidden");
        // Moving a loaded iframe through replaceChildren reloads its browsing context.
        // Remove siblings in place so the successful, styled document stays alive.
        for (const child of [...node.childNodes]) if (child !== frame) child.remove();
        node.dataset.mermaidStatus = "ready";
      } else {
        frame.remove();
        if (current) node.dataset.mermaidStatus = node.querySelector(".md-diagram-frame") ? "ready" : "unavailable";
      }
      resolve();
    };
    const onError = () => finish(null);
    const onMessage = (event) => {
      if (event.source !== frame.contentWindow || event.origin !== "null" || !root.contains(node)
        || pending.get(node)?.generation !== generation) return;
      const data = event.data;
      if (!data || data.channel !== "omoya-mermaid") return;
      if (data.type === "ready" && !sent) {
        sent = true;
        frame.contentWindow.postMessage({ channel: "omoya-mermaid", type: "render", generation,
          source, palette: mermaidPalette(node), moduleURL: moduleURL.href }, "*");
      } else if (sent && data.type === "result" && data.generation === generation) {
        finish(data.ok === true && validDimensions(data)
          ? { width: Math.ceil(data.width), height: Math.ceil(data.height) } : null);
      }
    };
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      if (!root.contains(node) || !node.isConnected) finish(null);
    });
    const timer = setTimeout(() => finish(null), 30_000);
    pending.set(node, { generation, cancel: () => finish(null) });
    window.addEventListener("message", onMessage);
    frame.addEventListener("error", onError);
    observer?.observe(document.documentElement, { childList: true, subtree: true });
    node.append(frame);
  });
}

/** Enhance completed Mermaid fences with a locally installed renderer when available.
 * Existing code/built-in output remains visible until the isolated frame succeeds.
 * Each frame has an independent HTTP CSP and opaque sandbox origin; no generated
 * SVG or Mermaid module is imported into the app. Failures always preserve output.
 * @param {HTMLElement} root Markdown container; descendants may be enhanced asynchronously.
 * @param {object} [options] Optional selected project name; defaults to current route.
 * @returns {Promise<void>} Settles after frames succeed/fail; no external network requests.
 */
export async function enhanceMermaid(root, { project = "" } = {}) {
  await Promise.all([...root.querySelectorAll("[data-mermaid-source]")].map((node) => enhanceNode(root, node, project)));
}

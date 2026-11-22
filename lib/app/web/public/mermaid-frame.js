/** Classic runner: the opaque sandbox can load this without module CORS. */
(() => {
  "use strict";
  const CHANNEL = "omoya-mermaid";
  const MAX_SOURCE = 32_768;
  const MAX_DIMENSION = 1_000_000;
  const pageURL = new URL(location.href);
  const expectedModule = new URL("optional-mermaid.js", pageURL);
  let started = false;

  function send(message) {
    parent.postMessage({ channel: CHANNEL, ...message }, pageURL.origin);
  }

  function dimensions(svg) {
    const viewBox = svg.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
    const length = (name) => {
      const value = svg.getAttribute(name) ?? "";
      return /^\d+(?:\.\d+)?(?:px)?$/.test(value) ? Number.parseFloat(value) : NaN;
    };
    const width = viewBox?.length === 4 ? viewBox[2] : length("width");
    const height = viewBox?.length === 4 ? viewBox[3] : length("height");
    return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
      && width <= MAX_DIMENSION && height <= MAX_DIMENSION
      ? { width: Math.ceil(width), height: Math.ceil(height) } : null;
  }

  async function render(data) {
    try {
      const moduleURL = new URL(data.moduleURL);
      if (moduleURL.origin !== pageURL.origin || moduleURL.pathname !== expectedModule.pathname
        || moduleURL.username || moduleURL.password || moduleURL.hash
        || typeof data.source !== "string" || !data.source || data.source.length > MAX_SOURCE
        || /%%\s*\{|^\s*---/m.test(data.source)) throw new Error("Invalid render input");
      const palette = {};
      for (const [key, value] of Object.entries(data.palette ?? {})) {
        if (/^[a-z][a-z0-9]*$/i.test(key) && key !== "constructor" && key !== "prototype"
          && /^#[0-9a-f]{6}$/i.test(value)) palette[key] = value;
      }
      const { default: mermaid } = await import(moduleURL.href);
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true,
        maxTextSize: MAX_SOURCE, theme: "base", themeVariables: palette });
      const { svg } = await mermaid.render(`omoyaDiagram${data.generation}`, data.source);
      if (typeof svg !== "string") throw new Error("Missing SVG");
      const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
      const diagram = parsed.documentElement;
      const size = diagram.localName === "svg" && diagram.childElementCount ? dimensions(diagram) : null;
      if (!size) throw new Error("Invalid SVG canvas");
      document.body.replaceChildren(document.importNode(diagram, true));
      const rendered = document.body.firstElementChild;
      rendered.style.width = `${size.width}px`;
      rendered.style.height = `${size.height}px`;
      rendered.style.maxWidth = "none";
      // Only the canvas is transparent; node and group colors remain untouched.
      rendered.style.background = "transparent";
      document.body.style.color = palette.textColor ?? "#1b1f27";
      await document.fonts?.ready;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      send({ type: "result", generation: data.generation, ok: true, ...size });
    } catch {
      document.body.replaceChildren();
      send({ type: "result", generation: data.generation, ok: false });
    }
  }

  function receive(event) {
    const data = event.data;
    if (started || event.source !== parent || event.origin !== pageURL.origin
      || !data || data.channel !== CHANNEL || data.type !== "render"
      || !Number.isSafeInteger(data.generation) || data.generation <= 0) return;
    started = true;
    window.removeEventListener("message", receive);
    void render(data);
  }

  window.addEventListener("message", receive);
  send({ type: "ready" });
})();

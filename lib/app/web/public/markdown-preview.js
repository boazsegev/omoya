import { fileUrl, fileTarget, revealFile } from "./file-opening.js";

import { renderMarkdown } from "./markdown.js";
import { enhanceMermaid } from "./mermaid.js";
import { resolveLocalLinks } from "./local-links.js";
import { highlightEligibility } from "./highlight-limits.js";
import { highlightCode, loadExternalHighlighter } from "./code-highlight.js";
import { state } from "./app/state.js";
import { applyThemeName } from "./app/theme-service.js";
const params = new URLSearchParams(location.search);
const target = { project: params.get("project") ?? "", path: params.get("path") ?? "" };
const status = document.querySelector('.file-preview-loading');
const showFile = document.querySelector(".file-preview-show");
const feedback = document.querySelector(".file-preview-feedback");
showFile.title = "Show this file in the system file explorer on the Omoya host";
showFile.addEventListener("click", async () => {
  showFile.disabled = true;
  showFile.textContent = "Showing…";
  feedback.hidden = false;
  feedback.textContent = "Opening the file explorer…";
  try {
    await revealFile(target);
    feedback.textContent = "File shown in the host’s file explorer.";
  } catch (error) {
    feedback.textContent = `${error.message}. Try Show File again.`;
  } finally {
    showFile.disabled = false;
    showFile.textContent = "Show File";
  }
});
// Explorer availability is independent of preview/theme loading.
async function loadRevealAvailability() {
  try { showFile.hidden = !(await fileTarget(target)).revealSupported; }
  catch { /* Missing or inaccessible files have no header action. */ }
}
void loadRevealAvailability();
const appearance = matchMedia("(prefers-color-scheme: dark)");
let themeName = "system";
function applyAppearance() { applyThemeName(themeName); }
appearance.addEventListener("change", applyAppearance);
window.addEventListener("storage", (event) => { if (event.key === "omoya.web.namedThemeMode") applyAppearance(); });
try {
  const url = fileUrl("preview", target);
  const themeUrl = new URL("files/theme", location.href); themeUrl.search = location.search;
  const [response, themeResponse] = await Promise.all([fetch(url), fetch(themeUrl)]);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Preview failed");
  if (!themeResponse.ok) throw new Error("Could not load the project theme");
  state.prefs = { ...state.prefs, ...await themeResponse.json() };
  themeName = state.prefs.activeTheme ?? state.prefs.theme ?? "system";
  const css = new URL("themes.css", location.href); css.search = location.search;
  const link = document.createElement("link"); link.rel = "stylesheet"; link.href = css.href;
  await new Promise((resolve, reject) => { link.onload = resolve; link.onerror = () => reject(new Error("Could not load theme styles")); document.head.append(link); });
  applyAppearance();
  document.title = `${data.name} — File preview`;
  document.querySelector("h1").textContent = data.name;
  const article = document.querySelector("article");
  if (data.kind === "markdown") {
    article.innerHTML = renderMarkdown(data.text);
    void enhanceMermaid(article, { project: target.project });
    const params = new URLSearchParams(location.search);
    void resolveLocalLinks(article, { project: params.get("project") ?? "", base: params.get("path") ?? "" });
  }
  else if (data.kind === "image") {
    const image = document.createElement("img");
    image.alt = data.name;
    const source = fileUrl("image", target);
    image.src = source.href;
    image.className = "file-image-preview";
    image.addEventListener("error", () => showReveal(article, "This image could not be displayed."));
    article.replaceChildren(image);
  }
  else if (data.kind === "html") {
    const frame = document.createElement("iframe");
    frame.title = `HTML preview of ${data.name}`;
    frame.setAttribute("sandbox", "");
    frame.setAttribute("referrerpolicy", "no-referrer");
    // Block scripts, forms and remote resource requests inside untrusted project HTML.
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">${data.text}`;
    frame.className = "file-html-preview";
    article.replaceChildren(frame);
  } else {
    const pre = document.createElement("pre");
    pre.className = "md-code";
    pre.dir = "ltr";
    pre.dataset.lang = data.kind;
    const code = document.createElement("code");
    code.className = `language-${data.kind}`;
    // Large files remain readable without expensive tokenization or DOM expansion.
    const eligibility = highlightEligibility(data.text);
    const canHighlight = eligibility.local;
    code.innerHTML = canHighlight ? highlightCode(data.text, data.kind) : "";
    if (!canHighlight) code.textContent = data.text;
    pre.append(code);
    article.replaceChildren(pre);
    if (eligibility.enhanced) {
      const enhance = document.createElement("button");
      enhance.type = "button";
      enhance.textContent = "Enhanced highlighting";
      enhance.title = "Load Highlight.js from cdnjs (no file contents are sent)";
      enhance.addEventListener("click", async () => {
        enhance.disabled = true;
        enhance.textContent = "Loading highlighter…";
        try {
          const highlighter = await loadExternalHighlighter();
          if (!highlighter.getLanguage(data.kind)) throw new Error("Unsupported language");
          code.innerHTML = highlighter.highlight(data.text, { language: data.kind, ignoreIllegals: true }).value;
          enhance.remove();
        } catch {
          enhance.textContent = "Using built-in highlighting";
          enhance.title = "Enhanced highlighting unavailable; local highlighting is still active";
        }
      });
      article.prepend(enhance);
    }
  }
  status.remove();
} catch (error) { showReveal(status, error.message); }

function showReveal(container, message) {
  container.textContent = message;
  const reveal = document.createElement("button");
  reveal.type = "button";
  reveal.textContent = "Reveal in host file explorer";
  reveal.addEventListener("click", async () => {
    reveal.disabled = true;
    try {
      await revealFile(target);
    } catch (error) { container.prepend(document.createTextNode(`${error.message} `)); }
    finally { reveal.disabled = false; }
  });
  container.append(reveal);
}

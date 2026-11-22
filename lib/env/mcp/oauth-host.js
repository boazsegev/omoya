/** Shared host-side OAuth primitives used by MCP auth and application login. */
import { randomBytes, createHash } from "node:crypto";
import { spawn } from "node:child_process";

/**
 * Generate an unpredictable PKCE verifier and its SHA-256 base64url challenge.
 * @returns {{verifier: string, challenge: string}} Fresh strings, owned by caller.
 * @throws {Error} If cryptographic random generation or hashing fails; retry is safe.
 */
export function generatePKCE() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/**
 * Launch a URL in the system browser without awaiting its lifetime.
 * @param {string} url URL to open; caller validates its origin and scheme.
 * @returns {boolean} Whether process spawning succeeded (not browser completion).
 * @effects Starts an unref'd detached process; repeated calls may open tabs.
 */
export function openInBrowser(url) {
  const opener = process.platform === "darwin" ? "open"
    : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(opener, args, { detached: true, stdio: "ignore" });
    child.unref();
    child.on("error", () => {});
    return true;
  } catch {
    return false;
  }
}

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Render the self-contained Omoya-styled page a loopback OAuth redirect lands on.
 * @param {{ok?: boolean, detail?: string}} [options={}] - `ok` picks the success or failure layout; `detail` is an optional escaped failure reason.
 * @returns {string} A complete HTML document (inline styles and logo, no external requests).
 */
export function callbackPage({ ok = true, detail } = {}) {
  const title = ok ? "You're signed in" : "Sign-in didn't complete";
  const lead = ok
    ? "Omoya received your authorization and is finishing the sign-in. You can close this tab."
    : "Omoya did not receive an authorization code. Return to Omoya and start the sign-in again.";
  const icon = ok
    ? '<path d="M7 12.5l3.2 3.2L17 9" />'
    : '<path d="M8 8l8 8M16 8l-8 8" />';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>Omoya — ${escapeHtml(title)}</title>
<style>
:root { --page:#f7f7f8; --surface:#fff; --fg:#1b1f27; --muted:#667085; --accent:#4f5bd5; --border:#e2e5eb; --ok:#1f8a4c; --danger:#c4321f; --shadow:#1b1f2714;
  --font: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
@media (prefers-color-scheme: dark) { :root { --page:#0e1014; --surface:#15181e; --fg:#e6e9ef; --muted:#98a2b3; --accent:#8c96ff; --border:#2a2f39; --ok:#4cc38a; --danger:#ff6b5b; --shadow:#00000066; } }
:root { --state: var(${ok ? "--ok" : "--danger"}); }
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body { display: grid; place-items: center; min-height: 100vh; padding: 1.5rem; color: var(--fg); font: 15px/1.6 var(--font); -webkit-font-smoothing: antialiased;
  background-color: var(--page);
  background-image: radial-gradient(ellipse at 50% 18%, color-mix(in srgb, var(--accent) 13%, transparent), transparent 62%),
    radial-gradient(ellipse at 88% 90%, color-mix(in srgb, var(--state) 8%, transparent), transparent 58%); }
main { width: min(26rem, 100%); padding: 2.5rem 2rem 2rem; text-align: center; border: 1px solid var(--border); border-radius: 18px;
  background: color-mix(in srgb, var(--surface) 88%, transparent); backdrop-filter: blur(12px); box-shadow: 0 24px 60px var(--shadow);
  animation: rise .8s cubic-bezier(.2,.7,.2,1) both; }
.logo { width: 56px; height: 56px; display: block; margin: 0 auto 1.6rem; border-radius: 12px; box-shadow: 0 0 0 1px var(--border), 0 6px 18px var(--shadow); }
.badge { width: 64px; height: 64px; margin: 0 auto 1.1rem; display: grid; place-items: center; border-radius: 50%;
  color: var(--state); background: color-mix(in srgb, var(--state) 14%, transparent); box-shadow: 0 0 0 8px color-mix(in srgb, var(--state) 6%, transparent);
  animation: pop .5s .25s cubic-bezier(.2,.7,.2,1.4) both; }
.badge svg { width: 34px; height: 34px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
.badge path { stroke-dasharray: 30; stroke-dashoffset: 30; animation: draw .45s .55s ease-out forwards; }
h1 { margin: 0 0 .5rem; font-size: 1.45rem; line-height: 1.25; letter-spacing: -.01em; }
p { margin: 0; color: var(--muted); }
.detail { margin-top: 1rem; padding: .55rem .75rem; border-radius: 8px; background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger);
  font: .8rem/1.5 ui-monospace, "SF Mono", Menlo, Consolas, monospace; overflow-wrap: anywhere; }
footer { margin-top: 1.8rem; padding-top: 1rem; border-top: 1px solid color-mix(in srgb, var(--border) 60%, transparent); font-size: .8rem; color: var(--muted); }
@keyframes rise { from { opacity: 0; transform: translateY(12px); } }
@keyframes pop { from { opacity: 0; transform: scale(.6); } }
@keyframes draw { to { stroke-dashoffset: 0; } }
@media (prefers-reduced-motion: reduce) { main, .badge, .badge path { animation: none; stroke-dashoffset: 0; } }
</style></head>
<body><main>
<svg class="logo" viewBox="0 0 512 512" role="img" aria-label="Omoya"><rect width="512" height="512" rx="112" fill="#10182b"/>
<circle cx="256" cy="256" r="142" fill="none" stroke="#fff" stroke-width="58"/>
<path d="M218 207 274 256 218 305" fill="none" stroke="#35dbc5" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M282 305h38" fill="none" stroke="#35dbc5" stroke-width="34" stroke-linecap="round"/></svg>
<div class="badge" aria-hidden="true"><svg viewBox="0 0 24 24">${icon}</svg></div>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(lead)}</p>
${!ok && detail ? `<div class="detail">${escapeHtml(detail)}</div>` : ""}
<footer>Omoya · secure sign-in</footer>
</main></body></html>`;
}

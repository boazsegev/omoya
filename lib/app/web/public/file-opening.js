/** Shared browser file navigation. Targets contain project name and project-relative path. */

/** Build a project file endpoint (or the shared preview page); does not mutate inputs.
 * @param {string} action File action, or "page" for the preview page.
 * @param {{project?: string, path: string}} target File identity.
 * @returns {URL} Same-origin URL under the current project/group route.
 */
export function fileUrl(action, { project = "", path }) {
  const url = new URL(action === "page" ? "markdown-preview.html" : `files/${action}`, location.href);
  url.search = new URLSearchParams({ project, path });
  return url;
}

/** Resolve authoritative eligibility; rejects missing/inaccessible files and service errors.
 * @param {{project?: string, path: string}} target File identity; not mutated or retained.
 * @returns {Promise<{kind: string|null, revealSupported: boolean}>} Server metadata.
 */
export async function fileTarget(target) {
  const response = await fetch(fileUrl("target", target));
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Could not resolve file");
  return data;
}

/** Reveal a validated target on the host, only when explicitly invoked by a user action.
 * @param {{project?: string, path: string}} target File identity; not mutated or retained.
 * @returns {Promise<void>} Rejects on service or host explorer errors.
 */
export async function revealFile(target) {
  const response = await fetch(fileUrl("reveal", target), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: target.path }),
  });
  if (!response.ok) throw new Error((await response.json()).error ?? "Could not open the file explorer");
}

/** Choose one action from server metadata, shared by sidebar and Markdown.
 * @param {{kind?: string|null, revealSupported?: boolean}} metadata Eligibility snapshot.
 * @returns {"preview"|"reveal"|null} Preferred action, or null if unavailable.
 */
export function fileAction({ kind, revealSupported }) {
  return kind ? "preview" : revealSupported ? "reveal" : null;
}

/** Execute a target's preferred action synchronously for popup-safe preview opening.
 * @param {{project?: string, path: string}} target File identity.
 * @param {{kind?: string|null, revealSupported?: boolean}} metadata Server eligibility.
 * @returns {Promise<void>} Rejects reveal failures; inputs not mutated or retained.
 */
export async function openFile(target, metadata) {
  const action = fileAction(metadata);
  if (action === "preview") window.open(fileUrl(metadata.kind === "html" ? "html" : "page", target).href, "_blank", "noopener");
  else if (action === "reveal") await revealFile(target);
}

/** Bind a native preview link or explicit-click reveal link using shared policy.
 * @param {HTMLAnchorElement} link Fresh anchor; mutated and retains a reveal listener when needed.
 * @param {{project?: string, path: string}} target File identity retained by listener.
 * @param {{kind?: string|null, revealSupported?: boolean}} metadata Server eligibility.
 * @param {{onError?: function(Error): void}} [options] UI-specific error reporting.
 * @returns {void}
 */
export function bindFileLink(link, target, metadata, { onError = (error) => { link.title = error.message; } } = {}) {
  const action = fileAction(metadata);
  if (!action) return;
  link.href = fileUrl(action === "preview" ? (metadata.kind === "html" ? "html" : "page") : "reveal", target).href;
  if (action === "preview") {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  } else {
    link.title = "Reveal in the file explorer on the host";
    link.addEventListener("click", async (event) => {
      event.preventDefault();
      try { await revealFile(target); } catch (error) { onError(error); }
    });
  }
}

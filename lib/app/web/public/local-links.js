import { fileTarget, bindFileLink } from "./file-opening.js";

function cachedTarget(checks, target) {
  const key = JSON.stringify([target.project, target.path]);
  if (!checks.has(key)) checks.set(key, fileTarget(target).catch(() => null));
  return checks.get(key);
}

/** Resolve local Markdown destinations within a project, without URL host semantics. */
export function localLinkPath(destination, base = "") {
  const shorthand = /^file:\/\//i.test(destination);
  let path;
  try { path = decodeURIComponent(shorthand ? destination.slice(7) : destination.split(/[?#]/, 1)[0]); } catch { return null; }
  if (!path || /^[\\/]/.test(path) || /[:\\\x00-\x1f]/.test(path)) return null;
  const parts = shorthand ? [] : base.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { if (!parts.length) return null; parts.pop(); }
    else parts.push(part);
  }
  return parts.join("/") || null;
}

/** Enable existing local targets: preview supported files, otherwise reveal on the host.
 * Checks (including failures) share the optional caller-owned streaming cache.
 * Without it, checks are deduplicated only within this invocation.
 * Inputs are not mutated; missing targets stay inert.
 * @param {HTMLElement} root Rendered Markdown container.
 * @param {{project?: string, base?: string, checks?: Map}} options Project, source path and optional streaming cache.
 * @returns {Promise<void>} Resolves after binding eligible links; lookup failures stay inert.
 */
export async function resolveLocalLinks(root, { project = "", base = "", checks = new Map() } = {}) {
  await Promise.all(Array.from(root.querySelectorAll("a[data-local-file]"), async (link) => {
    const path = localLinkPath(link.dataset.localFile, base);
    if (!path) return;
    const target = { project, path };
    try {
      const metadata = await cachedTarget(checks, target);
      if (metadata) bindFileLink(link, target, metadata);
    } catch { /* Missing or inaccessible files stay inert. */ }
  }));
}

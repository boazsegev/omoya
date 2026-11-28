import { conversationResources, resourceSearchSource } from "../../logic/conversation-resources.js";
import { el, button } from "../../dom.js";
import { fileUrl, fileTarget, openFile } from "../../../file-opening.js";

const mounted = new WeakMap();

/** Patch only changed resource sets; retain focus, search and scroll during streaming.
 * @param {HTMLElement} container Sidebar content container.
 * @param {"links"|"media"} mode Resource view.
 * @param {object} state Client state, borrowed only for this render.
 * @returns {void}
 */
export function mountResources(container, mode, state) {
  const project = state.projects.find((item) => item.path === state.agent?.project)?.name ?? "";
  const resources = conversationResources(state.blocks, { root: state.agent?.project ?? "" })[mode];
  const identity = JSON.stringify([state.agent?.project, state.agent?.id, state.agent?.session]);
  const signature = JSON.stringify([mode, identity, project, resources]);
  let view = mounted.get(container);
  if (!view || view.root.parentElement !== container || view.mode !== mode || view.identity !== identity) {
    const root = el("section", "sidebar-section conversation-resources");
    const heading = el("div", "section-head");
    heading.append(el("h1", null, mode === "links" ? "Links" : "Media"));
    const search = el("input", "session-search");
    search.type = "search";
    search.placeholder = mode === "links" ? "Search links and message text" : "Search images and message text";
    search.setAttribute("aria-label", search.placeholder);
    const list = el("ul", "resource-list");
    const hint = el("p", "muted empty-row", "From this conversation, including resources preserved during compaction.");
    root.append(heading, hint, search, list);
    container.replaceChildren(root);
    view = { root, mode, identity, search, list, signature: null, resources: [], state, project };
    mounted.set(container, view);
    search.addEventListener("input", () => renderEntries(view));
  }
  view.state = state;
  view.project = project;
  if (view.signature === signature) return;
  view.signature = signature;
  view.resources = resources;
  renderEntries(view);
}

function renderEntries(view) {
  const query = view.search.value.trim().toLowerCase();
  const entries = view.resources.flatMap((item) => {
    const source = resourceSearchSource(item, query);
    return source === null ? [] : [{ item, source }];
  });
  view.list.replaceChildren();
  for (const { item, source } of entries) {
    const row = el("li", "resource-row");
    const target = { project: view.project, path: item.destination };
    const link = el(item.unavailable ? "span" : "a", "resource-link");
    link.textContent = item.label;
    link.title = item.destination;
    if (item.local) {
      link.href = fileUrl("page", target).href;
      link.addEventListener("click", async (event) => {
        event.preventDefault();
        const popup = window.open("about:blank", "_blank");
        if (popup) popup.opener = null;
        try {
          const metadata = await fileTarget(target);
          if (metadata.kind && popup) popup.location.replace(fileUrl("page", target).href);
          else if (metadata.kind) feedback.textContent = "Allow pop-ups to preview this file.";
          else { popup?.close(); await openFile(target, metadata); if (!metadata.revealSupported) feedback.textContent = "This file cannot be previewed on this host."; }
        } catch { popup?.close(); feedback.textContent = "File unavailable. Check Files for its current location."; }
      });
    } else if (!item.unavailable) link.href = item.destination;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    row.append(link, el("small", "resource-destination muted", item.destination));
    const feedback = el("span", "resource-feedback");
    feedback.setAttribute("role", "status");
    if (view.mode === "media") {
      // Do not contact external image hosts until the user explicitly requests it.
      const remote = !item.local && /^https?:/i.test(item.destination);
      const preview = button("sidebar-link", remote ? "Open image ↗" : "Show image", () => {
        if (remote) { window.open(item.destination, "_blank", "noopener,noreferrer"); return; }
        preview.disabled = true;
        const image = el("img", "resource-image");
        image.alt = item.label;
        image.loading = "lazy";
        image.referrerPolicy = "no-referrer";
        image.addEventListener("error", () => { feedback.textContent = "Image unavailable. Open the link or retry."; image.remove(); preview.disabled = false; });
        image.src = item.local ? fileUrl("image", target).href : item.destination;
        row.append(image);
      });
      row.append(preview);
    }
    row.append(button("sidebar-link", `Go to message${item.sources.length > 1 ? ` · ${item.sources.length} references` : ""}`, () => {
      const node = view.state.nodes[source];
      node?.scrollIntoView({ block: "center", behavior: "instant" });
      node?.focus({ preventScroll: true });
      if (!matchMedia("(min-width: 64rem)").matches) document.querySelector(".sidebar-close")?.click();
    }), feedback);
    view.list.append(row);
  }
  if (!entries.length) view.list.append(el("li", "muted empty-row", query ? "No matches" : view.mode === "media" ? "No images in this conversation yet" : "No links in this conversation yet"));
}

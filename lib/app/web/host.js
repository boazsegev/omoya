/** HTTP host: bind, route, validate origins, serve assets. */
import { hostAllowed, loopbackHost, loopbackPeer } from "./hosts.js";
import { projectFiles } from "./project-files.js";
import { mermaidAsset } from "./mermaid-assets.js";
import { errorLog } from "../../unprotected.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
export const MAX_WS_PAYLOAD_LENGTH = 2 * 1024 * 1024;

// Client files under ./public are served by path; the pattern admits no "..",
// hidden files or other extensions. A few modules the SPA shares with sibling
// App areas are served from their owning folder (one source of truth with the TUI).
const shared = {
  "/markdown/diagram.js": "../../markdown/diagram.js",
  "/markdown/browser.js": "../../markdown/browser.js",
  "/markdown/math.js": "../../markdown/math.js",
  "/markdown/inline.js": "../../markdown/inline.js",
  // The Markdown display sanitizer, so web and terminal sanitize identically.
  "/text-safe.js": "../../markdown/text-safe.js",
  // Presentation text shared with the TUI (tool summaries, durations, quotas).
  "/format.js": "../../shared/format.js",
  "/code-tokenizer.js": "../../tui/code-highlight.js",
};
const types = { js: "application/javascript; charset=utf-8", css: "text/css; charset=utf-8", html: "text/html; charset=utf-8", svg: "image/svg+xml" };
/** @returns {[string, string]|null} public-relative file and content type for a request path. */
function assetFor(pathname) {
  const path = pathname === "/" ? "/index.html" : pathname;
  const match = /^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(js|css|html|svg)$/i.exec(path);
  return match ? [shared[path] ?? path.slice(1), types[match[1].toLowerCase()]] : null;
}
/** Contain a socket handler: a failure is logged and shown to that browser; Bun would end the process. */
const socketGuard = (name, handler) => async (ws, data) => {
  try { await handler(ws, data); }
  catch (error) {
    errorLog(`web socket ${name}`, error);
    if (name === "close") return;
    try { ws.send(JSON.stringify({ type: "error", message: `${error?.message ?? error} (reload the page to reconnect)` })); } catch { /* already gone */ }
  }
};
const publicUrl = new URL("./public/", import.meta.url);

/** Snapshot permitted static files once before binding. Restart the host to pick up edits.
 * @param {(path: string) => string} [readStaticFile] - File reader (defaults to synchronous UTF-8 reads).
 * @returns {Map<string, string>} Immutable-by-convention response bodies, keyed by request path.
 * @throws {Error} Propagates file-read errors at startup; inputs are not mutated or retained.
 */
export function staticAssets(readStaticFile = (path) => readFileSync(path, "utf8")) {
  const assets = new Map();
  const paths = [...new Bun.Glob("**/*").scanSync({ cwd: fileURLToPath(publicUrl), onlyFiles: true })];
  for (const path of paths) {
    const route = `/${path}`;
    if (!assetFor(route) || route === "/themes.css" || shared[route]) continue;
    assets.set(route, readStaticFile(fileURLToPath(new URL(path, publicUrl))));
  }
  for (const [route, path] of Object.entries(shared)) {
    assets.set(route, readStaticFile(fileURLToPath(new URL(path, publicUrl))));
  }
  return assets;
}

const headers = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' https: http:; connect-src 'self' ws: wss:; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};
// Inline images: capability key, message, block, content version. Bytes are
// immutable per URL; the sandbox CSP keeps an opened SVG script-free and
// CORP refuses embedding by other sites.
const MEDIA_PATH = /^\/media\/([0-9a-f]{48})\/(\d{1,9})\/(\d{1,9})\/([0-9a-f]{1,16})$/;
const mediaHeaders = {
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "private, max-age=86400, immutable",
};

/** Decode one URL path segment; malformed escapes and encoded slashes stay as written (segment counts never change). */
const segment = (text) => { try { const decoded = decodeURIComponent(text); return decoded.includes("/") ? text : decoded; } catch { return text; } };
/** A path with every segment decoded (`/group%3Ax/` and `/group:x/` compare equal). */
const decodedPath = (path) => path.split("/").map(segment).join("/");

/**
 * Resolve the view a request path addresses: a project (longest matching URL
 * prefix), else a served group (`/group:<group>`), else the all-projects view.
 * @param {object} registry - Server registry (`list()`, `entries`, `members(group)`).
 * @param {string} pathname - Request path.
 * @returns {{prefix: string, workspace: object|null, group?: string}|null} the raw path prefix
 *   ("" for the root), the project's workspace (null: multi-project view), and the group; null for a group no served project belongs to.
 */
export function viewRoute(registry, pathname) {
  const decoded = decodedPath(pathname);
  // The registry's live URL lookup avoids list(): that public snapshot also
  // calculates names, models and pins and sorts them on every asset request.
  const projects = registry.url ? registry.entries.map((entry) => ({ path: entry.path, url: registry.url(entry.path), workspace: entry.workspace }))
    : registry.list().map((item) => ({ ...item, workspace: registry.entries.find((entry) => entry.path === item.path)?.workspace }));
  let project;
  let longest = -1;
  for (const item of projects) {
    if (!item.url) continue;
    const prefix = decodedPath(item.url.slice(0, -1));
    if (prefix.length > longest && (decoded === prefix || decoded.startsWith(`${prefix}/`))) {
      project = { ...item, prefix };
      longest = prefix.length;
    }
  }
  // Raw prefix: as many raw segments as the decoded prefix has.
  const rawPrefix = (decodedPrefix) => pathname.split("/").slice(0, decodedPrefix.split("/").length).join("/");
  if (project) return { prefix: rawPrefix(project.prefix), workspace: project.workspace };
  const first = pathname.split("/")[1] ?? "";
  const match = /^group:(.+)$/s.exec(segment(first));
  if (!match) return { prefix: "", workspace: null };
  if (!registry.members(match[1]).length) return null;
  return { prefix: `/${first}`, workspace: null, group: match[1] };
}

export function startWebHost(registry, state = {}) {
  const host = state.host ?? "127.0.0.1";
  const assets = staticAssets();
  let server;
  let port = Number(state.port ?? 9900);
  for (;;) {
    try {
      server = Bun.serve({
    hostname: host,
    port,
    /** Serve WebSocket upgrades, uploads, and public static assets.
     * @param {Request} request - Incoming HTTP request.
     * @param {object} bunServer - Bun server used for WebSocket upgrades.
     * @returns {Promise<Response|undefined>} HTTP response, or undefined after a successful upgrade.
     * @throws {Error} Asset-read failures propagate to Bun's request handler.
     */
    fetch: async (request, bunServer) => {
      const url = new URL(request.url);
      // DNS rebinding: refuse every request addressed to a foreign name.
      if (!hostAllowed(url, bunServer.port, host)) return new Response("forbidden", { status: 403, headers });
      const origin = `http://${url.host}`;
      // Registered project prefixes serve one project; `/group:<group>/` a group's
      // projects (a project URL wins); every other path is the all-projects view.
      // Multi-project views' sockets, uploads, and media are routed by the registry.
      const route = viewRoute(registry, url.pathname);
      if (!route) return new Response("unknown group", { status: 404, headers });
      const { prefix, workspace, group } = route;
      if (prefix && url.pathname === prefix) return new Response(null, { status: 301, headers: { ...headers, Location: `${prefix}/${url.search}` } });
      const pathname = url.pathname.slice(prefix.length);
      if (pathname === "/ws") {
        if (request.headers.get("origin") !== origin) return new Response("forbidden", { status: 403 });
        // `resume`: a saved session to view first (`?resume=<id>`, set when another view sends the browser here).
        const resume = url.searchParams.get("resume") || undefined;
        return bunServer.upgrade(request, { data: { workspace, multi: !workspace, group, resume, local: loopbackPeer(bunServer.requestIP(request)) && loopbackHost(url) } }) ? undefined : new Response("upgrade failed", { status: 400 });
      }
      if (pathname === "/files" || pathname.startsWith("/files/")) {
        const action = pathname === "/files" ? "list" : pathname.slice(7);
        const method = ["list", "markdown", "preview", "theme", "target", "image", "html"].includes(action) ? "GET" : "POST";
        if (!["list", "markdown", "preview", "theme", "target", "image", "html", "upload", "mkdir", "reveal", "match"].includes(action) || request.method !== method) return new Response("not found", { status: 404, headers });
        if (request.method === "POST" && request.headers.get("origin") !== origin) return new Response("forbidden", { status: 403, headers });
        if (Number(request.headers.get("content-length") ?? 0) > 11 * 1024 * 1024) return new Response("Upload exceeds 10 MB", { status: 413, headers });
        const entry = registry.entries.find((item) => workspace ? item.workspace === workspace : item.env.name === url.searchParams.get("project") && (group === undefined || registry.members(group).includes(item)));
        if (!entry) return new Response("unknown project", { status: 404, headers });
        try {
          const response = action === "theme" ? Response.json(entry.workspace.themePrefs()) : await projectFiles(request, entry.path, action, url, entry.env.agents().find((agent) => agent.name === url.searchParams.get("agent")));
          for (const [name, value] of Object.entries(headers)) if (!response.headers.has(name)) response.headers.set(name, value);
          response.headers.set("Cache-Control", "no-store");
          return response;
        } catch (error) { return Response.json({ error: error?.message ?? "File operation failed" }, { status: 400, headers: { ...headers, "Cache-Control": "no-store" } }); }
      }
      if (pathname === "/upload") {
        if (request.method !== "POST" || request.headers.get("origin") !== origin) return new Response("forbidden", { status: 403, headers });
        try {
          const key = request.headers.get("x-omoya-upload");
          const form = await request.formData();
          const file = form.get("file");
          const upload = (workspace ?? registry).upload(key, file);
          return Response.json(upload, { headers });
        } catch (error) { return Response.json({ error: error?.message ?? "upload failed" }, { status: 400, headers }); }
      }
      const mediaPath = MEDIA_PATH.exec(pathname);
      if (mediaPath && request.method === "GET") {
        const image = (workspace ?? registry).media(mediaPath[1], Number(mediaPath[2]), Number(mediaPath[3]), mediaPath[4]);
        return image ? new Response(image.bytes, { headers: { ...mediaHeaders, "Content-Type": image.mime } }) : new Response("not found", { status: 404, headers });
      }
      if (pathname === "/optional-mermaid.js" && request.method === "GET") {
        const selected = registry.entries.filter((entry) => workspace ? entry.workspace === workspace
          : (!url.searchParams.has("project") || entry.env.name === url.searchParams.get("project")) && (group === undefined || registry.members(group).includes(entry)));
        const script = await mermaidAsset(selected.map((entry) => entry.path));
        return new Response(script ?? "Optional Mermaid is not installed", { status: script === null ? 404 : 200,
          // The sandboxed renderer has an opaque origin. Only this public, bundled
          // module needs CORS; the app keeps its strict same-origin policy.
          headers: { ...headers, "Content-Type": "application/javascript; charset=utf-8", "Access-Control-Allow-Origin": "*" } });
      }
      const asset = assetFor(pathname);
      if (!asset || request.method !== "GET") return new Response("not found", { status: 404, headers });
      if (pathname === "/themes.css") return new Response((workspace ?? registry.entries.find((entry) => entry.env.name === url.searchParams.get("project") && (group === undefined || registry.members(group).includes(entry)))?.workspace ?? registry.entries[0].workspace).themeCss(), { headers: { ...headers, "Content-Type": asset[1] } });
      const text = assets.get(pathname === "/" ? "/index.html" : pathname);
      if (text === undefined) return new Response("not found", { status: 404, headers });
      const assetHeaders = { ...headers, "Content-Type": asset[1] };
      // A real HTTP document avoids srcdoc's inherited app CSP. Mermaid alone
      // needs inline SVG styles; scripts remain local and the origin stays opaque.
      if (pathname === "/mermaid-frame.html") assetHeaders["Content-Security-Policy"] = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts";
      if (pathname === "/markdown-preview.html") assetHeaders["Content-Security-Policy"] += "; script-src 'self' https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.1/highlight.min.js";
      return new Response(text, { headers: assetHeaders });
    },
    websocket: {
      maxPayloadLength: MAX_WS_PAYLOAD_LENGTH,
      open: socketGuard("open", (ws) => ws.data.multi ? registry.open(ws) : ws.data.workspace.open(ws, { resume: ws.data.resume })),
      // A multi-project socket has no workspace until its open completes.
      message: socketGuard("message", (ws, data) => ws.data.workspace?.message(ws, data)),
      close: socketGuard("close", (ws) => ws.data.workspace?.close(ws)),
    },
  });
      break;
    } catch (error) {
      if (error?.code !== "EADDRINUSE" || port >= 9999) throw error;
      port++;
    }
  }

  const url = `http://${host}:${server.port}/`;
  let resolveDone;
  // Capture the resolver used by stop() to signal server completion.
  const done = new Promise((resolve) => { resolveDone = resolve; });
  let stopPromise;
  /** Stop the server, dispose bridges and every registered agent, and settle `done` after teardown. Repeated callers await the same outcome. */
  const stop = () => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      const failures = [];
      try { server.stop(true); } catch (error) { failures.push(error); }
      for (const { workspace } of registry.entries) try { workspace.stop(); } catch (error) { failures.push(error); }
      const agents = registry.entries.flatMap(({ env }) => env.agents());
      for (const result of await Promise.allSettled(agents.map((agent) => Promise.resolve().then(() => agent.close())))) if (result.status === "rejected") failures.push(result.reason);
      for (const result of await Promise.allSettled(registry.entries.filter(({ owned }) => owned).map(({ env }) => env.close()))) if (result.status === "rejected") failures.push(result.reason);
      resolveDone();
      if (failures.length) throw new AggregateError(failures, "web host cleanup failed");
    })();
    return stopPromise;
  };
  return { server, host, port: server.port, url, stop, done };
}

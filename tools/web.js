/** Conventional web tools: legacy inline GET uses provider/MCP routing;
 *  exact saved/raw responses and custom HTTP requests use the package client. */
import { extname } from "node:path";
import Env from "../lib/env.js";
const { webFetchRequiresPackage, webFetchReadOnly, webFetchMethod, webFetchSafeMethod } = Env;
import { toolRevision, WEB_LIMIT_DEFAULTS, WEB_THROTTLE_DEFAULTS } from "../lib/tool-runtime.js";

const revision = toolRevision();
const { packageSearch } = await import(`./web/search/index.js?now=${revision}`);
const { initializeReadability, packageFetch } = await import(`./web/fetch/index.js?now=${revision}`);

const { webBudgetMs } = await import(`./web/shared.js?now=${revision}`);
const { localFetchPath } = await import(`./web/fetch/local.js?now=${revision}`);
const { saveTarget, savePayload } = await import(`./write/save.js?now=${revision}`);
const MCP_TIMEOUT = 15_000;

function normalizeSearch(args = {}) {
  if (typeof args.query !== "string" || args.query.trim() === "") {
    throw new TypeError("web-search: query must be a non-empty string");
  }
  const raw = args.limit ?? 40;
  if (!Number.isFinite(raw) || !Number.isInteger(raw)) {
    throw new TypeError("web-search: limit must be a finite integer");
  }
  const absolute = Math.abs(raw);
  return { query: args.query.trim(), limit: absolute === 0 ? 40 : Math.min(absolute, 40), wasClamped: absolute > 40 };
}

function normalizeFetch(args = {}) {
  if (typeof args.url !== "string" || args.url.trim() === "") {
    throw new TypeError("web-fetch: url must be a non-empty string");
  }
  if (localFetchPath(args.url.trim()) !== undefined && (args.method !== undefined || args.headers !== undefined || args.body !== undefined)) throw new TypeError("web-fetch: local files do not accept HTTP method, headers, or body");
  const method = webFetchMethod(args.method);
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(method)) throw new TypeError("web-fetch: method must be GET, HEAD, POST, PUT, PATCH, DELETE, or OPTIONS");
  if (args.body !== undefined && typeof args.body !== "string") throw new TypeError("web-fetch: body must be a string");
  if (args.body !== undefined && ["GET", "HEAD"].includes(method)) throw new TypeError("web-fetch: GET and HEAD cannot have a body");
  if (args.raw !== undefined && typeof args.raw !== "boolean") throw new TypeError("web-fetch: raw must be a boolean");
  const headers = {};
  if (args.headers !== undefined) {
    if (!args.headers || typeof args.headers !== "object" || Array.isArray(args.headers) || ![Object.prototype, null].includes(Object.getPrototypeOf(args.headers))) throw new TypeError("web-fetch: headers must be an object with string values");
    for (const [name, value] of Object.entries(args.headers)) {
      if (typeof value !== "string") throw new TypeError("web-fetch: headers must be an object with string values");
      try { new Headers({ [name]: value }); } catch { throw new TypeError("web-fetch: invalid HTTP header name or value"); }
      Object.defineProperty(headers, name.toLowerCase(), { value, enumerable: true, configurable: true, writable: true });
    }
  }
  const http = { method, headers, body: args.body, raw: args.raw ?? false, direct: webFetchRequiresPackage(args), customHttp: method !== "GET" || args.headers !== undefined || args.body !== undefined };
  if (localFetchPath(args.url.trim()) !== undefined) {
    if (args.refresh !== undefined && typeof args.refresh !== "boolean") throw new TypeError("web-fetch: refresh must be a boolean");
    return { url: args.url.trim(), raw: http.raw, direct: true };
  }
  let url;
  try { url = new URL(args.url.trim()); } catch { throw new TypeError("web-fetch: url must be a valid HTTP(S) URL"); }
  const authority = args.url.trim().slice(args.url.trim().indexOf(":") + 1).replace(/^[\\/]+/, "").split(/[\\/?#]/, 1)[0];
  if (!['http:', 'https:'].includes(url.protocol) || authority.includes("@") || url.username !== "" || url.password !== "") {
    throw new TypeError("web-fetch: url must be HTTP(S) and contain no credentials");
  }
  if (args.refresh !== undefined && typeof args.refresh !== "boolean") {
    throw new TypeError("web-fetch: refresh must be a boolean");
  }
  return { url: url.href, ...http, ...(args.refresh ? { refresh: true } : {}) };
}

function deadlineSignal(parent, duration) {
  const controller = new AbortController();
  const abort = () => controller.abort(new Error("web request cancelled"));
  if (parent?.aborted) abort();
  else parent?.addEventListener?.("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error(`web request timed out after ${duration}ms`)), Math.max(0, duration));
  timer.unref?.();
  return {
    signal: controller.signal,
    deadline: Date.now() + duration,
    close: () => {
      clearTimeout(timer);
      parent?.removeEventListener?.("abort", abort);
    },
  };
}

/** Race an uncooperative backend against the dispatch deadline. */
function awaitWithinSignal(work, signal) {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error("web request cancelled"));
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("web request cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function cleanMcpDetail(value, env) {
  let text = String(value ?? "MCP failure").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ");
  for (const token of configuredTokens(env?.settings?.web)) {
    if (token !== "") text = text.split(token).join("[REDACTED]");
  }
  text = text.replace(/\s+/g, " ").trim();
  return [...text].length > 1000 ? `${[...text].slice(0, 999).join("")}…` : text;
}

function configuredTokens(web) {
  const values = [];
  const add = (item) => { if (typeof item?.token?.value === "string") values.push(item.token.value); };
  for (const item of web?.search?.backends ?? []) add(item);
  for (const item of web?.search?.engines ?? []) add(item);
  return values;
}

function debugEnabled(context) {
  const value = context?.env?.settings?.web?.debug;
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new TypeError("web.debug must be a boolean");
  return value;
}

function withCodePath(content, path, isDebug) {
  return isDebug ? `HTTP: ${path}\n\n${content}` : content;
}

/**
 * The dispatch-level access-point label, uniform across web-search and
 * web-fetch so debug output always names where the data came from: `mcp`
 * (a configured MCP server tool) or `local` (the bundled package backend —
 * the fallback). Every debug response starts with one of these; the package
 * backends' own internal HTTP access point (SearXNG/engine detail) is
 * appended after, not relied on for the headline.
 */
const ACCESS_LOCAL = "local";

async function dispatch(kind, args, context, packageBackend) {
  const isDebug = debugEnabled(context);
  const total = deadlineSignal(context?.signal, webBudgetMs(context));
  let mcpError;
  try {
    const mapping = context?.env?.settings?.web?.mcp;
    const remoteTool = kind === "search" ? mapping?.searchTool : mapping?.fetchTool;
    const shortcut = typeof mapping?.server === "string" ? `mcp-${mapping.server}` : undefined;
    if (!args.url?.toLowerCase().startsWith("file://") && mapping?.shadow === true && remoteTool && (await context?.agent?.toolCallable?.(shortcut)) !== false) {
      // `refresh` only steers the local cache; remote tools never receive it.
      const { refresh: _refresh, offset: _offset, limit: _limit, ...remoteArgs } = args;
      try {
        // A stalled remote tool must not consume the local backend's entire deadline.
        const remaining = Math.max(1, total.deadline - Date.now());
        const remote = deadlineSignal(total.signal, Math.min(MCP_TIMEOUT, Math.max(1, Math.floor(remaining / 2))));
        try {
          const content = await awaitWithinSignal(context.env.toolCall("mcp", { action: "call", server: mapping.server, tool: remoteTool, arguments: remoteArgs, timeout: Math.min(MCP_TIMEOUT, remote.deadline - Date.now()) }, { ...context, signal: remote.signal }), remote.signal);
          if (typeof content !== "string" || content.trim() === "") throw new Error("MCP web result is empty");
          const offset = args.offset ?? 0;
          const limit = args.limit ?? 50_000;
          const chars = Array.from(content);
          const page = kind === "fetch" && !packageBackend.complete ? chars.slice(offset, offset + limit).join("") : content;
          const next = offset + limit < chars.length && kind === "fetch" && !packageBackend.complete ? `\n\nNext: call web-fetch with the same url and offset: ${offset + limit}` : "";
          return withCodePath(page + next, `mcp (${mapping.server}/${remoteTool})`, isDebug);
        } finally {
          remote.close();
        }
      } catch (error) {
        if (total.signal.aborted) throw total.signal.reason;
        mcpError = cleanMcpDetail(error?.mcpDetail ?? error?.message ?? error, context?.env);
      }
    }
    // Uniform access-point label for the local/package fallback. web-search's
    // backend owns an internal HTTP access point line (SearXNG/engine), so it merges the
    // label via accessLabel; web-fetch has none, so it takes a plain prefix.
    const content = await awaitWithinSignal(packageBackend(args, { ...context, signal: total.signal, deadline: total.deadline, accessLabel: isDebug ? ACCESS_LOCAL : undefined }), total.signal);
    if (total.signal.aborted) throw total.signal.reason;
    const labelled = kind === "fetch" ? withCodePath(content, ACCESS_LOCAL, isDebug) : content;
    return mcpError ? `${labelled}\n\nMCP tool was skipped due to the following MCP reported error: ${mcpError}` : labelled;
  } finally {
    total.close();
  }
}

export async function webSearch(args, context) {
  return dispatch("search", normalizeSearch(args), context, packageSearch);
}

function htmlTarget(path) {
  const extension = extname(path);
  const stem = (extension ? path.slice(0, -extension.length) : path).replace(/(?:\.(?:html?|xhtml))+$/i, "");
  return `${stem}.md`;
}

export async function webFetch(args, context) {
  const normalized = normalizeFetch(args);
  const total = deadlineSignal(context?.signal, webBudgetMs(context));
  context = { ...context, signal: total.signal, deadline: total.deadline };
  try {
    if (!webFetchSafeMethod(normalized.method) && (context?.safe === true || context?.agent?.can?.write === false)) throw new Error("web-fetch: mutating HTTP methods require write permission");
    for (const [key, min, max] of [["offset", 0, Number.MAX_SAFE_INTEGER], ["limit", 1, 50_000]]) {
      if (args[key] !== undefined) {
        if (!Number.isSafeInteger(args[key]) || args[key] < min || args[key] > max) throw new TypeError(`web-fetch: ${key} must be an integer from ${min} through ${max}`);
        normalized[key] = args[key];
      }
    }
    const rawTarget = args?.target;
    let target;
    if (rawTarget !== undefined && rawTarget !== null && rawTarget !== false && rawTarget !== "") {
      if (typeof rawTarget !== "string") throw new TypeError("web-fetch: target must be a relative filename path. Default: none");
      const path = rawTarget.trim();
      if (path !== "" && path.toLowerCase() !== "none") {
        if (/^(?:[/\\]|[A-Za-z]:)/.test(path)) throw new TypeError("web-fetch: target must be a relative filename path");
        if (context?.agent?.can?.write === false) throw new Error("web-fetch: saving requires write permission");
        target = await saveTarget(path, context);
      }
    }
    if (target || normalized.direct) {
      const directContext = context;
      const output = await awaitWithinSignal(packageFetch(normalized, directContext, { complete: Boolean(target), artifact: Boolean(target) }), total.signal);
      if (!target) return output;
      const destination = output.converted ? await saveTarget(htmlTarget(target.path), directContext) : target;
      await awaitWithinSignal(savePayload(destination, { payload: Buffer.from(output.payload), binary: !output.converted }, directContext), total.signal);
      return { status: output.status, headers: output.headers, path: destination.path, bytes: output.payload.byteLength };
    }
    const { method: _method, headers: _headers, body: _body, raw: _raw, direct: _direct, customHttp: _customHttp, ...legacy } = normalized;
    return await dispatch("fetch", legacy, context, packageFetch);
  } catch (error) {
    if (total.signal.aborted) throw new Error("web-fetch request cancelled or deadline exhausted");
    if (error?.message?.startsWith("path traversal refused:")) throw new Error("web-fetch path or content policy refused the operation; use a contained relative target and remove outside references");
    const sensitive = [...Object.values(normalized.headers ?? {}), normalized.body].filter((value) => typeof value === "string" && value !== "");
    let message = error?.message ?? "web-fetch request failed";
    for (const secret of sensitive) message = message.split(secret).join("[REDACTED]");
    throw Object.assign(new Error(message), error?.code ? { code: error.code } : {});
  } finally { total.close(); }
}

/** This tool's own contribution to env.settingsSchema() — the web
 *  namespace shared by the conventional web-search/web-fetch tools:
 *  `debug` prefixes the taken HTTP access point, `search` holds
 *  backend/engine config, `mcp` the server mapping, and `readability`
 *  the fetch converter toggle. (A provider's own web tool is opted out
 *  through the core `providers.tools` setting.) */
export function settingsSchema() {
  return {
    web: {
      default: { limit: WEB_LIMIT_DEFAULTS, throttle: WEB_THROTTLE_DEFAULTS },
      description:
        "Web tools: debug (show the taken HTTP access point), search {backends, engines, " +
        "cache}, fetch {timeout, cacheSeconds, ...}, limit {calls:8, windowMs:40000} " +
        "shared by package fetch/search; throttle {startAt:0.2, step:0.05, stepMs:1000}: " +
        "success pauses capped at half the actual remaining tools.timeout; parallel pauses overlap. " +
        "Full burst waits only below half the remaining deadline, otherwise busy. " +
        "Dispatch respects Agent deadlines or tools.timeout/tools.timeoutLimit defaults. mcp {server, searchTool, fetchTool, " +
        "shadow}, readability.",
    },
  };
}

export function toolDescription(env) {
  const readability = env?.settings?.web?.readability;
  if (readability !== false) initializeReadability();
  return {
    "web-search": {
      fn: webSearch,
      safe: true,
      trusted: true,
      description: "Search the internet for relevant pages. Use a focused query and limit the number of results; use web-fetch to read a result's full page.",
      inputSchema: { type: "object", properties: {
        query: { type: "string", description: "Search query, including any engine syntax" },
        limit: { type: "integer", minimum: 1, maximum: 40, default: 40, description: "Maximum number of results to return (1–40)." },
      }, required: ["query"] },
    },
    "web-fetch": {
      fn: webFetch,
      readOnly: webFetchReadOnly,
      safe: true,
      trusted: true,
      description: "Read one HTTP(S) URL or agent-relative file:// path; GET by default. Inline results keep provenance and pagination; raw returns unconverted source. With target, save the full response: only HTML/XHTML converts to Markdown unless raw; all other types preserve exact bytes. Saving returns {status, headers, path, bytes}. Mutating methods require write permission; never automatically replay custom requests.",
      inputSchema: { type: "object", properties: {
        url: { type: "string", description: "HTTP(S) URL without credentials, or file://<agent-relative-path>." },
        method: { type: "string", enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"], default: "GET", description: "HTTP method; local files reject HTTP options." },
        headers: { type: "object", additionalProperties: { type: "string" }, default: {}, description: "Additional HTTP request headers. Requests with custom headers bypass the cache." },
        body: { type: "string", description: "HTTP request body; forbidden for GET and HEAD." },
        raw: { type: "boolean", default: false, description: "Leave HTML unconverted. With target, save original bytes at the exact filename." },
        offset: { type: "integer", minimum: 0, description: "Unicode character offset, starting at 0. Ignored with target." },
        limit: { type: "integer", minimum: 1, maximum: 50000, description: "Characters per page (default 50000). Ignored with target." },
        refresh: { type: "boolean", default: false, description: "Bypass the recent-fetch cache and fetch the page again." },
        target: { type: "string", description: "Relative filename for the full response, without provenance. HTML/XHTML converts and normalizes to .md unless raw; all other bytes and filenames stay unchanged. Default: none." },
      }, required: ["url"], additionalProperties: false },
    },
  };
}

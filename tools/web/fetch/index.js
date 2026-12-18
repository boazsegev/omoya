import { homedir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { BROWSER_HEADERS, fetchWithConnectTimeout, webRateSettings, webBudgetMs, __resetWebRateForTests, rateEnter } from "../shared.js";

import { localFetchPath, readLocalFetch } from "./local.js";
import { decodeText } from "./encoding.js";
import { MIME_BY_EXTENSION } from "../../../lib/context/mime.js";
import Env from "../../../lib/env.js";
const { webFetchMethod, webFetchSafeMethod } = Env;

const DEFAULT_LIMITS = Object.freeze({
  timeout: 20_000,
  connectTimeout: 3_000,
  maxRedirects: 8,
  maxBytes: 5_000_000,
  maxCharacters: 50_000,
  cacheSeconds: 600,
  cacheMaxEntries: 64,
});

const HARD_LIMITS = Object.freeze({
  timeout: 20_000,
  connectTimeout: 3_000,
  maxRedirects: 8,
  maxBytes: 5_000_000,
  maxCharacters: 50_000,
  cacheSeconds: 3_600,
  cacheMaxEntries: 256,
});

const JSON_TYPES = new Set(["application/json", "application/ld+json", "text/json"]);
const TEXT_TYPES = new Set(["text/plain", "text/markdown", "text/csv", "application/xml", "text/xml"]);
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const MIN_CHALLENGE_MARKDOWN_CHARACTERS = 500;
const CHALLENGE_CONTENT_WARNING = "Warning: The response matched a possible anti-bot or challenge page. The extracted Markdown is substantial enough to return, but may be incomplete or access-restricted.";
const CACHE = new Map();
let readabilityProbe;
const packageErrors = new WeakSet();

/** Start the one-time optional dependency probe during tool loading. */
export function initializeReadability(isEnabled = true, options = {}) {
  if (isEnabled && !readabilityProbe) {
    readabilityProbe = probeReadability(options.importModule ?? importModuleDefault);
  }
  return readabilityProbe;
}

export function __resetPackageFetchForTests() {
  CACHE.clear();
  __resetWebRateForTests();
  readabilityProbe = undefined;
}

/**
 * Fetches one HTTP(S) URL and returns a textual provenance envelope plus body.
 * @param {{url: string, refresh?: boolean, method?: string, headers?: object, body?: string, raw?: boolean, offset?: number, limit?: number, customHttp?: boolean}} args Normalized package args; custom HTTP requests bypass cache; raw has a separate cache identity.
 * @param {{signal?: AbortSignal, env?: {settings?: object}}} [context]
 * @param {{fetch?: Function, now?: Function, importModule?: Function, readability?: object|null, complete?: boolean, artifact?: boolean}} [options] complete ignores inline limits; artifact returns byte payload and response metadata without provenance.
 * @returns {Promise<string|object>} Inline envelope or private artifact result.
 */
export async function packageFetch(args, context = {}, options = {}) {
  const limits = readLimits(context.env?.settings?.web?.fetch, options.limits);
  if (options.complete) limits.maxBytes = Infinity;
  const page = { offset: options.complete ? 0 : (args.offset ?? 0), limit: options.complete ? Infinity : (args.limit ?? limits.maxCharacters) };
  if (localFetchPath(args?.url) !== undefined) {
    if (args.method !== undefined || args.headers !== undefined || args.body !== undefined) throw actionableError("web-fetch local files do not accept HTTP options", "input");
    const bytes = await readLocalFetch(args.url, context, limits.maxBytes);
    const extension = extname(localFetchPath(args.url)).toLowerCase();
    const mediaType = extension === ".xhtml" ? "application/xhtml+xml" : MIME_BY_EXTENSION[extension.slice(1)] ?? "application/octet-stream";
    // A virtual URL keeps relative links agent-relative without exposing host paths.
    const base = new URL(`file:///${localFetchPath(args.url).split("/").map(encodeURIComponent).join("/")}`);
    const renderOptions = { ...options, isReadabilityEnabled: readReadabilitySetting(context.env?.settings?.web) };
    if (options.artifact) return artifactResult(bytes, mediaType, mediaType, { status: null, headers: {} }, base, args, renderOptions);
    const rendered = await renderResponse({ text: decodeResponse(bytes, mediaType), mediaType }, base, args, renderOptions);
    return renderEnvelope(makeEntry(args.url, args.url, {}, rendered, options.now ?? (() => new Date())), page);
  }
  const clock = typeof options.now === "function" ? options.now : () => new Date();
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw actionableError("web-fetch package backend requires a fetch implementation", "configuration");
  }

  const requestUrl = validateUrl(args?.url, "url");
  const isReadabilityEnabled = readReadabilitySetting(context.env?.settings?.web);
  const cacheKey = `${args.raw ? "raw" : "rendered"}:${isReadabilityEnabled ? "readability" : "builtin"}:${requestUrl.href}`;
  const cacheable = !options.artifact && !args.customHttp && (args.method === undefined || args.method === "GET") && !args.body && (!args.headers || Object.keys(args.headers).length === 0);
  // The rate ledger counts the ATTEMPT (the network work), not cache hits;
  // successful calls pause per the shared graded throttle — never an error.
  // The remaining deadline bounds any capacity wait / pause to half of it.
  const budgetMs = webBudgetMs(context);
  const cached = !cacheable || args?.refresh === true ? undefined : readCache(cacheKey, clock, limits);
  if (cached) return renderEnvelope(cached, page);
  const rate = webRateSettings(context.env?.settings?.web);
  const leave = await rateEnter(rate, clock, context.signal, options.sleep, budgetMs, "web-fetch");
  let successful = false;
  try {
    if (isReadabilityEnabled) await resolveReadability(options);

    const signal = makeSignal(context.signal, limits.timeout);
    let response;
    try {
      const fetched = await fetchWithRedirects(requestUrl, fetchImpl, signal.signal, limits, args, options.artifact);
      response = fetched.response;
      if (options.artifact) {
        const bytes = await readBoundedBytes(fetched.response, Infinity, signal.signal);
        const contentType = fetched.response.headers?.get?.("content-type") ?? "";
        const result = await artifactResult(bytes, mediaTypeOf(contentType), contentType, fetched.response, fetched.finalUrl, args, { ...options, isReadabilityEnabled });
        successful = true;
        return result;
      }
      const body = await responseToBody(fetched.response, limits, signal.signal);
      const rendered = await renderResponse(body, fetched.finalUrl, args, { ...options, isReadabilityEnabled });
      const entry = makeEntry(requestUrl.href, fetched.finalUrl.href, fetched.response, rendered, clock);
      const output = renderEnvelope(entry, page);
      if (cacheable) writeCache(cacheKey, entry, fetched.response, clock, limits);
      successful = true;
      return output;
    } catch (error) {
      if (signal.signal.aborted) throw actionableError(isTimeoutError(signal.signal.reason) ? `web-fetch timed out after ${limits.timeout} ms` : "web-fetch cancelled", isTimeoutError(signal.signal.reason) ? "timeout" : "cancelled");
      if (packageErrors.has(error)) throw error;
      if (error?.code === "connect_timeout") throw actionableError("web-fetch could not connect within the connection timeout", "connect_timeout");
      if (isTimeoutError(error)) throw actionableError(`web-fetch timed out after ${limits.timeout} ms`, "timeout");
      throw actionableError("web-fetch request or response processing failed", "request");
    } finally {
      if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
      signal.dispose();
    }
  } finally {
    await leave(successful);
  }
}

function readReadabilitySetting(web = {}) {
  if (web?.readability === undefined) return true;
  if (typeof web.readability !== "boolean") {
    throw actionableError("web.readability must be a boolean", "configuration");
  }
  return web.readability;
}

function readLimits(settings = {}, overrides = {}) {
  const merged = { ...DEFAULT_LIMITS, ...settings, ...overrides };
  return {
    timeout: finiteInt("fetch.timeout", merged.timeout, 1, HARD_LIMITS.timeout),
    connectTimeout: finiteInt("fetch.connectTimeout", merged.connectTimeout, 0, HARD_LIMITS.connectTimeout),
    maxRedirects: finiteInt("fetch.maxRedirects", merged.maxRedirects, 0, HARD_LIMITS.maxRedirects),
    maxBytes: finiteInt("fetch.maxBytes", merged.maxBytes, 1, HARD_LIMITS.maxBytes),
    maxCharacters: finiteInt("fetch.maxCharacters", merged.maxCharacters, 1, HARD_LIMITS.maxCharacters),
    cacheSeconds: finiteInt("fetch.cacheSeconds", merged.cacheSeconds, 0, HARD_LIMITS.cacheSeconds),
    cacheMaxEntries: finiteInt("fetch.cacheMaxEntries", merged.cacheMaxEntries, 1, HARD_LIMITS.cacheMaxEntries),
  };
}

function finiteInt(name, value, min, max) {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) {
    throw actionableError(`${name} must be an integer from ${min} through ${max}`, "configuration");
  }
  return value;
}

function validateUrl(value, field) {
  if (typeof value !== "string" || value.trim() === "") {
    throw actionableError(`web-fetch ${field} must be a non-empty HTTP(S) URL`, "input");
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw actionableError(`web-fetch ${field} is not a valid URL`, "input");
  }
  validateHopUrl(parsed);
  return parsed;
}

function validateHopUrl(url) {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw actionableError("web-fetch only supports HTTP(S) URLs", "input");
  }
  if (url.username !== "" || url.password !== "") {
    throw actionableError("web-fetch URLs must not contain embedded credentials", "input");
  }
}

function clockTime(clock) {
  const value = clock();
  return value instanceof Date ? value.getTime() : Number(value);
}

function makeSignal(parent, timeoutMs) {
  const controller = new AbortController();
  const abort = () => controller.abort(parent?.reason ?? new Error("web-fetch cancelled"));
  const timer = setTimeout(() => controller.abort(new Error("web-fetch timed out")), timeoutMs);
  if (parent?.aborted) abort();
  parent?.addEventListener?.("abort", abort, { once: true });
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      parent?.removeEventListener?.("abort", abort);
    },
  };
}

async function fetchWithRedirects(initialUrl, fetchImpl, signal, limits, args = {}, artifact = false) {
  let current = initialUrl;
  const method = webFetchMethod(args.method);
  const manual = !webFetchSafeMethod(method);
  let customHeaders = { ...(args.headers ?? {}) };
  for (let hop = 0; hop <= limits.maxRedirects; hop += 1) {
    const response = await fetchWithConnectTimeout(fetchImpl, current.href, {
      method,
      body: args.body,
      redirect: "manual",
      credentials: "omit",
      signal,
      headers: {
        ...BROWSER_HEADERS,
        // web-fetch keeps its own accept: it prefers JSON/plain text over image formats
        accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.1",
        ...customHeaders,
      },
    }, { connectTimeoutMs: limits.connectTimeout, message: `web-fetch could not connect to ${current.origin} within ${limits.connectTimeout} ms` });
    if (!isRedirect(response.status) || manual) {
      if (!artifact && !args.customHttp && (response.status < 200 || response.status >= 300)) {
        throw actionableError(`web-fetch HTTP ${response.status}`, "http");
      }
      return { response, finalUrl: current };
    }
    if (hop === limits.maxRedirects) {
      throw actionableError(`web-fetch exceeded ${limits.maxRedirects} redirect hops`, "redirect");
    }
    const location = response.headers?.get?.("location");
    if (!location) {
      throw actionableError("web-fetch redirect response lacked a Location header", "redirect");
    }
    const next = new URL(location, current);
    validateHopUrl(next);
    // Only innocuous representation headers survive a change of origin. Treat unknown
    // custom headers as credentials too (X-API-Key, project-specific token names, etc.).
    if (next.origin !== current.origin) customHeaders = Object.fromEntries(Object.entries(customHeaders).filter(([name]) => ["accept", "accept-language", "user-agent"].includes(name.toLowerCase())));
    if (response.body && !response.body.locked) void response.body.cancel().catch(() => {});
    current = next;
  }
  throw actionableError("web-fetch redirect handling failed unexpectedly", "redirect");
}

function isRedirect(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function responseToBody(response, limits, signal) {
  const bytes = await readBoundedBytes(response, limits.maxBytes, signal);
  const contentType = response.headers?.get?.("content-type");
  const text = decodeResponse(bytes, mediaTypeOf(contentType), contentType ?? "");
  return { text, mediaType: mediaTypeOf(response.headers?.get?.("content-type")), byteLength: bytes.byteLength };
}

async function readBoundedBytes(response, maxBytes, signal) {
  if (!response.body?.getReader) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) {
      throw actionableError(`web-fetch response exceeded ${maxBytes} bytes`, "limits");
    }
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let complete = false;
  try {
    while (true) {
      if (signal.aborted) throw signal.reason ?? new Error("web-fetch cancelled");
      // reader.read() cannot observe the abort signal: race it so a stalled stream still fails at the deadline
      const { done, value } = await abortableRead(reader, signal);
      if (done) { complete = true; break; }
      total += value.byteLength;
      if (total > maxBytes) {
        throw actionableError(`web-fetch response exceeded ${maxBytes} bytes`, "limits");
      }
      chunks.push(value);
    }
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock?.();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function abortableRead(reader, signal) {
  return new Promise((resolve, reject) => {
    let timer;
    const fail = () => {
      clearTimeout(timer);
      signal.removeEventListener?.("abort", fail);
      reject(signal.reason ?? new Error("web-fetch cancelled"));
    };
    const pollMs = 50; // fallback: synthetic AbortSignals need polling; real signals fire the listener
    const poll = () => {
      if (signal.aborted) return fail();
      timer = setTimeout(poll, pollMs);
    };
    signal.addEventListener?.("abort", fail, { once: true });
    poll();
    if (signal.aborted) return;
    reader.read().then(
      (result) => { clearTimeout(timer); signal.removeEventListener?.("abort", fail); resolve(result); },
      (error) => { clearTimeout(timer); signal.removeEventListener?.("abort", fail); reject(error); },
    );
  });
}

function decodeResponse(bytes, mediaType, contentType) {
  try { return decodeText(bytes, mediaType, contentType); }
  catch { throw actionableError("web-fetch unsupported response text encoding", "media"); }
}

function mediaTypeOf(contentType) {
  return (contentType ?? "text/plain").split(";", 1)[0].trim().toLowerCase();
}

async function artifactResult(bytes, mediaType, contentType, response, finalUrl, args, options) {
  const converted = !args.raw && HTML_TYPES.has(mediaType);
  const payload = converted ? Buffer.from(bytes.byteLength === 0 ? "" : (await renderHtml(decodeResponse(bytes, mediaType, contentType), finalUrl, options)).text, "utf8") : bytes;
  return { payload, converted, status: response.status, headers: Object.fromEntries(response.headers?.entries?.() ?? []) };
}

async function renderResponse(body, finalUrl, args, options) {
  if (args.raw) return { kind: "text", text: body.text };
  if (args.customHttp && body.text === "") return { kind: "text", text: "" };
  return renderBody(body, finalUrl, options);
}

async function renderBody(body, finalUrl, options) {
  if (JSON_TYPES.has(body.mediaType) || body.mediaType.endsWith("+json")) {
    return renderJson(body.text);
  }
  if (HTML_TYPES.has(body.mediaType)) {
    return { kind: "html", ...await renderHtml(body.text, finalUrl, options) };
  }
  if (TEXT_TYPES.has(body.mediaType) || body.mediaType.startsWith("text/")) {
    return { kind: "text", text: body.text };
  }
  throw actionableError("web-fetch unsupported media type for inline output; use target to save original bytes", "media");
}

function renderJson(text) {
  try {
    return { kind: "json", text: JSON.stringify(JSON.parse(text), null, 2) };
  } catch {
    throw actionableError("web-fetch received malformed JSON", "media");
  }
}

async function renderHtml(html, finalUrl, options) {
  const hasChallengeSignature = isChallengePage(html);
  if (isScriptShell(html)) {
    throw actionableError("web-fetch cannot read empty JavaScript-rendered pages without server HTML", "challenge");
  }
  const readable = await extractWithReadability(html, finalUrl, options);
  const source = readable ?? extractRelevantHtml(html);
  const baseUrl = htmlBaseUrl(html, finalUrl);
  const text = htmlToMarkdown(source, baseUrl).trim();
  if (text === "") {
    throw actionableError("web-fetch found no readable HTML content", "media");
  }
  if (hasChallengeSignature && Array.from(text).length < MIN_CHALLENGE_MARKDOWN_CHARACTERS) {
    throw actionableError("web-fetch cannot retrieve challenge, CAPTCHA, or anti-bot pages", "challenge");
  }
  return { text, ...(hasChallengeSignature ? { warning: CHALLENGE_CONTENT_WARNING } : {}) };
}

function isChallengePage(html) {
  const visible = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  return /cf-browser-verification|cf-chl-(?:captcha|managed-challenge|widget)/i.test(html)
    || /checking (?:your )?browser|verify you (?:are|['’]re) human|complete (?:the )?(?:security|captcha) check/i.test(visible)
    || /just a moment|access denied|attention required/i.test(title);
}

function isScriptShell(html) {
  const stripped = html.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<style\b[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, "").trim();
  const scriptBytes = [...html.matchAll(/<script\b[\s\S]*?<\/script>/gi)].reduce((sum, match) => sum + match[0].length, 0);
  return stripped.length < 80 && scriptBytes > html.length * 0.25;
}

async function extractWithReadability(html, finalUrl, options) {
  if (options.isReadabilityEnabled === false || options.readability === null) return undefined;
  const readable = options.readability ?? await resolveReadability(options);
  if (!readable) return undefined;
  try {
    const document = readable.createDocument(html, finalUrl.href);
    const article = new readable.Readability(document, { keepClasses: false }).parse();
    return article?.content || undefined;
  } catch {
    return undefined;
  }
}

async function resolveReadability(options) {
  return options.readability ?? initializeReadability(true, options);
}

async function probeReadability(importModule) {
  const domPackages = ["linkedom", "happy-dom", "jsdom"];
  const roots = globalModuleRoots();
  const readabilityModule = await importFirst("@mozilla/readability", roots, importModule);
  const Readability = readabilityModule?.Readability ?? readabilityModule?.default?.Readability;
  if (typeof Readability !== "function") return undefined;
  for (const name of domPackages) {
    const createDocument = await documentFactory(name, roots, importModule);
    if (createDocument) return { Readability, createDocument };
  }
  return undefined;
}

function globalModuleRoots() {
  const bunRoot = typeof process.env.BUN_INSTALL === "string" && process.env.BUN_INSTALL !== ""
    ? process.env.BUN_INSTALL
    : join(homedir(), ".bun");
  return [join(bunRoot, "install", "global", "node_modules")];
}

async function importFirst(name, roots, importModule) {
  try { return await importModule(name); } catch { /* try explicit Bun global roots */ }
  for (const root of roots) {
    try { return await importModule(pathToFileURL(join(root, name)).href); } catch { /* next root */ }
  }
  return undefined;
}

async function importModuleDefault(specifier) {
  return import(specifier);
}

async function documentFactory(name, roots, importModule) {
  try {
    const mod = await importFirst(name, roots, importModule);
    if (!mod) return undefined;
    if (name === "linkedom" && typeof mod.parseHTML === "function") {
      return (html) => mod.parseHTML(html).document;
    }
    if (name === "happy-dom" && typeof mod.Window === "function") {
      return (html, url) => {
        const window = new mod.Window({ url });
        window.document.write(html);
        return window.document;
      };
    }
    if (name === "jsdom" && typeof mod.JSDOM === "function") {
      return (html, url) => new mod.JSDOM(html, { url }).window.document;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function extractRelevantHtml(html) {
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<style\b[\s\S]*?<\/style>/gi, "").replace(/<noscript\b[\s\S]*?<\/noscript>/gi, "");
  return firstTag(cleaned, "main") ?? firstTag(cleaned, "article") ?? firstTag(cleaned, "body") ?? cleaned;
}

function firstTag(html, tag) {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(html);
  return match?.[1];
}

function htmlBaseUrl(html, finalUrl) {
  const match = /<base\b[^>]*href\s*=\s*(["'])(.*?)\1/i.exec(html);
  if (!match) return finalUrl;
  try {
    const base = new URL(decodeEntities(match[2]), finalUrl);
    validateHopUrl(base);
    return base;
  } catch {
    return finalUrl;
  }
}

function htmlToMarkdown(html, baseUrl) {
  let text = html;
  const blocks = [];
  text = preservePreBlocks(text, blocks);
  text = renderTables(text);
  text = text.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, body) => `\n\n${"#".repeat(Number(level))} ${inlineText(body, baseUrl)}\n\n`);
  text = text.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_, body) => `\n\n${inlineText(body, baseUrl)}\n\n`);
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, body) => `\n- ${inlineText(body, baseUrl)}`);
  text = text.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, body) => `\n\n> ${inlineText(body, baseUrl)}\n\n`);
  text = text.replace(/<(?:div|section|header|footer|nav|aside|ul|ol)\b[^>]*>/gi, "\n").replace(/<\/(?:div|section|header|footer|nav|aside|ul|ol)>/gi, "\n");
  text = inlineText(text, baseUrl);
  text = restorePreBlocks(text, blocks);
  return normalizeMarkdown(text);
}

function preservePreBlocks(html, blocks) {
  return html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, body) => {
    const code = decodeEntities(body.replace(/<[^>]*>/g, ""));
    const token = `\u0000PRE${blocks.length}\u0000`;
    blocks.push(`\n\n\`\`\`\n${code.replace(/^\n|\n$/g, "")}\n\`\`\`\n\n`);
    return token;
  });
}

function restorePreBlocks(text, blocks) {
  return text.replace(/\u0000PRE(\d+)\u0000/g, (_, index) => blocks[Number(index)] ?? "");
}

function renderTables(html) {
  return html.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, body) => {
    const rows = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) => [...row[1].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((cell) => cleanInline(cell[1]))).filter((row) => row.length > 0);
    if (rows.length === 0) return "";
    const width = Math.max(...rows.map((row) => row.length));
    const normalized = rows.map((row) => [...row, ...Array(width - row.length).fill("")]);
    const header = normalized[0];
    const separator = Array(width).fill("---");
    return `\n\n| ${header.join(" | ")} |\n| ${separator.join(" | ")} |\n${normalized.slice(1).map((row) => `| ${row.join(" | ")} |`).join("\n")}\n\n`;
  });
}

function inlineText(html, baseUrl) {
  let text = html;
  text = text.replace(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_, _quote, href, body) => {
    const label = cleanInline(body) || href;
    try {
      return `[${label}](${new URL(decodeEntities(href), baseUrl).href})`;
    } catch {
      return label;
    }
  });
  text = text.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _tag, body) => `**${cleanInline(body)}**`);
  text = text.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _tag, body) => `_${cleanInline(body)}_`);
  text = text.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, body) => `\`${decodeEntities(body.replace(/<[^>]*>/g, "")).trim()}\``);
  return cleanInline(text);
}

function cleanInline(html) {
  return decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/[ \t\f\v]+/g, " ").replace(/ *\n+ */g, "\n").trim();
}

function normalizeMarkdown(text) {
  return text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function decodeEntities(text) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (_, entity) => {
    if (entity[0] === "#") {
      const code = entity[1]?.toLowerCase() === "x" ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    }
    return named[entity.toLowerCase()] ?? _;
  });
}

function makeEntry(sourceUrl, finalUrl, response, rendered, clock) {
  return {
    sourceUrl,
    finalUrl,
    retrieved: isoTime(clock),
    kind: rendered.kind,
    body: rendered.text,
    warning: rendered.warning,
    cacheControl: response.headers?.get?.("cache-control") ?? "",
  };
}

function isoTime(clock) {
  const value = clock();
  return value instanceof Date ? value.toISOString() : new Date(Number(value)).toISOString();
}

function renderEnvelope(entry, { offset, limit }) {
  const chars = Array.from(entry.body);
  const text = chars.slice(offset, offset + limit).join("");
  const truncated = { text, kept: Array.from(text).length, total: chars.length, wasTruncated: offset > 0 || offset + limit < chars.length };
  const lines = [`Source: ${entry.sourceUrl}`];
  if (entry.finalUrl !== entry.sourceUrl) lines.push(`Final URL: ${entry.finalUrl}`);
  lines.push(`Retrieved: ${entry.retrieved}`);
  if (entry.warning) lines.push(entry.warning);
  if (truncated.wasTruncated) {
    const suffix = entry.kind === "json" ? "; incomplete JSON" : "";
    lines.push(`Truncated: yes (${truncated.kept} of ${truncated.total} characters${suffix})`);
    lines.push(`Offset: ${offset}`);
    if (offset + truncated.kept < truncated.total) lines.push(`Next: call web-fetch with the same url and offset: ${offset + truncated.kept}`);
  }
  return `${lines.join("\n")}\n\n${truncated.text}`;
}

function readCache(key, clock, limits) {
  if (limits.cacheSeconds === 0) return undefined;
  const entry = CACHE.get(key);
  if (!entry) return undefined;
  if (clockTime(clock) >= entry.expiresAt) {
    CACHE.delete(key);
    return undefined;
  }
  CACHE.delete(key);
  CACHE.set(key, entry);
  return entry.value;
}

function writeCache(key, value, response, clock, limits) {
  if (limits.cacheSeconds === 0) return;
  const ttl = cacheTtlSeconds(response.headers?.get?.("cache-control"), limits.cacheSeconds);
  if (ttl <= 0) return;
  CACHE.set(key, { value, expiresAt: clockTime(clock) + ttl * 1_000 });
  while (CACHE.size > limits.cacheMaxEntries) {
    CACHE.delete(CACHE.keys().next().value);
  }
}

function cacheTtlSeconds(cacheControl, defaultTtl) {
  const cc = (cacheControl ?? "").toLowerCase();
  if (/\bno-store\b|\bno-cache\b/.test(cc)) return 0;
  const maxAge = /(?:^|,)\s*max-age\s*=\s*(\d+)/i.exec(cc);
  if (maxAge) return Math.min(Number(maxAge[1]), HARD_LIMITS.cacheSeconds);
  return defaultTtl;
}

function isTimeoutError(error) {
  return error instanceof Error && error.message === "web-fetch timed out";
}

function actionableError(message, code) {
  const error = new Error(message);
  error.code = code;
  packageErrors.add(error);
  return error;
}

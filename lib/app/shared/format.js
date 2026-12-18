/**
 * lib/app/shared/format.js — presentation text both front ends share.
 *
 * Browser-safe and import-free: App.TUI imports it, and App.Web serves this
 * same file to the SPA at /format.js. Content policy only — never width,
 * color, or layout (each front end owns those).
 */

/** Convert a tool's display payload to Markdown sources (never model output). */
export function toolDisplay(value) {
  if (value == null) return [];
  const entries = Array.isArray(value) ? value : [value];
  return entries.map((entry) => {
    if (typeof entry === "string") return entry;
    if (entry && typeof entry === "object") {
      if (typeof entry.text === "string") return entry.text;
      if (entry.type === "binary" || entry.type === "image") {
        const bytes = typeof entry.content === "string" ? Math.floor(entry.content.length * 3 / 4) : 0;
        return `[${entry.type}: ${entry.mimeType ?? entry.mime ?? "unknown"}, ${bytes} bytes]`;
      }
      if (typeof entry.content === "string") return entry.content;
      return `\`\`\`json\n${JSON.stringify(entry, null, 2)}\n\`\`\``;
    }
    return String(entry ?? "");
  }).filter(Boolean);
}

/** Split a qualified model selector at its first slash for presentation only.
 * @param {string|undefined} selector - Endpoint/model selection.
 * @returns {{endpoint?: string, model?: string}} Display fields; empty when absent.
 */
export function modelParts(selector) {
  if (typeof selector !== "string") return {};
  const slash = selector.indexOf("/");
  return slash < 1 ? {} : { endpoint: selector.slice(0, slash), model: selector.slice(slash + 1) };
}

/** Argument keys that name what a tool call is ABOUT, most telling first. */
const SUMMARY_KEYS = ["command", "cmd", "path", "file", "file_path", "query", "url", "pattern", "name", "prompt", "question"];

/** Parse a JSON object/array string; non-strings, other strings, and invalid JSON are returned unchanged.
 * @param {unknown} value - value to inspect
 * @returns {unknown} parsed value or the original value
 */
export function parseArgs(value) {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text.startsWith("{") && !text.startsWith("[")) return value;
  try { return JSON.parse(text); } catch { return value; }
}

/**
 * A tool call's one-line human summary: the first string field that names
 * its subject (a command, path, query …) rather than a JSON dump —
 * preferred keys first, then the first string anywhere (depth-first).
 * Whitespace collapses; the result is clipped to `max` characters.
 * @param {unknown} args - arguments object or its JSON text
 * @param {number} [max=96] - maximum output length, including the ellipsis when clipped
 * @returns {string} normalized, clipped summary (possibly empty)
 * @throws {RangeError} if an invalid negative clipping bound causes an invalid slice length
 */
export function toolSummary(args, max = 96) {
  const value = parseArgs(args);
  const find = (item, depth) => {
    if (typeof item === "string" || typeof item === "number") return String(item);
    if (!item || typeof item !== "object" || depth > 3) return "";
    const key = Array.isArray(item) ? null : SUMMARY_KEYS.find((k) => typeof item[k] === "string");
    if (key) return item[key];
    for (const entry of Object.values(item)) { const found = find(entry, depth + 1); if (found) return found; }
    return "";
  };
  const summary = find(value, 0).replace(/\s+/g, " ").trim();
  return summary.length > max ? `${summary.slice(0, max - 1)}…` : summary;
}

/** Format milliseconds as ms below one second, decimal seconds below one minute, otherwise minutes and rounded seconds.
 * @param {number} ms - duration in milliseconds
 * @returns {string} compact duration text
 */
export function formatDuration(ms) {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
}

/** What each tool-call state is called, in both front ends. */
export const TOOL_STATE_LABEL = Object.freeze({ composing: "writing call", queued: "queued", running: "running", ok: "done", error: "failed", skipped: "not run" });

/** A tool call's timing line: `14:03:22 · queued` while pending, then
 *  `14:03:22 · waited 8.1s · ran 60ms` — when the model began the call, the
 *  time before it started (from one second up), and its own run time.
 *  Unobserved parts (a resumed session) are omitted.
 * @param {{called?: number, started?: number, duration?: number}} timing - epoch ms stamps and run time in ms
 * @param {string} state - a TOOL_STATE_LABEL key
 * @returns {string} the joined parts; empty when a settled call has no timing
 */
export function toolTiming({ called, started, duration } = {}, state) {
  const parts = [];
  const at = called ?? started;
  if (Number.isFinite(at)) {
    const time = new Date(at);
    parts.push([time.getHours(), time.getMinutes(), time.getSeconds()].map((part) => String(part).padStart(2, "0")).join(":"));
  }
  if (started - called >= 1000) parts.push(`waited ${formatDuration(started - called)}`);
  if (state !== "ok" && state !== "error") parts.push(TOOL_STATE_LABEL[state] ?? TOOL_STATE_LABEL.running);
  else if (Number.isFinite(duration)) parts.push(`ran ${formatDuration(duration)}`);
  return parts.join(" · ");
}

/** Format a byte count as B, rounded-up KB, or one-decimal MB.
 * @param {number} size - size in bytes
 * @returns {string} compact byte count
 */
export function formatBytes(size) {
  if (size < 1024) return `${size} B`;
  if (size < 1048576) return `${Math.ceil(size / 1024)} KB`;
  return `${(size / 1048576).toFixed(1)} MB`;
}

/** Format seconds as a nonnegative, rounded, coarse-to-fine duration of at most two units.
 * @param {number} seconds - duration in seconds
 * @returns {string} compact duration text
 */
export function humanDuration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const units = d ? [[d, "d"], [h, "h"]] : h ? [[h, "h"], [m, "m"]] : m ? [[m, "m"], [s % 60, "s"]] : [[s, "s"]];
  return units.filter(([n], i) => n > 0 || i === 0).map(([n, suffix]) => `${n}${suffix}`).join("");
}

/** The epoch range an absolute reset can plausibly fall in: 2001-09-09
 *  (1e12 ms — anything smaller can't be epoch MILLISECONDS) through
 *  2286-11-20 (1e13 ms — anything larger can't be epoch SECONDS). */
const EPOCH_MS_MIN = 1e12;
const EPOCH_MS_MAX = 1e13;

/** A reset value's absolute moment in epoch ms, or null. Accepts the two
 *  published shapes — an RFC 3339 timestamp (Anthropic's documented
 *  anthropic-ratelimit-*-reset family, Codex's reset_at) — and the
 *  unpublished numeric one (the subscription
 *  anthropic-ratelimit-unified-<window>-reset headers: bare Unix epoch
 *  values, SECONDS in observed captures like 1774933200, milliseconds on
 *  some deployments — the ~1000x gap lets magnitude pick the unit; only
 *  the plausible-epoch range converts, so a RELATIVE bare number — the
 *  IETF RateLimit-Reset convention's "seconds until reset" — stays a
 *  non-timestamp). Duration-shaped resets (OpenAI's "6m0s") and anything
 *  else return null.
 * @param {string} reset - reset value
 * @returns {number|null} absolute epoch time in milliseconds, or null if unsupported
 */
export function resetAtMs(reset) {
  if (typeof reset !== "string" || reset === "") return null;
  const text = reset.trim();
  // Bare numbers first (epoch s/ms — the branches below convert only the
  // plausible-epoch range, so a RELATIVE bare number — the IETF
  // RateLimit-Reset convention's "seconds until reset" — stays a
  // non-timestamp). Date.parse must NOT see them: it accepts a bare
  // 4+-digit run as a YEAR ("60" -> 0060 AD).
  if (text !== "" && !Number.isNaN(Number(text))) {
    const numeric = Number(text);
    if (numeric >= EPOCH_MS_MIN && numeric < EPOCH_MS_MAX) return numeric; // epoch ms
    if (numeric >= EPOCH_MS_MIN / 1000 && numeric < EPOCH_MS_MAX / 1000) return numeric * 1000; // epoch s
    return null;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** "resets in <human>" — derived from a reset's absolute moment (see
 *  resetAtMs for the accepted shapes), never from windowSeconds alone
 *  (that's the window's full length, not when THIS cycle ends). null
 *  when there is no absolute moment (a duration-shaped reset — OpenAI's
 *  own "6m0s", say — already IS the answer in the provider's own words)
 *  or when the moment is already past: "resets now" says nothing the
 *  user can act on, so the countdown is simply omitted (see resetText).
 *  `minSeconds` raises that noise floor: a countdown closer than that
 *  many seconds away is omitted too (a "resets in 2s" flash just burns
 *  status-bar space).
 * @param {string} reset - reset timestamp in an accepted absolute form
 * @param {number} [minSeconds=0] - minimum countdown distance to display
 * @returns {string|null} countdown text, or null when absent, expired, or below the floor
 * @effects Reads the current wall-clock time via Date.now().
 */
export function resetCountdown(reset, minSeconds = 0) {
  const at = resetAtMs(reset);
  if (at === null) return null;
  const seconds = (at - Date.now()) / 1000;
  return seconds <= minSeconds ? null : `resets in ${humanDuration(seconds)}`;
}

/** A duration-shaped reset's length in MILLISECONDS, or null. OpenAI's
 *  own `x-ratelimit-reset-*` values are Go-style durations ("120ms",
 *  "6m0s", "1h30m") — the provider's own answer to "how long until
 *  reset", never an absolute moment. The check is on the NUMERIC value
 *  (ms), never the printed text: a "120ms" is a sub-second blip that
 *  burns status-bar space, so resetText's `minSeconds` floor drops it
 *  just like a sub-floor countdown.
 * @param {string} reset - candidate duration string
 * @returns {number|null} parsed duration in milliseconds, or null if not entirely duration-shaped
 */
export function resetDurationMs(reset) {
  if (typeof reset !== "string" || reset === "") return null;
  const text = reset.trim();
  // One or more <number><unit> segments, whole string consumed — no
  // partial matches ("6m0s" is 360000; "6m0x" is not a duration at all).
  const UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };
  let total = 0, rest = text, matched = false;
  while (rest !== "") {
    const m = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)/.exec(rest);
    if (!m) return null;
    total += Number(m[1]) * UNITS[m[2]];
    rest = rest.slice(m[0].length);
    matched = true;
  }
  return matched ? total : null;
}

/** The display text for a quota's reset: the countdown for a parseable
 *  timestamp (ISO or epoch — see resetAtMs), `reset <raw>` verbatim for
 *  a duration-shaped one, or null when there is nothing meaningful to
 *  show (no reset, or a timestamp already past — "resets now" is
 *  noise). `minSeconds` is the noise floor in seconds: a countdown —
 *  AND a duration-shaped reset — closer than that shows nothing, since
 *  the space is better spent on the quota than on a blip that flashes
 *  by. The duration check reads the value's milliseconds, never the
 *  printed string.
 * @param {string} reset - reset timestamp or duration text
 * @param {number} [minSeconds=0] - minimum meaningful reset distance in seconds
 * @returns {string|null} display text, or null when there is no meaningful reset to show
 * @effects Reads the current wall-clock time through resetCountdown when parsing a timestamp.
 */
export function resetText(reset, minSeconds = 0) {
  if (typeof reset !== "string" || reset === "") return null;
  const countdown = resetCountdown(reset, minSeconds);
  if (countdown !== null) return countdown;
  if (resetAtMs(reset) !== null) return null; // a real timestamp, just past/too close
  const durationMs = resetDurationMs(reset);
  if (durationMs !== null && durationMs <= minSeconds * 1000) return null; // a sub-floor blip
  return `reset ${reset}`;
}

/** Sort key for "most important first": an actual time-to-reset wins —
 *  soonest first — over a mere window SIZE (smallest first), which wins
 *  over neither. Two-tier so the tiers never interleave by number (a
 *  30-day window's raw windowSeconds must still sort AFTER a
 *  5-minute-away reset).
 * @param {object} quota - quota record, optionally containing reset or windowSeconds
 * @returns {[number, number]} sortable priority tier and value
 */
function quotaImportance(quota) {
  const resetAt = resetAtMs(quota?.reset) ?? NaN;
  if (Number.isFinite(resetAt)) return [0, resetAt];
  if (Number.isFinite(quota?.windowSeconds)) return [1, quota.windowSeconds];
  return [2, 0];
}

/** Return quota entries ordered by reset urgency, then window size, preserving insertion order for ties.
 * @param {Object<string, object>} quotas - quota map; nullish input is treated as empty
 * @returns {Array<[string, object]>} ordered key/quota pairs
 */
export function sortedQuotaEntries(quotas) {
  return Object.entries(quotas ?? {})
    .map((entry, index) => ({ entry, index, key: quotaImportance(entry[1]) }))
    .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.index - b.index)
    .map(({ entry }) => entry);
}

/** Extract finite used and positive total values, deriving used from remaining when needed.
 * @param {object} quota - quota record with total and used or remaining fields
 * @returns {{used: number, total: number}|null} values suitable for a percentage, or null if insufficient
 */
export function quotaUsedTotal(quota) {
  const total = Number.isFinite(quota?.total) && quota.total > 0 ? quota.total : null;
  if (total === null) return null;
  const used = Number.isFinite(quota?.used) ? quota.used : Number.isFinite(quota?.remaining) ? total - quota.remaining : null;
  return used === null ? null : { used, total };
}

/** A quota amount as currency when `unit` names one (a prepaid wallet
 *  balance, e.g. Kimi's — no token total to divide by), else
 *  `formatNumber(value)`.
 * @param {number} value - amount to format
 * @param {string} unit - currency unit (`usd` or `cny`) or another unit
 * @param {(value: number) => string} [formatNumber=String] - formatter for non-currency units
 * @returns {string} formatted amount
 * @throws {TypeError} if a selected currency value lacks a usable toFixed method or formatter is not callable
 */
export function formatAmount(value, unit, formatNumber = String) {
  if (unit === "usd") return `$${value.toFixed(2)}`;
  if (unit === "cny") return `¥${value.toFixed(2)}`;
  return formatNumber(value);
}

/** Format a reported nonzero cost without rounding small amounts to zero.
 * @param {number} value Dollar amount; absent, non-finite and zero values are hidden.
 * @param {number} [digits=2] Normal decimal precision.
 * @returns {string} Dollar-prefixed amount, or an empty string when hidden.
 */
export function formatCost(value, digits = 2) {
  if (!Number.isFinite(value) || value === 0) return "";
  const rounded = value.toFixed(digits);
  return `$${Number(rounded) === 0 ? String(value) : rounded}`;
}

/** Humanize a provider field name without changing the underlying key.
 * @param {string} key Provider key.
 * @returns {string} Label with underscores and camel-case boundaries replaced by spaces.
 */
export function usageFieldLabel(key) {
  return String(key).replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, (_, before, after) => `${before} ${after.toLowerCase()}`);
}

/** Flatten bounded extension leaves, retaining zero/false/null without allocating large arrays. */
function usageFieldLines(value, path = [], excluded = []) {
  const lines = [];
  const seen = new WeakSet();
  let nodes = 128;
  function visit(item, labels, depth) {
    if (nodes-- <= 0 || lines.length >= 80 || depth > 6) return;
    if (item !== null && typeof item === "object") {
      if (seen.has(item)) return;
      seen.add(item);
      let scanned = 0;
      for (const key in item) {
        if (++scanned > (Array.isArray(item) ? 16 : 128) || nodes <= 0 || lines.length >= 80) break;
        if (!Object.hasOwn(item, key) || ["__proto__", "constructor", "prototype", "attribution"].includes(key) || (depth === 0 && excluded.includes(key))) continue;
        visit(item[key], [...labels, Array.isArray(item) ? String(Number(key) + 1) : usageFieldLabel(key).slice(0, 128)], depth + 1);
      }
      return;
    }
    if (item === undefined) return;
    lines.push(`${labels.join(" · ")}: ${Number.isFinite(item) ? item.toLocaleString(undefined, { maximumFractionDigits: 20 }) : String(item).slice(0, 512)}`.slice(0, 1024));
  }
  visit(value, path, 0);
  return lines;
}

/** Add a named quota and its metadata without repeating fields already shown in its summary. */
function appendQuotaLines(lines, name, quota) {
  const windowSeconds = quota?.windowSeconds;
  const duration = Number.isFinite(windowSeconds) && windowSeconds >= 0 ? humanDuration(windowSeconds) : null;
  const period = /^(\d+)(s|m|h|d)$/.exec(name);
  const periodSeconds = period ? Number(period[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[period[2]] : null;
  const label = `${usageFieldLabel(name).slice(0, 128)}${duration && periodSeconds !== windowSeconds ? ` (${duration} window)` : ""}`;
  if (quota === null || typeof quota !== "object" || Array.isArray(quota)) {
    lines.push(`${label}: ${String(quota).slice(0, 512)}`);
    return;
  }
  const bits = [];
  const represented = [];
  const sized = quotaUsedTotal(quota);
  if (sized) {
    bits.push(quota.unit === "percent"
      ? `${sized.used.toLocaleString()}% used`
      : `${formatAmount(sized.used, quota.unit, (value) => value.toLocaleString())}/${formatAmount(sized.total, quota.unit, (value) => value.toLocaleString())} used`);
    represented.push("used", "total", "unit");
  }
  if (Number.isFinite(quota.remaining)) {
    bits.push(`${formatAmount(quota.remaining, quota.unit, (value) => value.toLocaleString())}${quota.unit === "percent" ? "%" : quota.unit && !["usd", "cny"].includes(quota.unit) ? ` ${String(quota.unit).slice(0, 128)}` : ""} left`);
    represented.push("remaining", "unit");
  } else if (!sized && Number.isFinite(quota.used)) {
    bits.push(`${formatAmount(quota.used, quota.unit, (value) => value.toLocaleString())} used`);
    represented.push("used", "unit");
  }
  const reset = resetText(quota.reset);
  if (reset) { bits.push(reset); represented.push("reset"); }
  if (duration) represented.push("windowSeconds");
  for (const [key, title] of [["status", "status"], ["allowed", "allowed"], ["limitReached", "limit reached"]]) {
    if (Object.hasOwn(quota, key) && quota[key] !== undefined && (quota[key] === null || typeof quota[key] !== "object")) {
      bits.push(`${title}: ${String(quota[key]).slice(0, 128)}`);
      represented.push(key);
    }
  }
  lines.push(`${label}: ${bits.join(" · ")}`);
  lines.push(...usageFieldLines(quota, [usageFieldLabel(name).slice(0, 128)], represented));
}

/** Append grouped extension leaves; headings are plain strings shared by both renderers. */
function appendDetailGroup(lines, heading, details) {
  if (details === undefined) return;
  const rows = usageFieldLines(details, details !== null && typeof details === "object" ? [] : ["Value"]);
  if (rows.length) lines.push(heading, ...rows);
}

/** Canonical usage for an expandable status readout, with bounded extension rows.
 * @param {object} usage Session counters and context window.
 * @param {object|null} plan Last-known provider quota report.
 * @returns {string[]} Display lines, without mutating inputs.
 */
export function usageDetailLines(usage = {}, plan = null) {
  const context = usage.context ?? {};
  const used = Number(context.used ?? 0);
  const total = Number(context.total);
  const percent = Number.isFinite(total) && total > 0 ? ` (${(used / total * 100).toFixed(1)}%)` : "";
  const lines = [
    `Context: ${context.approximate ? "~" : ""}${used.toLocaleString()}/${Number.isFinite(total) && total > 0 ? total.toLocaleString() : "—"} tokens${percent}`,
    `Session: ${Number(usage.inputTokens ?? usage.input ?? 0).toLocaleString()} in · ${Number(usage.outputTokens ?? usage.output ?? 0).toLocaleString()} out`,
  ];
  const cost = formatCost(usage.cost);
  if (cost) lines.push(`Cost: ${cost}`);
  const number = (value) => Number(value).toLocaleString();
  if (Number.isFinite(usage.uncachedInputTokens)) lines.push(`Uncached input: ${number(usage.uncachedInputTokens)} tokens`);
  const cache = [];
  if (Number.isFinite(usage.cacheReadTokens)) cache.push(`${number(usage.cacheReadTokens)} read`);
  if (Number.isFinite(usage.cacheWriteTokens)) cache.push(`${number(usage.cacheWriteTokens)} written`);
  if (cache.length) lines.push(`Cache: ${cache.join(" · ")} (input subset)`);
  const lifetimes = [];
  if (Number.isFinite(usage.cacheWrite5mTokens)) lifetimes.push(`${number(usage.cacheWrite5mTokens)} at 5m`);
  if (Number.isFinite(usage.cacheWrite1hTokens)) lifetimes.push(`${number(usage.cacheWrite1hTokens)} at 1h`);
  if (lifetimes.length) lines.push(`Cache writes: ${lifetimes.join(" · ")}`);
  if (Number.isFinite(usage.reasoningTokens)) lines.push(`Reasoning: ${number(usage.reasoningTokens)} tokens (output subset)`);
  if (usage.serviceTier) lines.push(`Service tier: ${String(usage.serviceTier).slice(0, 1024)}`);
  if (usage.inferenceGeo) lines.push(`Inference geography: ${String(usage.inferenceGeo).slice(0, 1024)}`);
  lines.push(...usageFieldLines(usage, [], ["input", "output", "cost", "context", "inputTokens", "outputTokens", "totalTokens", "uncachedInputTokens", "cacheReadTokens", "cacheWriteTokens", "cacheWrite5mTokens", "cacheWrite1hTokens", "reasoningTokens", "serviceTier", "inferenceGeo", "source", "details"]));
  appendDetailGroup(lines, "Provider details:", usage.details);
  if (plan && typeof plan === "object") {
    if (plan.label !== undefined && plan.label !== null && plan.label !== "") lines.push(`Plan: ${String(plan.label).slice(0, 128)}`);
    const boundedQuotas = Object.create(null);
    let count = 0;
    const quotas = plan.quotas && typeof plan.quotas === "object" && !Array.isArray(plan.quotas) ? plan.quotas : {};
    for (const key in quotas) {
      if (++count > 32) break;
      if (Object.hasOwn(quotas, key) && !["__proto__", "constructor", "prototype"].includes(key)) boundedQuotas[key] = quotas[key];
    }
    for (const [name, quota] of sortedQuotaEntries(boundedQuotas)) appendQuotaLines(lines, name, quota);
    const represented = ["label", "quotas", "details", "overage"];
    for (const [key, title] of [["status", "Plan status"], ["allowed", "Plan allowed"], ["limitReached", "Plan limit reached"]]) {
      if (Object.hasOwn(plan, key) && plan[key] !== undefined && (plan[key] === null || typeof plan[key] !== "object")) {
        lines.push(`${title}: ${String(plan[key]).slice(0, 512)}`);
        represented.push(key);
      }
    }
    const reset = resetText(plan.reset);
    if (reset) { lines.push(`Plan reset: ${reset}`); represented.push("reset"); }
    if (plan.overage !== undefined) appendQuotaLines(lines, "Overage", plan.overage);
    lines.push(...usageFieldLines(plan, [], represented));
    appendDetailGroup(lines, "Plan details:", plan.details);
  }
  // A second boundary for imported/older snapshots that bypass model limits.
  const bounded = [];
  let characters = 19000;
  for (const line of lines.slice(0, 99)) {
    if (characters <= 0) break;
    const text = line.slice(0, Math.min(1024, characters));
    bounded.push(text);
    characters -= text.length + 1;
  }
  if (bounded.length < lines.length) bounded.push("Additional usage details omitted");
  return bounded;
}

/** One global state for many agents' "idle" | "working" | "disconnected":
 *  any working agent wins, then any disconnected one, else idle — so a stale
 *  disconnect never hides live work elsewhere.
 * @param {Iterable<string>} states - agent states
 * @returns {"working"|"disconnected"|"idle"} aggregate state, with working taking precedence
 * @throws {TypeError} if states is not iterable
 */
export function aggregateState(states) {
  const list = [...states];
  if (list.includes("working")) return "working";
  return list.includes("disconnected") ? "disconnected" : "idle";
}

/** The per-agent setting chips both front ends show by the composer, in
 *  display order: endpoint, model, thinking, safe mode, session logging. Each chip is
 *  `{key, icon, label, title, action, active, warn, pressed?}`: `title`
 *  states the setting, `action` names what activating the chip does (the
 *  front end supplies the gesture — "click to …", "⏎ …" — and runs it),
 *  `active`/`warn` ask for emphasis, and toggles carry `pressed` (their on
 *  state). `sessionSave`: whether the session is logged (turning logging on
 *  writes the whole conversation so far).
 * @param {object} [options={}] - settings; may include endpoint, model, thinking (default "default"), safe (default false), and sessionSave (default false)
 * @returns {Array<object>} five setting-chip descriptors in display order
 */
export function settingChips({ endpoint, model, thinking = "default", safe = false, sessionSave = false } = {}) {
  const logging = sessionSave === true;
  return [
    {
      key: "endpoint", icon: "◎", label: endpoint ? String(endpoint) : "Choose endpoint",
      title: endpoint ? `Endpoint: ${endpoint}` : "No endpoint selected",
      action: endpoint ? "switch endpoint" : "choose an endpoint", active: false, warn: false,
    },
    {
      key: "model", icon: "◇", label: endpoint ? String(model ?? "?") : "Choose model",
      title: endpoint ? `Model: ${endpoint}/${model ?? "?"}` : "No model selected",
      action: endpoint ? "switch model" : "choose a model", active: false, warn: false,
    },
    {
      key: "thinking", icon: "✦", label: thinking === "default" ? "Think: auto" : `Think: ${thinking}`,
      title: thinking === "default" ? "Thinking level: provider default" : `Thinking level: ${thinking}`,
      action: "change the thinking level", active: thinking !== "default" && thinking !== "none", warn: false,
    },
    {
      key: "safe", icon: safe ? "🔒" : "🔓", label: safe ? "Read-only" : "Read/Write",
      title: safe ? "Safe mode on: only read-only tools run" : "Tools may write",
      action: safe ? "allow writes" : "switch to read-only safe mode", active: safe, warn: safe, pressed: safe,
    },
    {
      key: "logging", icon: "📝", label: logging ? "Logging" : "No-log",
      title: logging ? "Session is saved to disk" : "Not logged: nothing is written to disk",
      action: logging ? "pause logging" : "log this conversation",
      active: !logging, warn: !logging, pressed: logging,
    },
  ];
}

const FILE_TOOL_NAMES = new Set(["read", "write", "edit", "splice", "edit-undo", "file-read", "file-list", "file-search", "file-write", "file-edit", "file-splice", "file-edit-undo"]);

/** Return distinct explicit file-tool paths in argument order. Does not mutate inputs.
 * @param {string} name Published tool name.
 * @param {unknown} args Arguments or JSON text.
 * @returns {string[]} Explicit, nonempty paths; other tools return none.
 */
export function fileToolPaths(name, args) {
  if (!FILE_TOOL_NAMES.has(name)) return [];
  const value = parseArgs(args);
  if (!value || typeof value !== "object") return [];
  return [...new Set([value.path, value.source?.path, value.target?.path].filter((path) => typeof path === "string" && path && !/[\x00-\x1f]/.test(path)))];
}

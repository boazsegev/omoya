/**
 * providers/ollama.js — Ollama connector: the reference implementation
 * of the provider contract (metadata, models(), login(), the
 * context2msg()/msg2events() translators, and endpoint detection),
 * canonical for other provider plugins to follow.
 *
 * Direct HTTP to the Ollama local server (never the `ollama` CLI):
 *   POST {url}/api/chat   — NDJSON streaming chat
 *   GET  {url}/api/tags   — local model listing
 *
 * Uses the default HTTP backend wholesale (connect/send/read/close) —
 * Ollama's NDJSON stream is line-delimited JSON, which the default
 * blocking-await read already speaks. Only the two translators plus the
 * pi-pattern metadata surface live here.
 *
 * Wire mapping (context format -> /api/chat):
 *   system/user  -> {role, content} (text blocks joined)
 *   assistant    -> {role:"assistant", content, tool_calls?} — thinking
 *                   blocks are local-only and never hit the wire
 *   tool result  -> {role:"tool", name, content} — name resolved from
 *                   the message's `name`, else the matching toolCall block
 *   image and generic binary blocks ride Ollama's sole documented `images`
 *   channel (base64) on user messages; tool-result attachments follow all
 *   tool messages in a labeled user message. Ollama exposes no generic-file
 *   field in /api/chat.
 * Tools: Env catalog entries -> {type:"function", function:{name,
 * description, parameters}}; omitted when the catalog is empty.
 *
 * Wire mapping (/api/chat NDJSON -> response events): content strings
 * stream as text_start/text_delta/text_end at contentIndex 0; tool_calls
 * become tool_call_start/tool_call_end pairs (Ollama supplies no call ids
 * — local `ollama-N` ids are generated for context linkage); the
 * done:true frame maps prompt_eval_count/eval_count into the usage
 * envelope. Native frames ride along as event metadata where useful.
 *
 * Errors: HTTP statuses and stream-level {error} frames surface through
 * IO's auth/network/provider/malformed taxonomy; login() is a trivial
 * no-auth procedure; models() refreshes the cached list in the provider
 * namespace on every access and falls back to the cache offline.
 */

import Context from "../lib/context.js";
const { MessageType, ContentType, mimeOf, contentIndexer } = Context;
const metadata = {
  label: "Ollama",
  // /api/chat `think`: false, or the low/medium/high levels it defines
  capabilities: { files: ({ mime }) => ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mime), tools: true, thinking: ["none", "low", "medium", "high"], streaming: true },
};

/** One-shot catalog request: no parked keep-alive socket holds the process open. */
const ONE_SHOT = { connection: "close" };

const DEFAULT_URL = "http://localhost:11434";

/* ------------------------------------------------ outgoing: context2msg */

/** Convert normalized context to an Ollama `/api/chat` request. */
function context2msg(context, aiio) {
  const headers = { "content-type": "application/json" };
  const token = aiio?.settings?.auth?.token;
  if (token) headers.authorization = `Bearer ${token}`;

  const body = {
    model: aiio?.model?.slice(aiio.model.indexOf("/") + 1),
    messages: ollamaMessages(context),
    stream: true,
  };
  // Thinking control: `think` is already the native mode (IO maps the
  // library level): "none" disables, a level passes through (e.g.
  // gpt-oss). Undefined: server default.
  const think = aiio?.settings?.think;
  if (think === "none") body.think = false;
  else if (typeof think === "string") body.think = think;
  const tools = aiio?.tools?.() ?? [];
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description ?? "",
        parameters: t.inputSchema ?? { type: "object", properties: {} },
      },
    }));
  }
  return [headers, body];
}

function ollamaMessages(context) {
  const messages = [];
  const followups = [];
  const flush = () => {
    for (const [msg, index] of followups) {
      const attachments = (msg.content ?? []).filter((b) => b?.type === ContentType.Image || b?.type === ContentType.Binary);
      messages.push(withAttachments({ role: "user", content: `Image or file from ${msg.name ?? toolNameFor(msg.callId, context, index) ?? "tool"} (${msg.callId ?? "unknown call"}):` }, { content: attachments }));
    }
    followups.length = 0;
  };
  for (const [i, msg] of context.entries()) {
    if (msg.type !== MessageType.ToolResult) flush();
    messages.push(toOllamaMessage(msg, context, i));
    if (msg.type === MessageType.ToolResult && (msg.content ?? []).some((b) => b?.type === ContentType.Image || b?.type === ContentType.Binary)) followups.push([msg, i]);
  }
  flush();
  return messages;
}

function toOllamaMessage(msg, context, i) {
  switch (msg.type) {
    case MessageType.System:
      return { role: "system", content: textOf(msg) };
    case MessageType.User:
      return withAttachments({ role: "user", content: textOf(msg) }, msg);
    case MessageType.Assistant: {
      const out = { role: "assistant", content: textOf(msg) };
      const calls = msg.content.filter((b) => b?.type === ContentType.ToolCall);
      if (calls.length > 0) {
        out.tool_calls = calls.map((b) => ({
          function: { name: b.name, arguments: objectArgs(b.arguments) },
        }));
      }
      return out;
    }
    case MessageType.ToolResult:
      return {
        role: "tool",
        name: msg.name ?? toolNameFor(msg.callId, context, i),
        content: textOf(msg),
      };
    default:
      // tolerant reader: unknown message types degrade to user text
      return withAttachments({ role: "user", content: textOf(msg) }, msg);
  }
}

/**
 * Attach base64 image and generic binary payloads through Ollama's sole
 * `images` channel. Non-image binaries receive a content label because that
 * channel has no MIME type or filename fields.
 */
function withAttachments(out, msg) {
  // Ollama /api/chat has one binary input channel: `images` is an array of
  // base64 payloads. It deliberately has no MIME/filename properties, so
  // pass each Context attachment through unchanged and label non-image files
  // in content. A capable local model is responsible for interpreting it.
  const attachments = (msg.content ?? [])
    .filter((b) => (b?.type === ContentType.Image || b?.type === ContentType.Binary) && typeof b.content === "string" && b.content !== "");
  const labels = attachments
    .filter((b) => b?.type === ContentType.Binary && !(mimeOf(b) ?? "").startsWith("image/"))
    .map((b) => `[${typeof b.filename === "string" && b.filename ? b.filename : "attachment"}]`);
  if (labels.length > 0) out.content = [out.content, ...labels].filter(Boolean).join("\n");
  if (attachments.length > 0) out.images = attachments.map((b) => b.content);
  return out;
}

/** Join text blocks; thinking stays local-only (never on the wire). */
function textOf(msg) {
  return (msg.content ?? [])
    .filter((b) => b?.type === ContentType.Text)
    .map((b) => b.text ?? "")
    .join("");
}

/** Ollama wants arguments as an object, never a JSON string. */
function objectArgs(args) {
  if (args !== null && typeof args === "object") return args;
  if (typeof args === "string") {
    try {
      const parsed = JSON.parse(args);
      if (parsed !== null && typeof parsed === "object") return parsed;
    } catch { /* fall through */ }
  }
  return {};
}

/** Resolve a tool result's name from its linked toolCall block. */
function toolNameFor(callId, context, before) {
  if (callId === undefined) return undefined;
  for (let k = before - 1; k >= 0; k--) {
    for (const block of context[k]?.content ?? []) {
      if (block?.type === ContentType.ToolCall && block.callId === callId) {
        return block.name;
      }
    }
  }
  return undefined;
}

/* ------------------------------------------------ incoming: msg2events */

/**
 * @param {object} msg - one whole NDJSON frame from the default read
 * @param {object} state - per-request translator state (owned by IO)
 * @param {object} [aiio] - the IO instance (context-usage reporting)
 * @returns {Array<object>} normalized response events
 */
function msg2events(msg, state = {}, aiio) {
  if (msg?.error) {
    return [{ type: "error", error: String(msg.error), native: msg }];
  }
  const events = [];
  const m = msg?.message;

  // Block indexes follow first appearance (Context.contentIndexer): a
  // thinking or text segment that resumes after a tool call is a NEW
  // block, and every call is its own (text-only responses keep text at 0).
  const index = (state.index ??= contentIndexer());
  const closeThinking = () => {
    if (state.thinkingOpen) {
      events.push({ type: "thinking_end", contentIndex: state.thinkIndex });
      state.thinkingOpen = false;
    }
  };
  const closeText = () => {
    if (state.textOpen) {
      events.push({ type: "text_end", contentIndex: state.textIndex });
      state.textOpen = false;
    }
  };

  if (typeof m?.thinking === "string" && m.thinking !== "") {
    if (!state.thinkingOpen) {
      state.thinkIndex = index.next(); // a resumed segment is a NEW block
      events.push({ type: "thinking_start", contentIndex: state.thinkIndex });
      state.thinkingOpen = true;
    }
    events.push({ type: "thinking_delta", contentIndex: state.thinkIndex, text: m.thinking });
  }

  if (typeof m?.content === "string" && m.content !== "") {
    closeThinking();
    if (!state.textOpen) {
      state.textIndex = index.next(); // a resumed segment is a NEW block
      events.push({ type: "text_start", contentIndex: state.textIndex });
      state.textOpen = true;
    }
    events.push({ type: "text_delta", contentIndex: state.textIndex, text: m.content });
  }

  if (Array.isArray(m?.tool_calls)) {
    closeThinking();
    closeText();
    for (const call of m.tool_calls) {
      const i = index.next(); // every call is its own block
      const callId = `ollama-${(state.callSeq = (state.callSeq ?? 0) + 1)}`;
      const args = call.function?.arguments ?? {};
      events.push({
        type: "tool_call_start",
        contentIndex: i,
        callId,
        name: call.function?.name,
        arguments: args,
      });
      events.push({ type: "tool_call_end", contentIndex: i, arguments: args });
    }
  }

  if (msg?.done === true) {
    closeThinking();
    closeText();
    // the exact context consumption the server measured for this request
    if (Number.isFinite(msg.prompt_eval_count)) {
      (aiio?.context && (aiio.context.contextUsage = { used: msg.prompt_eval_count }));
    }
    // Ollama supplies usage/timing fields on the terminal frame, not a
    // separate usage object. Preserve every field except response metadata.
    const { message, model, created_at, done, done_reason, ...fields } = msg;
    const usage = Object.keys(fields).length > 0
      ? Context.usageNormalize(fields)
      : undefined;
    events.push({
      type: "done",
      usage,
      doneReason: msg.done_reason,
      native: stripFrame(msg),
    });
  }
  return events;
}

/** Keep frame metadata small: timings and eval info, not the message echo. */
function stripFrame(msg) {
  const { message, ...rest } = msg;
  return rest;
}

/* --------------------------------------- metadata surface: models/login */

/**
 * Model list from the local API as a MAP (unique model names as keys,
 * optional metadata as values); an unreachable server throws (Env keeps
 * the cached map). Each model's context window comes from `/api/show`
 * (its model_info carries `<family>.context_length`, which /api/tags
 * lacks) — best-effort, parallel, failures leave the window unknown.
 * @returns {Promise<Object>} the model map
 */
async function models({ url = DEFAULT_URL, signal } = {}) {
  url = String(url).replace(/\/$/, "");
  const response = await fetch(`${url}/api/tags`, { headers: ONE_SHOT, signal });
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  const data = await response.json();
  const map = {};
  for (const m of data.models ?? []) {
    if (typeof m?.name !== "string" || m.name === "") continue;
    map[m.name] = {
      label: m.name,
      ...(Number.isFinite(m.details?.context_length) ? { contextWindow: m.details.context_length } : {}),
      ...(Number.isFinite(m.size) ? { size: m.size } : {}),
      ...(typeof m.details?.family === "string" ? { family: m.details.family } : {}),
    };
  }
  await Promise.all(Object.keys(map).map(async (name) => {
    try {
      const show = await fetch(`${url}/api/show`, {
        method: "POST",
        headers: { "content-type": "application/json", ...ONE_SHOT },
        body: JSON.stringify({ model: name }),
        signal,
      });
      if (!show.ok) return;
      const data = await show.json();
      if (Array.isArray(data.capabilities)) map[name].input = data.capabilities.includes("vision") ? ["text", "image"] : ["text"];
      const info = data.model_info ?? {};
      const key = Object.keys(info).find((k) => k.endsWith(".context_length"));
      if (key && Number.isFinite(info[key]) && info[key] > 0) {
        map[name].contextWindow = info[key];
      }
    } catch { /* the window stays unknown for this model */ }
  }));
  return map;
}

/** Ollama REST protocol: constructed with the endpoint URL, exposing the
 * translators plus metadata, models(), login(), and testConnection(). */
export default class OllamaProvider {
  static provider = metadata;

  /** The well-known local Ollama server (login wizard preset). */
  static knownEndpoints = [
    { name: "ollama", label: "Ollama (local)", url: DEFAULT_URL },
  ];

  static async detect({ endpoints = {}, signal } = {}) {
    if (endpoints.ollama) return {};
    try {
      const response = await fetch(`${DEFAULT_URL}/api/tags`, { headers: ONE_SHOT, signal });
      if (!response.ok) return {};
      // dynamic: the server is environment-defined (running today,
      // maybe gone tomorrow) — never persisted
      return { ollama: { provider: "ollama", url: DEFAULT_URL, dynamic: true } };
    } catch {
      return {};
    }
  }

  static async models(options) { return models(options); }

  /** No credentials: a local server needs none. */
  static login() { return { type: "none" }; }

  /** Strict connection verification (login flows): throw on failure. */
  static async testConnection({ url = DEFAULT_URL, auth, signal } = {}) {
    const headers = { ...ONE_SHOT };
    if (auth?.token) headers.authorization = `Bearer ${auth.token}`;
    const response = await fetch(`${String(url).replace(/\/$/, "")}/api/tags`, { headers, signal });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status} ${response.statusText}`), { status: response.status });
    const data = await response.json();
    return { models: Array.isArray(data.models) ? data.models.length : 0 };
  }

  constructor(url = DEFAULT_URL, aiio) {
    this.baseUrl = String(url).replace(/\/$/, "");
    this.url = `${this.baseUrl}/api/chat`;
    this.aiio = aiio;
  }

  context2msg(context, aiio = this.aiio) { return context2msg(context, aiio); }
  msg2events(message, state, aiio = this.aiio) { return msg2events(message, state, aiio); }
}

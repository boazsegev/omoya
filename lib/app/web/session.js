/**
 * lib/web-app/session.js — one browser connection's view over ONE Agent.
 *
 * This is the ONLY seam between the imperative Agent (lib/agent.js) and
 * the wire: it subscribes to the agent's public events, forwards them as
 * JSON packets, installs the question bridge (interactive tools), and
 * drives turns (enqueue + run). It owns NO conversation state — the Agent
 * owns context, the session store, the tool loop, and what "cancelled"
 * means; this module only translates.
 *
 * Turn model (mirrors Agent's own contract):
 *   - a user message is `agent.send(messageUser(text))`, which starts
 *     an idle run; run() is one-at-a-time and drains the pending queue
 *     itself, so a submit while busy is just another enqueue — never a
 *     second run loop.
 *   - cancel is `agent.cancel()`; the terminal flows back through the
 *     SAME run's event stream.
 *
 * Everything here is JSON-safe before it reaches the socket.
 */

import Context from "../../context.js";
import { questionBridgeInstall } from "../host/question-bridge.js";
import Markdown from "../markdown/index.js";
import Agent from "../../agent.js";
import { errorLog } from "../../unprotected.js";
import { toolDisplay } from "../shared/format.js";
const { sanitizeText } = Markdown;
const { messageUser, contentBinary, MessageType, ContentType, messageHasError, messageErrorText, mimeOf } = Context;
const { EVENT, EVENT_CALLBACKS } = Agent;

const RESPONSE_KIND = Object.freeze({
  [EVENT.TEXT_DELTA]: "text",
  [EVENT.THINKING_DELTA]: "thinking",
});
const TOOL_CALL_EVENTS = new Set([EVENT.TOOL_CALL_START, EVENT.TOOL_CALL_DELTA, EVENT.TOOL_CALL_END]);

/**
 * @param {object} agent - the Agent this connection views
 * @param {(packet: object) => void} send - JSON-safe packet sink
 */
export class AgentSession {
  #agent; #sinks = new Set(); #handles = []; #pending = new Map(); #requestId = 0; #running = false;
  #history = []; #current = null; #questionDispose;
  // Capability for this Agent's media URLs: only pages shown its replay learn it.
  #mediaKey = crypto.getRandomValues(new Uint8Array(24)).reduce((out, byte) => out + byte.toString(16).padStart(2, "0"), "");

  /** Create a session for an Agent, snapshot its context, and subscribe to its events.
   * @param {Agent} agent - Agent owned by this session; must be truthy.
   * @param {() => void} [onQuestionChange] Called when this agent starts or stops awaiting a response.
   * @throws {TypeError} If agent is missing.
   */
  constructor(agent, onQuestionChange) {
    if (!agent) throw new TypeError("AgentSession requires an agent");
    this.#agent = agent;
    this.#history = this.#replay();
    this.#subscribe(onQuestionChange);
  }

  /** @returns {Agent} The Agent viewed by this session. */
  get agent() { return this.#agent; }
  /** @returns {boolean} Whether the Agent reports itself busy. */
  get busy() { return this.#agent.busy === true; }

  /** Project Agent-owned context into replay blocks carrying this session's media URLs.
   * @returns {object[]} Transcript history blocks.
   */
  #replay() { return historyOf(this.#agent.context.messages(), this.#mediaKey); }

  /** Resolve one inline image named by a media URL this session issued.
   * @param {string} key - Media capability from the URL.
   * @param {number} messageIndex - Context message index.
   * @param {number} blockIndex - Block index within that message.
   * @param {string} version - Content version from the URL; a stale version misses.
   * @returns {{mime: string, bytes: Uint8Array}|null} Image bytes, or null when the key, block, type, or version does not match.
   */
  media(key, messageIndex, blockIndex, version) {
    if (key !== this.#mediaKey) return null;
    const block = inspectorBlock(this.#agent.context.messages()[messageIndex], blockIndex);
    const mime = inlineImageType(block);
    if (!mime || mediaVersion(block) !== version) return null;
    return { mime, bytes: Buffer.from(block.content, "base64") };
  }

  /** Describe the stored tool-result message's binary blocks for a live packet.
   * @param {object} result - Tool-result message the Agent appended.
   * @returns {object[]} Attachment descriptors; empty when the message is not in context.
   */
  #resultAttachments(result) {
    const messages = this.#agent.context.messages();
    let index = messages.lastIndexOf(result);
    if (index < 0 && result?.callId) index = messages.findLastIndex((message) => message.type === MessageType.ToolResult && message.callId === result.callId);
    return index < 0 ? [] : attachmentsOf(messages[index].content ?? [], index, this.#mediaKey);
  }

  /** @returns {object[]} Attachment descriptors of the newest replayed user block. */
  #lastUserAttachments() { return this.#history.findLast((block) => block.kind === "user")?.attachments ?? []; }

  /** Add a currently visible browser as a packet destination; replay pending
   *  questions and throttle state there (for example after reload or agent switch).
   * @param {(packet: object) => void} send - Packet destination callback.
   * @returns {void}
   */
  addSink(send) {
    this.#sinks.add(send);
    for (const [requestId, { questions }] of this.#pending) send({ type: "question.open", requestId, questions });
    if (this.#agent.throttledUntil) send({ type: "turn.throttled", until: this.#agent.throttledUntil });
  }

  /** Stop sending live packets to a browser while preserving this Agent's
   * bridge and replay history for when it is selected again.
   * @param {(packet: object) => void} send - Previously added destination.
   * @returns {void}
   */
  removeSink(send) { this.#sinks.delete(send); }

  /** Broadcast a packet to every current destination.
   * @param {object} packet - JSON-safe packet to broadcast.
   * @returns {void}
   */
  #send(packet) { for (const sink of this.#sinks) sink(packet); }

  /** Project Agent-owned cumulative usage, context-window readout, and
   * last-known provider plan/quota for display, without creating a second
   * accounting source (mirrors tui-app's turnReadoutText/planLine).
   * @returns {{input:number, output:number, used:number, available:number, plan:*}} JSON-safe status snapshot.
   */
  statusSnapshot() {
    const usage = this.#agent.usage ?? {};
    const context = this.#agent.contextUsage ?? {};
    return {
      ...json(usage),
      input: Number(usage.inputTokens ?? 0), output: Number(usage.outputTokens ?? 0), cost: Number(usage.cost ?? 0),
      used: Number(context.used ?? 0), available: Number(context.total ?? 0), approximate: context.approximate === true,
      plan: json(this.#agent.context.planUsage ?? null),
    };
  }

  /** Return stored conversation wire blocks for replay, using the same
   *  user/text/thinking shapes as the live stream.
   * @returns {object[]} Transcript history snapshot.
   */
  historySnapshot() {
    // The event cache carries partial output and also supports provider/test
    // terminals that omit an assembled message. A new turn refreshes it from
    // Agent-owned context at START, before any new delta is appended.
    return this.#history.map((block) => ({ ...block }));
  }

  /** Return a structured, JSON-safe, indexed context projection for an
   * inspector; Agent remains the sole owner.
   * @returns {object[]} Context messages with indexed content blocks.
   */
  contextSnapshot() {
    return this.#agent.context.messages().map((message, messageIndex) => ({
      messageIndex,
      type: message.type,
      content: contextContent(message, messageIndex, this.#mediaKey),
    }));
  }

  /** Edit a textual context block through Agent's canonical Context API,
   *  then refresh replay state.
   * @param {number} messageIndex - Context message index.
   * @param {number} blockIndex - Block index within that message.
   * @param {string} text - Replacement block text.
   * @returns {object[]} Updated context snapshot.
   * @throws {TypeError} If the selected block is not textual.
   */
  editText(messageIndex, blockIndex, text) {
    const block = this.#agent.context.blockAt(messageIndex, blockIndex);
    if (typeof block.text !== "string") throw new TypeError("only textual context blocks can be edited");
    this.#agent.context.editBlock(messageIndex, blockIndex, { ...block, text });
    this.refresh();
    return this.contextSnapshot();
  }

  /** Roll back context from a message index onward and refresh replay state.
   * A non-empty context's length is a no-op, allowing inclusive rollback
   * through the last message; all other indexes retain Context's validation.
   * @param {number} messageIndex - First message to remove, or the context length.
   * @returns {object[]} Updated context snapshot.
   */
  rollback(messageIndex) {
    if (messageIndex > 0 && messageIndex === this.#agent.context.length) return this.contextSnapshot();
    this.#agent.context.rollback(messageIndex);
    this.refresh();
    return this.contextSnapshot();
  }

  /** Remove the last context message, refresh replay state, and return the snapshot.
   * @returns {object[]} Updated context snapshot.
   */
  pop() {
    this.#agent.context.pop();
    this.refresh();
    return this.contextSnapshot();
  }

  /** Remove selected context messages and rebuild replay history.
   * @param {number[]} messageIndexes - Message indexes passed to Context.remove.
   * @returns {object[]} Updated context snapshot.
   */
  deleteMessages(messageIndexes) {
    this.#agent.context.remove(messageIndexes);
    this.#history = this.#replay();
    return this.contextSnapshot();
  }

  /** Call one registered tool using this session's interactive question
   * bridge and effective safe mode (Env refuses unsafe tools).
   * @param {string} name - Registered tool name.
   * @param {*} args - Tool arguments.
   * @returns {Promise<*>} Tool result; rejection is forwarded as a result packet then rethrown.
   * @throws {TypeError} If the tool is unavailable in effective safe mode.
   */
  async callTool(name, args) {
    const env = this.#agent.env;
    const safe = this.#agent.can.write === false;
    if (!(await env.tools(safe)).has(name)) throw new TypeError(`unknown tool "${name}"`);
    this.#send({ type: "tool.execute", call: { name, arguments: json(args) } });
    try {
      const value = await env.toolCall(name, args, { question: this.#agent.question, env, safe, call: undefined, agent: this.#agent });
      this.#send({ type: "tool.result", result: json(value), display: null });
      this.#send({ type: "tool.messages", messages: json(this.#agent.toolMessages()) });
      return value;
    } catch (error) {
      const message = error?.message ?? String(error);
      this.#send({ type: "tool.result", result: { content: [{ type: "text", text: message }] }, display: null });
      this.#send({ type: "tool.messages", messages: json(this.#agent.toolMessages()) });
      throw error;
    }
  }

  /* ---------------------------------------------------------------- wiring */

  /** Subscribe to Agent events and install this session's question bridge.
   * @param {() => void} [onQuestionChange] Pending-response status callback.
   * @returns {void}
   */
  #subscribe(onQuestionChange) {
    const origin = this.#agent;
    // Response-stream events (start/text/thinking/toolcall/done/error) are
    // the same set Agent bridges from IO; forward the deltas, and use
    // start/done/error as turn boundaries.
    for (const [, event] of EVENT_CALLBACKS) {
      this.#handles.push(origin.onEvent(event, (value = {}) => this.#onResponse(event, value)));
    }
    this.#handles.push(origin.onEvent(EVENT.THROTTLED, ({ until }) => this.#send({ type: "turn.throttled", until })));
    this.#handles.push(origin.onEvent(EVENT.CLOSED, () => this.#send({ type: "turn.throttled", until: null })));
    this.#handles.push(origin.onEvent(EVENT.TOOL_EXECUTE, (call) => this.#send({ type: "tool.execute", call: json(call) })));
    this.#handles.push(origin.onEvent(EVENT.TOOL_DATA, ({ call, chunk }) => this.#send({ type: "tool.data", call: json(call), chunk: String(chunk ?? "") })));
    // Image bytes travel by media URL, never inside the live packet.
    this.#handles.push(origin.onEvent(EVENT.TOOL_RESULT, ({ result, display, duration }) => {
      this.#send({ type: "tool.result", result: json(withoutBytes(result)), display: json(display), attachments: this.#resultAttachments(result), duration });
      this.#send({ type: "tool.messages", messages: json(origin.toolMessages()) });
    }));
    this.#handles.push(origin.onEvent(EVENT.CONTEXT_REPLACED, () => {
      this.#history = this.#replay();
      this.#send({ type: "history", history: this.historySnapshot() });
    }));
    this.#handles.push(origin.onEvent(EVENT.SENT_MESSAGE, (message) => {
      this.#history = this.#replay();
      this.#send({ type: "chat.user", message: { role: "user", text: messageText(message), attachments: this.#lastUserAttachments() } });
      this.#send({ type: "chat.queue", messages: this.pendingSnapshot() });
    }));
    this.#questionDispose = questionBridgeInstall(origin, this.#questionBridge(), onQuestionChange);
  }

  /** Translate one Agent response event into session packets and update replay state.
   * @param {string} event - Agent response event identifier.
   * @param {object} value - Event payload (defaults to an empty object at subscription).
   * @returns {void}
   */
  #onResponse(event, value) {
    if (TOOL_CALL_EVENTS.has(event)) {
      if (this.#current) { this.#current.done = true; this.#current = null; }
      const phase = event === EVENT.TOOL_CALL_START ? "start" : event === EVENT.TOOL_CALL_END ? "end" : "delta";
      // `text` stays the compact display fragment; name/callId/index/args
      // let the client build one live card per call (a batch of parallel
      // calls streams interleaved, keyed by the provider content index).
      this.#send({
        type: `tool.call.${phase}`, text: toolCallText(value),
        ...(typeof value?.name === "string" ? { name: value.name } : {}),
        ...(typeof value?.callId === "string" ? { callId: value.callId } : {}),
        ...(Number.isInteger(value?.contentIndex) ? { index: value.contentIndex } : {}),
        ...(value?.arguments !== undefined ? { args: typeof value.arguments === "string" ? value.arguments : json(value.arguments) } : {}),
      });
      return;
    }
    const kind = RESPONSE_KIND[event];
    if (kind) {
      if (!this.#current || this.#current.kind !== kind) {
        if (this.#current) this.#current.done = true; // thinking → text: the earlier block is complete
        this.#current = { kind, text: "", done: false };
        this.#history.push(this.#current);
      }
      const text = String(value.text ?? value.delta ?? "");
      this.#current.text += text;
      this.#send({ type: "turn.delta", kind, text });
      return;
    }
    if (event === EVENT.REQUEST_START) {
      this.#running = true;
      const history = this.#replay();
      // The context shrank since the last turn settled (a failed response
      // the user continued past was retracted — Context.errorPop): the
      // browser's transcript still shows it, so resync it.
      const shrank = history.length < this.#history.length;
      this.#history = history;
      if (shrank) this.#send({ type: "history", history: this.historySnapshot() });
      this.#current = null;
      // `busy` refreshes the viewed-agent activity indicators (Stop button,
      // composer animation): busy flips BEFORE the request's first START, so
      // listeners relying on turn.start alone read the state one request
      // stale (fixed by the server's per-agent request-event sessions refresh).
      this.#send({ type: "turn.start", status: this.statusSnapshot(), busy: true });
      return;
    }
    if (event === EVENT.REQUEST_DONE || event === EVENT.REQUEST_ERROR) {
      this.#running = false;
      if (this.#current) this.#current.done = true;
      this.#current = null;
      // Prefer the Agent-owned context once it holds the assembled turn: its
      // blocks carry message indexes (edit/delete/view controls on replay).
      // The event cache stays when a terminal left no assembled message.
      const settled = this.#replay();
      if (settled.length >= this.#history.length) this.#history = settled;
      // busy mirrors the Agent at this instant: with pending queued or a
      // tool round still ahead, the turn continues, so activity indicators
      // must stay lit instead of flickering off between requests.
      // Deltas are only a preview: a provider's assembled final content can
      // differ in text, block boundaries, or Markdown delimiters. Reconcile
      // before declaring the request complete so every attached view paints
      // the authoritative content rather than its last streamed fragment.
      this.#send({ type: "turn.end", history: this.historySnapshot(), terminal: { type: value.type ?? (event === EVENT.REQUEST_DONE ? "done" : "error"), ...(value.error ? { error: String(value.error) } : {}), ...(value.kind ? { kind: String(value.kind) } : {}) }, pendingCount: this.#agent.pending.length, busy: this.#agent.busy === true && !this.#agent.throttledUntil, status: this.statusSnapshot() });
    }
  }

  /* ------------------------------------------------------------- questions */

  /** Create the ask/timeout adapter used by Agent interactive tools.
   * @returns {{ask: (questions: *) => Promise<*>, timeout: () => void}} Bridge that emits question packets and resolves pending asks.
   */
  #questionBridge() {
    const session = this;
    return {
      ask(questions) {
        return new Promise((resolve) => {
          const requestId = `q${++session.#requestId}`;
          const payload = json(questions);
          session.#pending.set(requestId, { resolve, questions: payload });
          session.#send({ type: "question.open", requestId, questions: payload });
        });
      },
      // Agent invokes this before it reports an interactive tool timeout.
      // Refuse all pending asks and retract their dialogs so a stale browser
      // response cannot resume a completed worker tool call.
      timeout() {
        if (session.#pending.size === 0) return;
        for (const { resolve } of session.#pending.values()) resolve(null);
        session.#pending.clear();
        session.#send({ type: "question.close" });
      },
    };
  }

  /** Resolve (answers array) or refuse (null) one open question.
   * @param {string} requestId - Identifier of the pending question.
   * @param {*|null} answers - Answers to resolve with, or null to refuse.
   * @returns {boolean} Whether a matching pending question was resolved.
   */
  answerQuestion(requestId, answers) {
    const pending = this.#pending.get(requestId);
    if (!pending) return false;
    this.#pending.delete(requestId);
    // Every other view of this agent drops its copy of the dialog.
    this.#send({ type: "question.close", requestId });
    pending.resolve(answers);
    return true;
  }

  /* ------------------------------------------------------------------ turns */

  /** Submit exactly one user message (text first, then attachments) and ensure the run loop drains.
   * @param {string} text - Message text; may be empty when attachments are provided.
   * @param {Array<{name:string, bytes:Uint8Array}>} [attachments=[]] - Files to append as binary content.
   * @returns {void}
   * @throws {TypeError} If neither text nor attachments produce content.
   */
  submit(text, attachments = []) {
    const content = [];
    if (text) content.push(...messageUser(text).content);
    for (const attachment of attachments) content.push(contentBinary(attachment.name, attachment.bytes));
    if (!content.length) throw new TypeError("message requires text or attachment");
    const message = { type: MessageType.User, content };
    void this.#agent.send(message).catch(() => {}); // #drain reports the terminal error
    this.#history = this.#replay();
    const messages = this.pendingSnapshot();
    if (messages.length) this.#send({ type: "chat.queue", messages });
    if (!this.#running) void this.#drain();
  }

  /** Request cancellation of the Agent's current run.
   * @returns {void}
   */
  cancel() { this.#agent.cancel()?.catch((error) => errorLog("web turn cancellation", error)); }

  /** Remove every Agent-owned queued message and return its combined text
   * for editable-draft recall (matching TUI Option+Up semantics).
   * @returns {{text:string, messages:string[]}} Removed text for draft recall and current queue snapshot.
   */
  unqueue() {
    const messages = this.#agent.pendingPop();
    const text = messages.map(messageText).filter(Boolean).join("\n\n");
    this.#send({ type: "chat.queue", messages: this.pendingSnapshot() });
    return { text, messages: this.pendingSnapshot() };
  }

  /** Return pending Agent messages as nonempty text strings.
   * @returns {string[]} Pending message text.
   */
  pendingSnapshot() { return this.#agent.pending.map(messageText).filter(Boolean); }

  /** Clear this Agent's session in place (/session-delete!): drop every
   *  message, flush the store, refresh replay history, and return prior count.
   * @returns {number} Number of context messages before clearing.
   */
  clear() {
    const count = this.#agent.context.length;
    if (count > 0) this.#agent.context.rollback(0);
    this.#agent.context.flush();
    this.#history = this.#replay();
    return count;
  }

  /** Refresh replay cache from Agent-owned context after a command edits
   *  context outside a turn.
   * @returns {void}
   */
  refresh() { this.#history = this.#replay(); }

  /** Re-activate the Agent over its current context (no new message),
   *  draining its queue if no session run is active.
   * @returns {void}
   */
  continue() { if (!this.#running) void this.#drain(); }

  /** Drain pending work with one Agent.run() at a time, rechecking after
   *  settlement for newly queued messages; thrown failures become terminal packets.
   * @returns {Promise<void>} Resolves when the drain attempt finishes or reports its failure.
   */
  async #drain() {
    if (this.#running) return;
    try {
      let terminal = await this.#agent.run();
      while (terminal?.type === "done" && this.#agent.pending.length > 0) {
        terminal = await this.#agent.run();
      }
    } catch (error) {
      // A run that throws (e.g. no usable endpoint) never reaches DONE/ERROR:
      // report it as the turn's terminal so every view clears its activity
      // indicators and shows the failure in the transcript.
      this.#running = false;
      if (this.#current) this.#current.done = true;
      this.#current = null;
      const message = error?.message ?? String(error);
      this.#send({ type: "turn.end", terminal: { type: "error", error: message }, pendingCount: this.#agent.pending.length, busy: this.#agent.busy === true && !this.#agent.throttledUntil, status: this.statusSnapshot() });
    }
  }

  /** Detach every listener, refuse outstanding questions, and clear packet
   *  destinations so a clean close never leaves a tool call hanging.
   * @returns {void}
   */
  dispose() {
    for (const handle of this.#handles) this.#agent.offEvent(handle);
    this.#handles = [];
    for (const { resolve } of this.#pending.values()) resolve(null);
    this.#pending.clear();
    this.#sinks.clear();
    this.#questionDispose?.();
  }
}

/** Image media types browsers render in `<img>`; other files stay name chips. */
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif", "image/svg+xml"]);
/** Content version per stored block: Context replaces blocks, never mutates them. */
const versions = new WeakMap();

/** @param {object} block - Content block. @returns {boolean} Whether it carries file bytes. */
const isFile = (block) => (block?.type === ContentType.Binary || block?.type === ContentType.Image) && typeof block.content === "string";

/** Media type of a block the browser may show inline.
 * @param {object} block - Content block.
 * @returns {string|null} Inline image media type, or null.
 */
function inlineImageType(block) {
  if (!isFile(block)) return null;
  const mime = mimeOf(block) ?? (block.type === ContentType.Image ? "image/png" : null);
  return INLINE_IMAGE_TYPES.has(mime) ? mime : null;
}

/** Short content hash that makes media URLs immutable across edits and rollbacks.
 * @param {object} block - File content block.
 * @returns {string} Hex hash of the block's base64 content, memoized per block.
 */
function mediaVersion(block) {
  let version = versions.get(block);
  if (version === undefined) { version = Bun.hash(block.content).toString(16); versions.set(block, version); }
  return version;
}

/** @param {string} base64 - Padded base64 text. @returns {number} Decoded byte count. */
const base64Bytes = (base64) => Math.floor(base64.length * 3 / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

/** Describe a message's file blocks for the transcript; images get a media URL.
 * @param {Array<object>} content - Message content blocks.
 * @param {number} messageIndex - Message position in context.
 * @param {string} mediaKey - Session media capability.
 * @returns {Array<{name: string, mime: string, size: number, url?: string}>} Attachment descriptors (no bytes).
 */
function attachmentsOf(content, messageIndex, mediaKey) {
  return content.flatMap((block, blockIndex) => (isFile(block) ? [fileDescriptor(block, messageIndex, blockIndex, mediaKey)] : []));
}

/** Describe one file block; images get a media URL.
 * @param {object} block - File content block.
 * @param {number} messageIndex - Message position in context.
 * @param {number} blockIndex - Inspector block index (content blocks, then display entries).
 * @param {string} mediaKey - Session media capability.
 * @returns {{name: string, mime: string, size: number, url?: string}} Attachment descriptor (no bytes).
 */
function fileDescriptor(block, messageIndex, blockIndex, mediaKey) {
  const mime = inlineImageType(block);
  const name = typeof block.filename === "string" ? block.filename : typeof block.name === "string" ? block.name : block.type;
  return {
    name, mime: mime ?? mimeOf(block) ?? "application/octet-stream", size: base64Bytes(block.content),
    ...(mime ? { url: `media/${mediaKey}/${messageIndex}/${blockIndex}/${mediaVersion(block)}` } : {}),
  };
}

/** Find a message's block by inspector index: content blocks, then tool display entries.
 * @param {object} message - Context message.
 * @param {number} blockIndex - Inspector block index.
 * @returns {*} The block or display entry, or undefined.
 */
function inspectorBlock(message, blockIndex) {
  const content = message?.content ?? [];
  if (blockIndex < content.length) return content[blockIndex];
  const displays = message?.display == null ? [] : Array.isArray(message.display) ? message.display : [message.display];
  return displays[blockIndex - content.length];
}

/** JSON-safe inspector data for a block, with file bytes replaced by a size note.
 * @param {*} block - Content block or display entry.
 * @returns {*} Copy safe to send to the browser.
 */
function inspectorData(block) {
  return isFile(block) ? json({ ...block, content: `<${base64Bytes(block.content)} bytes, base64 omitted>` }) : json(block);
}

/** Copy a tool result without file bytes (the browser fetches images by URL).
 * @param {object} result - Tool-result message.
 * @returns {object} Result whose file blocks omit `content`.
 */
function withoutBytes(result) {
  if (!Array.isArray(result?.content)) return result;
  return { ...result, content: result.content.map((block) => (isFile(block) ? { ...block, content: undefined } : block)) };
}

/** Project agent-owned context into the SPA's transcript shapes — the SAME
 *  kinds the live stream produces (user/text/thinking/tool-call/tool-answer/
 *  system), so replayed history and live turns render identically.
 * @param {Array<object>} context - Agent context messages; nullish input is treated as empty.
 * @param {string} mediaKey - Capability embedded in inline-image URLs.
 * @returns {object[]} Transcript blocks with message/block indexes where applicable.
 */
function historyOf(context, mediaKey) {
  const blocks = [];
  const names = new Map(); // callId -> tool name (a result may omit its name)
  for (const [messageIndex, message] of (context ?? []).entries()) {
    const content = message?.content ?? [];
    if (message.type === MessageType.User) {
      const attachments = attachmentsOf(content, messageIndex, mediaKey);
      blocks.push({ kind: "user", text: textOf(content), done: true, messageIndex, blockIndex: 0, editable: true, ...(attachments.length ? { attachments } : {}) });
    } else if (message.type === MessageType.System) {
      blocks.push({ kind: "system", text: textOf(content), done: true, messageIndex, blockIndex: 0, editable: true });
    } else if (message.type === MessageType.ToolResult) {
      const call = { name: message.name ?? names.get(message.callId) ?? "tool", callId: message.callId };
      const output = content.map((block) => (block?.type === ContentType.Text ? sanitizeText(String(block.text ?? ""), { markdown: true }) : "")).filter(Boolean).join("\n");
      const attachments = attachmentsOf(content, messageIndex, mediaKey);
      blocks.push({ kind: "tool-answer", text: { name: call.name, summary: "" }, tool: call, output, display: json(message.display ?? null), error: message.error === true, done: true, messageIndex, blockIndex: 0, ...(attachments.length ? { attachments } : {}) });
    } else if (message.type === MessageType.Assistant) {
      for (const [blockIndex, block] of content.entries()) {
        const ref = { messageIndex, blockIndex };
        if (block?.type === ContentType.Thinking) blocks.push({ kind: "thinking", text: String(block.text ?? ""), done: true, editable: true, ...ref });
        else if (block?.type === ContentType.Text) blocks.push({ kind: "text", text: String(block.text ?? ""), done: true, editable: true, ...ref });
        else if (isFile(block)) blocks.push({ kind: "text", text: "", done: true, attachments: [fileDescriptor(block, messageIndex, blockIndex, mediaKey)], ...ref });
        else if (block?.type === ContentType.ToolCall) {
          if (block.callId) names.set(block.callId, block.name);
          const args = typeof block.arguments === "string" ? block.arguments : JSON.stringify(json(block.arguments) ?? {});
          blocks.push({ kind: "tool-call", text: args, name: block.name ?? "tool", callId: block.callId, done: true, ...ref });
        }
      }
      // a failed response shows its error for as long as the message
      // exists — the same block a live turn.end error pushes; Retry
      // (continue) only while it is still the last message
      if (messageHasError(message)) {
        blocks.push({ kind: "error", text: messageErrorText(message), done: true, retry: messageIndex === context.length - 1, messageIndex, blockIndex: content.length });
      }
    }
  }
  const resources = (context ?? []).flatMap((message, messageIndex) => message?.type === "conversation-resources"
    ? [{ text: textOf(message.content ?? []), attachments: attachmentsOf(message.content ?? [], messageIndex, mediaKey) }] : []);
  if (resources.length && blocks.length) blocks[0].resources = resources;
  return blocks;
}

/** Concatenate a message's text blocks (user/system text lives in blocks).
 * @param {Array<object>} content - Content blocks to scan.
 * @returns {string} Concatenated text, ignoring non-text blocks.
 */
function textOf(content) {
  return content.map((block) => (block?.type === ContentType.Text ? String(block.text ?? "") : "")).join("");
}

/** Extract concatenated text from a message, treating missing content as empty.
 * @param {object} message - Message whose content is inspected.
 * @returns {string} Concatenated text blocks.
 */
function messageText(message) { return textOf(message?.content ?? []); }

/** Provider tool-call deltas vary in shape; preserve their useful textual
 * representation without leaking an unserializable provider object.
 * @param {*} value - Provider event value.
 * @returns {string} Best available textual representation, or an empty string.
 */
function toolCallText(value) {
  if (typeof value === "string") return value;
  if (typeof value?.text === "string") return value.text;
  if (typeof value?.delta === "string") return value.delta;
  if (typeof value?.name === "string") return value.name;
  if (value?.type === "tool_call_delta" && typeof value.arguments === "string") return value.arguments;
  return "";
}

/** Project message content to indexed inspector blocks, including tool display payloads.
 * @param {object} message - Agent context message.
 * @param {number} messageIndex - Position of the message in context.
 * @param {string} mediaKey - Session media capability for image previews.
 * @returns {object[]} JSON-safe inspector blocks; file blocks carry an `attachment` descriptor instead of bytes.
 */
function contextContent(message, messageIndex, mediaKey) {
  const file = (block, blockIndex) => (isFile(block) ? { attachment: fileDescriptor(block, messageIndex, blockIndex, mediaKey) } : {});
  const blocks = (message.content ?? []).map((block, blockIndex) => ({ ...contextBlock(message, block, messageIndex, blockIndex), ...file(block, blockIndex) }));
  if (message.type !== MessageType.ToolResult || message.display == null) return blocks;
  const displays = Array.isArray(message.display) ? message.display : [message.display];
  return blocks.concat(displays.map((display, displayIndex) => ({
    messageIndex,
    blockIndex: blocks.length + displayIndex,
    type: "display",
    viewerType: "tool display",
    ...(typeof message.name === "string" ? { name: message.name } : {}),
    text: isFile(display) ? null : toolDisplay(display)[0] ?? null,
    data: inspectorData(display),
    ...file(display, blocks.length + displayIndex),
  })));
}

/** Project one context block into the inspector's JSON-safe representation.
 * @param {object} message - Owning context message.
 * @param {object} block - Content block being projected.
 * @param {number} messageIndex - Position of the message in context.
 * @param {number} blockIndex - Position of the block in its message.
 * @returns {object} Indexed inspector block with viewer type and safe data.
 */
function contextBlock(message, block, messageIndex, blockIndex) {
  const type = viewerType(message.type, block?.type);
  // Tool blocks carry the tool's name for the block viewer's title.
  const name = type === "tool call" ? block?.name : type === "tool answer" ? message.name : undefined;
  return {
    messageIndex,
    blockIndex,
    type: block?.type,
    viewerType: type,
    ...(typeof name === "string" ? { name } : {}),
    text: typeof block?.text === "string" ? block.text : null,
    data: inspectorData(block),
  };
}

/** Map context message/block types to inspector viewer labels.
 * @param {*} messageType - Agent message type.
 * @param {*} blockType - Content block type.
 * @returns {string} Viewer label (system, user, thinking, tool call, tool answer, or assistant).
 */
function viewerType(messageType, blockType) {
  if (messageType === MessageType.System) return "system";
  if (messageType === MessageType.User) return "user";
  if (blockType === ContentType.Thinking) return "thinking";
  if (blockType === ContentType.ToolCall) return "tool call";
  if (messageType === MessageType.ToolResult) return "tool answer";
  return "assistant";
}

/** Deep JSON-safe copy (drops functions/symbols/undefined; tolerates cycles).
 * @param {*} value - Value to copy.
 * @param {WeakSet<object>} [seen=new WeakSet()] - Objects already visited in this copy.
 * @returns {*} JSON-compatible projection; cyclic references become null.
 */
function json(value, seen = new WeakSet()) {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => json(item, seen));
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "function" || typeof entry === "symbol" || entry === undefined) continue;
    out[key] = json(entry, seen);
  }
  return out;
}

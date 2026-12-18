/**
 * lib/unprotected.js — the last line of defence against lost work: errors no
 * caller handled are reported in detail and the process keeps running.
 *
 * Every report marks a defect at the place that let the error escape, so it is
 * verbose by design. Only process entry points (bin/scripts) install the
 * process-wide catch-all; libraries and embedding hosts keep their own policy.
 * Reports never include argv or an object's fields, which may hold credentials.
 */

import fs from "node:fs";
import { NAMES } from "./namespace.js";

const DETAILS = ["code", "errno", "syscall", "path", "address", "port", "status", "kind"];
const MAX_NESTING = 4;
const MAX_HELD = 200;

/** stderr by descriptor: a broken pipe throws here instead of emitting an error event. */
const stderrWrite = (text) => { fs.writeSync(2, text); };

let held = null; // {texts, dropped, notice} while a full-screen terminal owns the display
let last = { key: undefined, count: 0 };

function describe(error, indent = "", depth = 0) {
  if (!(error instanceof Error)) {
    if (error === null || typeof error !== "object") return `${indent}(not an Error) ${typeof error}: ${String(error).slice(0, 2000)}`;
    const message = typeof error.message === "string" ? `: ${error.message.slice(0, 2000)}` : "";
    return `${indent}(not an Error) ${error.constructor?.name ?? "object"}${message} {${Object.keys(error).slice(0, 20).join(", ")}}`;
  }
  const title = `${error.name}: ${error.message}`;
  const stack = String(error.stack ?? "");
  const lines = (stack.includes(error.message) ? stack : `${title}\n${stack}`).split("\n");
  const details = DETAILS.filter((key) => ["string", "number"].includes(typeof error[key])).map((key) => `${key}=${error[key]}`);
  if (details.length) lines.push(`details: ${details.join(" ")}`);
  let text = lines.map((line) => indent + line).join("\n");
  if (depth >= MAX_NESTING) return text;
  if (error.cause !== undefined) text += `\n${indent}caused by:\n${describe(error.cause, `${indent}  `, depth + 1)}`;
  if (Array.isArray(error.errors)) error.errors.slice(0, 10).forEach((item, index) => {
    text += `\n${indent}error ${index + 1} of ${error.errors.length}:\n${describe(item, `${indent}  `, depth + 1)}`;
  });
  return text;
}

function report(text, summary) {
  if (!held) { stderrWrite(text); return; }
  if (held.texts.length < MAX_HELD) held.texts.push(text); else held.dropped++;
  held.notice?.(summary);
}

/**
 * Report an error that escaped its handler. Never throws.
 * An error repeated back to back is counted instead of printed in full again.
 * @param {string} where The operation that let the error escape.
 * @param {*} error Thrown value or rejection reason.
 * @returns {void}
 */
export function errorLog(where, error) {
  try {
    const message = String(error?.message ?? error).slice(0, 500);
    const key = `${where}\n${error?.name}\n${message}`;
    last = key === last.key ? { key, count: last.count + 1 } : { key, count: 1 };
    const summary = `UNPROTECTED ERROR DETECTED: ${where}: ${message}`;
    if (last.count > 1) {
      // Doubling intervals keep a fault in a hot path from flooding the log.
      if (Number.isInteger(Math.log2(last.count))) report(`[${new Date().toISOString()}] ${summary} (${last.count} times in a row)\n`, summary);
      return;
    }
    report([
      "",
      `===== UNPROTECTED ERROR DETECTED: ${where} =====`,
      `${NAMES.Namespace} keeps running, but the operation that failed may be incomplete. Please report this.`,
      `time: ${new Date().toISOString()}  pid: ${process.pid}  uptime: ${Math.round(process.uptime())}s`,
      `version: ${NAMES.version}  bun: ${process.versions.bun ?? "-"}  platform: ${process.platform}-${process.arch}`,
      describe(error),
      "===== END OF UNPROTECTED ERROR =====",
      "",
    ].join("\n"), summary);
  } catch { /* reporting must never become the next failure */ }
}

/**
 * Hold reports while a full-screen terminal owns the display.
 * @param {(summary: string) => void} [notice] Receives one line per report, to show in the UI.
 * @returns {() => void} Idempotent release: prints held reports to stderr.
 */
export function errorLogHold(notice) {
  if (held) return () => {};
  const mine = held = { texts: [], dropped: 0, notice };
  const release = () => {
    if (held !== mine) return;
    held = null;
    process.off("exit", release);
    try {
      for (const text of mine.texts) stderrWrite(text);
      if (mine.dropped) stderrWrite(`${mine.dropped} more unprotected error reports were dropped\n`);
    } catch { /* stderr is gone */ }
  };
  process.on("exit", release);
  return release;
}

/**
 * Keep this process alive through uncaught exceptions and unhandled rejections,
 * reporting each one. For process entry points only.
 * @returns {() => void} Remove the handlers.
 */
export function errorsCatchAll() {
  const thrown = (error) => errorLog("uncaught exception", error);
  const rejected = (reason) => errorLog("unhandled promise rejection", reason);
  process.on("uncaughtException", thrown);
  process.on("unhandledRejection", rejected);
  return () => { process.off("uncaughtException", thrown); process.off("unhandledRejection", rejected); };
}

/**
 * Call event listeners so one failure cannot stop the others or the emitter.
 * @param {Array<[number, Function]>|undefined} listeners Live registration list.
 * @param {*} value Payload.
 * @param {string} where Name of the event, for the report.
 * @param {(where: string, error: *) => void} [failed] Receives synchronous errors;
 *   one that throws makes the listener a veto. Rejections are always reported.
 * @returns {void}
 */
export function listenersCall(listeners, value, where, failed = errorLog) {
  for (const [, listener] of listeners ?? []) {
    try {
      const result = listener(value);
      if (typeof result?.then === "function") Promise.resolve(result).catch((error) => errorLog(where, error));
    } catch (error) { failed(where, error); }
  }
}

/** `failed` policy for events whose listeners may refuse the operation. */
export const listenerVeto = (_where, error) => { throw error; };

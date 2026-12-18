/** The Env settings the browser may edit. The browser never names a settings
 * path outside this table: keys that start processes, load code or redirect
 * files stay out of it. Labels, hints and units belong to the browser view. */
import { durationTry } from "../../util.js";
import { settingsWrite } from "../shared/endpoint-policy.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const boolean = Object.freeze({ kind: "boolean" });
const fraction = (min, max) => Object.freeze({ kind: "fraction", min, max });
const integer = (min, max = Number.MAX_SAFE_INTEGER) => Object.freeze({ kind: "integer", min, max });
const duration = (min) => Object.freeze({ kind: "duration", min, max: DAY_MS });

/** Dotted settings path -> kind and accepted range (durations in milliseconds). */
export const SETTINGS_OPTIONS = Object.freeze({
  "web.collapse.thinking": boolean,
  "web.collapse.tools": boolean,
  "web.autocomplete": boolean,
  "context.autocompact": fraction(0, 0.99),
  "context.autocompactMax": integer(0),
  "context.cap": fraction(0.01, 1),
  "context.turn": fraction(0.01, 1),
  "tools.timeout": duration(1000),
  "tools.timeoutLimit": duration(1000),
  "tools.concurrency": integer(1),
  "web.limit.calls": integer(1),
  "web.limit.windowMs": duration(1),
  "maxActive": integer(0),
  "retry.attempts": integer(1),
  "retry.base": duration(1),
  "retry.max": duration(1),
});

const at = (value, key) => key.split(".").reduce((node, name) => node?.[name], value);

/** One raw settings value in the unit the browser edits.
 * @param {string} key - a SETTINGS_OPTIONS key.
 * @param {*} raw - effective stored value.
 * @returns {boolean|number|null|undefined} undefined when unset, null when the stored value is unusable.
 */
function optionValue(key, raw) {
  const { kind, min, max } = SETTINGS_OPTIONS[key];
  if (kind === "boolean") return raw !== false; // these all default to true
  if (raw === undefined || raw === null) return undefined;
  // Each value reads as its own consumer reads it: most counts must be real integers.
  if (kind === "integer" || key === "web.limit.windowMs") {
    const count = key === "maxActive" && raw === false ? 0 : key === "retry.attempts" ? Math.floor(Number(raw)) : raw;
    return Number.isSafeInteger(count) && count >= min && count <= max ? count : null;
  }
  if (kind === "duration") return durationTry(raw) ?? null;
  if (key === "context.autocompact" && typeof raw === "boolean") return raw ? 0.4 : 0;
  const number = typeof raw === "boolean" ? NaN : Number(raw);
  if (!Number.isFinite(number) || number < 0) return null;
  const share = number > 1 ? number / 100 : number; // above 1 means a percentage
  if (key === "context.autocompact") return share >= 1 ? 0 : share;
  return share > 0 ? Math.min(share, 1) : null;
}

/** Describe every editable setting for the browser.
 * @param {object} env - Env owning the settings.
 * @param {object} settings - effective settings snapshot of that Env.
 * @returns {Object<string, {kind: string, min?: number, max?: number, value?: boolean|number|null, source?: "run"|"project"|"user"}>}
 * `value` null: the stored value is invalid. `source`: see `env.settingsScope()`.
 */
export function settingsOptions(env, settings) {
  return Object.fromEntries(Object.entries(SETTINGS_OPTIONS).map(([key, spec]) => {
    return [key, { ...spec, value: optionValue(key, at(settings, key)), source: env.settingsScope(key.split(".")) }];
  }));
}

const known = (key) => { if (!Object.hasOwn(SETTINGS_OPTIONS, key)) throw new TypeError(`"${key}" cannot be edited here`); };

/** Validate a whole change, then apply it to the live settings (saving is asynchronous).
 * @param {object} env - Env whose settings change.
 * @param {Object<string, boolean|number>} change - dotted key -> value.
 * @returns {void}
 * @throws {TypeError} For an unknown key or a value outside its range; nothing is written.
 */
export function settingsOptionsSet(env, change) {
  for (const [key, value] of Object.entries(change)) {
    known(key);
    const { kind, min, max } = SETTINGS_OPTIONS[key];
    if (kind === "boolean") {
      if (typeof value !== "boolean") throw new TypeError(`${key} must be true or false`);
      continue;
    }
    const numeric = kind === "fraction" ? Number.isFinite(value) : Number.isSafeInteger(value);
    if (!numeric || value < min || value > max) throw new TypeError(`${key} must be ${kind === "fraction" ? "a number" : "a whole number"} from ${min} to ${max}`);
  }
  for (const [key, value] of Object.entries(change)) settingsWrite(env, key.split("."), value);
}

/** Remove a stored value, revealing the next source or the default (saving is asynchronous).
 * @param {object} env - Env whose settings change.
 * @param {string} key - a SETTINGS_OPTIONS key.
 * @param {"project"|"user"} source - who holds the value the user chose to remove.
 * @returns {void}
 * @throws {TypeError} For an unknown key, or when that source no longer holds the value: another one is never removed instead.
 */
export function settingsOptionReset(env, key, source) {
  known(key);
  const path = key.split(".");
  if (!["project", "user"].includes(source) || env.settingsScope(path) !== source) throw new TypeError("this value changed meanwhile; nothing was removed");
  settingsWrite(env, path, undefined);
}

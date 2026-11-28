/** Request classification shared by web-fetch and the provider-shadow dispatcher. */

/** Normalize a supplied HTTP method; omitted means GET, invalid types return empty. */
export function webFetchMethod(method) {
  return method === undefined ? "GET" : typeof method === "string" ? method.trim().toUpperCase() : "";
}

/** True for safe HTTP methods; invalid values fail closed. */
export function webFetchSafeMethod(method) {
  return ["GET", "HEAD", "OPTIONS"].includes(webFetchMethod(method));
}

function hasTarget(target) {
  return target !== undefined && target !== null && target !== false && target !== "" && !(typeof target === "string" && ["", "none"].includes(target.trim().toLowerCase()));
}

/**
 * Whether web-fetch arguments require the package client for exact HTTP/file semantics.
 * Invalid HTTP options also bypass providers so validation runs before network work.
 * @param {object} [args={}] Tool arguments; not mutated or retained.
 * @returns {boolean} True for saves, raw/local reads, or custom HTTP options.
 */
export function webFetchRequiresPackage(args = {}) {
  return hasTarget(args?.target) || (args?.raw !== undefined && args.raw !== false)
    || /^file:\/\//i.test(args?.url ?? "")
    || webFetchMethod(args?.method) !== "GET" || args?.headers !== undefined || args?.body !== undefined;
}

/**
 * Classify HTTP and file mutation risk; invalid methods fail closed.
 * @param {object} [args={}] Tool arguments; not mutated or retained.
 * @returns {boolean} True only for unsaved GET, HEAD, or OPTIONS (default GET).
 */
export function webFetchReadOnly(args = {}) {
  return !hasTarget(args?.target) && webFetchSafeMethod(args?.method);
}

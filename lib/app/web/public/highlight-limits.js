const LOCAL_LIMIT = 2 * 1024 * 1024;
const ENHANCED_LIMIT = 1024 * 1024;

/** Determine highlighting eligibility using UTF-8 byte size (MiB), not string length.
 * @param {string} source Source code; not mutated or retained.
 * @returns {{local: boolean, enhanced: boolean}} Inclusive size-limit decisions.
 */
export function highlightEligibility(source) {
  const bytes = new TextEncoder().encode(source).byteLength;
  return { local: bytes <= LOCAL_LIMIT, enhanced: bytes <= ENHANCED_LIMIT };
}

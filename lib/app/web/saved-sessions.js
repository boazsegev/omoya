/** Bounded sidebar summaries and full-history search share one per-project cache. */
export const RECENT_SESSION_LIMIT = 10;

export { sessionMatches } from "./public/app/logic/sessions.js";

/** Cache listings until the owning project changes. Concurrent reads share a lookup.
 * @param {(limit: number) => Promise<object[]>} list Read newest-first saved summaries.
 * @returns {{invalidate: () => void, read: (options?: {all?: boolean}) => Promise<object[]>}} Cache API.
 */
export function createSavedSessionCache(list) {
  let recent;
  let all;
  return {
    invalidate() { recent = undefined; all = undefined; },
    async read({ all: full = false } = {}) {
      if (all) return await all;
      if (full) {
        const lookup = list(Infinity);
        all = lookup;
        try { return await lookup; }
        catch (error) { if (all === lookup) all = undefined; throw error; }
      }
      if (!recent) {
        const lookup = list(RECENT_SESSION_LIMIT + 1);
        recent = lookup;
        try { return await lookup; }
        catch (error) { if (recent === lookup) recent = undefined; throw error; }
      }
      return await recent;
    },
  };
}

/** Saved-session list grouping: one group per displayed project. */
import { viewProjects } from "./agents.js";

/** Whether a saved session contains every whitespace-separated term in a lowercase filter query. */
export function sessionMatches(item, query) {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (!terms.length) return true;
  const haystack = `${item.id} ${item.name ?? ""} ${item.agent ?? ""} ${item.preview ?? ""}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

/** Merge a project-local saved-list patch without disturbing other projects.
 * Stale query responses cannot replace the currently searched list.
 * @param {object} current Existing session state (not mutated).
 * @param {object} packet Sessions packet.
 * @param {string} query Current search text.
 * @returns {object} Saved-list state fields.
 */
export function savedSessionPatch(current, packet, query) {
  if (!Array.isArray(packet.recent) || packet.query !== undefined && packet.query !== query) return { recent: current.recent, more: current.more ?? {}, ...(current.totals ? { totals: current.totals } : {}) };
  const recent = packet.project === undefined ? packet.recent : [...current.recent.filter((item) => item.project !== packet.project), ...packet.recent];
  const more = packet.project === undefined ? packet.more ?? {} : { ...current.more, ...packet.more };
  const totals = packet.project === undefined ? packet.totals : current.totals || packet.totals ? { ...current.totals, ...packet.totals } : undefined;
  return { recent, more, ...(totals ? { totals } : {}) };
}

/**
 * Group saved sessions by displayed project, projects sorted alphabetically.
 * The all-projects view displays every served project, a group view its members, a project view only its own.
 * @param {{recent: Array<object>, projects: Array<{name: string, path: string, current?: boolean, groups?: string[]}>, scope: string, group?: string|null, query?: string}} view
 * @returns {Array<{name: string, path: string, total: number, items: Array<object>}>} `total`: the project's
 *   saved sessions; `items`: those matching `query`.
 */
export function sessionGroups({ recent, projects, scope, group = null, query = "", totals = {} }) {
  const needle = query.trim().toLowerCase();
  return viewProjects({ projects, scope, group })
    .map((project) => {
      const own = recent.filter((item) => item.project === project.path);
      return { name: project.name, path: project.path, total: totals[project.path] ?? own.length, items: needle ? own.filter((item) => sessionMatches(item, needle)) : [...own] };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

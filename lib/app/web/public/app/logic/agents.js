/** Agent identity across projects: names are unique per project only. */
import { aggregateState } from "../../format.js";

/** Whether two agent snapshots name the same agent. */
export function sameAgent(a, b) { return Boolean(a && b) && a.id === b.id && a.project === b.project; }

/** A Map key for per-agent client state (drafts). */
export function agentKey(agent) { return agent?.id ? `${agent.project ?? ""}\n${agent.id}` : null; }

/** Packet fields addressing `agent` (its project lets the all-projects view reach it). */
export function agentRef(agent) { return { agentId: agent.id, ...(agent.project ? { project: agent.project } : {}) }; }

/**
 * The projects a view shows: every served project (the all-projects view),
 * a group's members (a group view), or the current project (a project view).
 * @param {{projects: Array<{path: string, current?: boolean, groups?: string[]}>, scope: string, group?: string|null}} view
 * @returns {Array<object>} the shown project records, in served order.
 */
export function viewProjects({ projects, scope, group }) {
  if (scope === "all") return projects;
  if (scope === "group") return projects.filter((item) => item.groups?.includes(group));
  return projects.filter((item) => item.current);
}

/** The project name of an agent while several projects are visible (a multi-project view), else null. */
export function agentProjectLabel(agent, view) {
  if (view.scope === "project" || viewProjects(view).length < 2) return null;
  return view.projects.find((item) => item.path === agent.project)?.name ?? null;
}

/** An agent's display name: `<project>/<agent>` while several projects are visible, else its name. */
export function agentDisplayName(agent, view) {
  const name = agent.name || agent.id;
  const project = agentProjectLabel(agent, view);
  return project ? `${project}/${name}` : name;
}

/** The name of the folder an agent was moved to (its project's name, else the last path part), or null in its own project. */
export function agentFolderLabel(agent, projects) {
  if (!agent.folder) return null;
  return projects.find((item) => item.path === agent.folder)?.name ?? agent.folder.split("/").filter(Boolean).at(-1) ?? agent.folder;
}

/** Whether choosing the project at `path` would change where an agent works. */
export function canWorkIn(agent, path) { return (agent.folder ?? agent.project) !== path; }

/**
 * Sort root display snapshots by name, preserving the server's worker activity order.
 * @param {Array<object>} agents Agent snapshot (not mutated or retained).
 * @returns {Array<object>} New root snapshots sorted by name; children retain activity order.
 */
export function sortedAgents(agents) {
  return agents.map((agent) => ({ ...agent, children: agent.children ?? [] }))
    .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
}

/** An agent tree flattened, parent before children, without recursive subtree copies. */
export function agentTree(agent) {
  const flattened = [];
  const stack = [agent];
  while (stack.length) {
    const current = stack.pop();
    flattened.push(current);
    const children = current.children ?? [];
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
  }
  return flattened;
}

/** Whether any agent in a tree matches, stopping at the first match. */
export function agentTreeSome(agent, predicate) {
  const stack = [agent];
  while (stack.length) {
    const current = stack.pop();
    if (predicate(current)) return true;
    const children = current.children ?? [];
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
  }
  return false;
}

/**
 * The agents another one may be moved under: every agent shown except itself, its descendants, and its current parent.
 * @param {Array<object>} agents Root snapshots with children.
 * @param {object} agent The agent to move.
 * @returns {Array<object>}
 */
export function parentChoices(agents, agent) {
  const all = agents.flatMap(agentTree);
  const current = all.find((item) => sameAgent(item, agent));
  if (!current) return [];
  const family = agentTree(current);
  const parent = parentOf(agents, current);
  return all.filter((item) => item !== parent && !family.includes(item));
}

/** The shown parent of an agent, or undefined (independent, or its parent's project is not shown). */
export function parentOf(agents, agent) {
  return agents.flatMap(agentTree).find((item) => (item.children ?? []).some((child) => sameAgent(child, agent)));
}

/** An agent snapshot's state: "working" while it runs a turn, else its reported state. */
function agentState(agent) { return agent.busy ? "working" : agent.state ?? "idle"; }

/**
 * Group running root agents (with their linked children) by project, projects
 * sorted alphabetically; only projects with running agents appear.
 * @param {{agents: Array<object>, projects: Array<{name: string, path: string}>}} view
 * @returns {Array<{name: string, path: string, total: number, state: string, items: Array<object>}>}
 *   `total`: the project's agents, children included; `state`: their aggregate ("working" > "disconnected" > "idle").
 */
export function agentGroups({ agents, projects }) {
  const groups = new Map();
  for (const agent of agents) {
    const path = agent.project ?? "";
    if (!groups.has(path)) groups.set(path, { name: projects.find((item) => item.path === path)?.name ?? path, path, items: [] });
    groups.get(path).items.push(agent);
  }
  return [...groups.values()]
    .map((group) => { const all = group.items.flatMap(agentTree); return { ...group, total: all.length, state: aggregateState(all.map(agentState)) }; })
    .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

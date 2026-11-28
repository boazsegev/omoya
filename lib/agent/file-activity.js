import { resolve, relative, isAbsolute } from "node:path";

const activityByAgent = new WeakMap();

/** Record successful explicit file-tool accesses; paths are copied, never retained as objects. */
export function recordFileActivity(name, args, context) {
  const agent = context?.agent;
  const folder = agent?.folder;
  if (!folder) return;
  if (!activityByAgent.has(agent)) activityByAgent.set(agent, { read: new Set(), changed: new Set() });
  const { read: readFiles, changed: changedFiles } = activityByAgent.get(agent);
  const add = (set, path) => { if (typeof path === "string" && path) set.add(resolve(folder, path)); };
  if (name === "file-read") add(readFiles, args?.path);
  if (["file-write", "file-edit", "file-edit-undo"].includes(name)) add(changedFiles, args?.path);
  if (name === "file-splice") {
    add(readFiles, args?.source?.path);
    add(changedFiles, args?.target?.path);
  }
}

/** Return sorted project-relative snapshots of the selected agent’s explicit file accesses. */
export function projectFileActivity(root, agent) {
  const { read: readFiles, changed: changedFiles } = activityByAgent.get(agent) ?? { read: [], changed: [] };
  const paths = (set) => [...set].map((path) => relative(resolve(root), path))
    .filter((path) => path && path !== ".." && !path.startsWith("../") && !path.startsWith("..\\") && !isAbsolute(path)).sort();
  return { read: paths(readFiles), changed: paths(changedFiles) };
}

/** Library-free ownership of the supervisor's detached process groups. */
import { spawn } from "node:child_process";

const children = new Set();
let timer;
function signal(child, name) {
  try { process.kill(-child.pid, name); }
  catch { try { child.kill(name); } catch { /* already exited */ } }
}
function kill() {
  for (const child of children) signal(child, "SIGKILL");
}
process.once("exit", kill);

/** Spawn an owned detached child; reap remaining group members at leader exit. */
export function daemonSpawn(file, args, options = {}) {
  const child = spawn(file, args, { ...options, detached: true });
  children.add(child);
  const release = () => {
    children.delete(child);
    if (children.size === 0) { clearTimeout(timer); timer = undefined; }
  };
  child.once("exit", () => { signal(child, "SIGKILL"); release(); });
  child.once("close", release);
  child.once("error", release);
  return child;
}

/** Ask children to exit; force surviving groups down after one bounded grace period. */
export function daemonStop() {
  for (const child of children) signal(child, "SIGTERM");
  if (children.size && timer === undefined) timer = setTimeout(() => { timer = undefined; kill(); }, 1000);
}

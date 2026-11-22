import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { processSpawn } from "../lib/sandbox/processes.js";
import { daemonSpawn, daemonStop } from "../bin/scripts/daemon-processes.js";

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function gone(pid) {
  for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(20);
  return !alive(pid);
}

test("daemon shutdown escalates when a child ignores SIGTERM", async () => {
  const child = daemonSpawn("bash", ["-c", "trap '' TERM; echo ready; while :; do sleep 1; done"], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((resolve) => child.stdout.once("data", resolve));
  const closed = new Promise((resolve) => child.once("close", resolve));
  const before = Date.now();
  try {
    daemonStop();
    await closed;
    expect(Date.now() - before).toBeLessThan(2500);
    expect(await gone(child.pid)).toBe(true);
  } finally { try { process.kill(-child.pid, "SIGKILL"); } catch {} }
});

test("host process exit kills its detached sandbox children", async () => {
  const source = `import { processSpawn } from './lib/sandbox/processes.js'; const child = processSpawn('sleep', ['30'], {stdio:'ignore'}); console.log(child.pid); setTimeout(() => process.exit(0), 100);`;
  const host = spawn(process.execPath, ["--eval", source], { cwd: process.cwd(), stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  host.stdout.on("data", (chunk) => { output += chunk; });
  await new Promise((resolve) => host.once("close", resolve));
  const pid = Number(output.trim());
  try { expect(pid).toBeGreaterThan(0); expect(await gone(pid)).toBe(true); }
  finally { try { process.kill(pid, "SIGKILL"); } catch {} }
});

test("a completed group leader cannot leave redirected descendants running", async () => {
  const child = processSpawn("bash", ["-c", "sleep 30 >/dev/null 2>&1 & echo $!; sleep 0.1"], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  await new Promise((resolve) => child.once("close", resolve));
  const pid = Number(output.trim());
  try { expect(pid).toBeGreaterThan(0); expect(await gone(pid)).toBe(true); }
  finally { try { process.kill(pid, "SIGKILL"); } catch {} }
});

import { basename, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

/** Return copied Playwright launch args with a launch-owned persistent profile.
 * Explicit attachment/isolated modes are unchanged; no settings or profile data
 * are modified. Each invocation owns a distinct profile, including launches in the same process.
 * @param {string} command Executable name or path.
 * @param {string[]} args Launch arguments (not mutated).
 * @param {string} cwd Base for explicit relative profile paths.
 * @returns {string[]} Launch arguments for one MCP child launch.
 */
export function profileArgs(command, args = [], cwd = process.cwd()) {
  const executable = basename(command).replace(/\.(cmd|exe)$/i, "");
  const playwright = executable === "playwright-mcp" || args.some((arg) => /^@playwright\/mcp(?:@[^/]+)?$/.test(arg));
  if (!playwright || args.some((arg) => ["--isolated", "--extension", "--cdp-endpoint", "--config", "--help", "-h", "--version", "-V"].includes(arg) || arg.startsWith("--cdp-endpoint=") || arg.startsWith("--config="))) return [...args];
  const result = [...args];
  const index = result.findIndex((arg) => arg === "--user-data-dir" || arg.startsWith("--user-data-dir="));
  const suffix = `-${process.pid}-${randomUUID()}`;
  if (index >= 0) {
    const inline = result[index].startsWith("--user-data-dir=");
    const value = inline ? result[index].slice("--user-data-dir=".length) : result[index + 1];
    if (!value || value.startsWith("--")) throw new Error("Playwright --user-data-dir requires a path");
    const path = resolve(cwd, value);
    const profile = `${path}${suffix}`;
    if (inline) result[index] = `--user-data-dir=${profile}`;
    else result[index + 1] = profile;
  } else {
    result.push("--user-data-dir", join(tmpdir(), `omoya-playwright${suffix}`));
  }
  return result;
}

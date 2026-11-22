import { test, expect } from "bun:test";
import { resolve } from "node:path";
import { profileArgs } from "../lib/env/mcp/profile.js";

test("independent Playwright launches have distinct profiles even within one process", () => {
  const args = profileArgs("playwright-mcp");
  expect(args[0]).toBe("--user-data-dir");
  expect(args[1]).toContain(`omoya-playwright-${process.pid}-`);
  expect(profileArgs("playwright-mcp")[1]).not.toBe(args[1]);
  const code = 'import { profileArgs } from "./lib/env/mcp/profile.js"; console.log(JSON.stringify(profileArgs("playwright-mcp")));';
  const child = Bun.spawnSync([process.execPath, "-e", code]);
  expect(child.exitCode).toBe(0);
  expect(JSON.parse(child.stdout.toString())[1]).not.toBe(args[1]);
});
test("explicit profile paths get unique launch suffixes without mutating config", () => {
  const input = ["--headless", "--user-data-dir", "./ai-tmp/profile"];
  const prefix = resolve(`ai-tmp/profile-${process.pid}-`);
  const first = profileArgs("playwright-mcp", input);
  const second = profileArgs("playwright-mcp", input);
  expect(first[2]).toStartWith(prefix);
  expect(second[2]).toStartWith(prefix);
  expect(second[2]).not.toBe(first[2]);
  expect(input[2]).toBe("./ai-tmp/profile");
  expect(profileArgs("playwright-mcp", ["--user-data-dir=./ai-tmp/profile"])[0]).toStartWith(`--user-data-dir=${prefix}`);
  expect(() => profileArgs("playwright-mcp", ["--user-data-dir"])).toThrow("requires a path");
});
test("attachment modes and unrelated servers are not rewritten", () => {
  for (const args of [["--isolated"], ["--extension"], ["--cdp-endpoint", "http://localhost:9222"], ["--config", "config.json"]]) expect(profileArgs("playwright-mcp", args)).toEqual(args);
  expect(profileArgs("other-mcp", ["--headless"])).toEqual(["--headless"]);
  expect(profileArgs("npx", ["-y", "@playwright/mcp@latest"])).toContain("--user-data-dir");
});

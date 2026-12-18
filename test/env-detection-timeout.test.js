import { expect, test } from "bun:test";
import Env from "../lib/env.js";
import { mkdtemp, rm } from "node:fs/promises";
import { detect, providerAdd } from "./env-internals.js";

for (const environmentOnly of [false, true]) {
test(`endpoint detection bounds uncooperative discovery (environment-only: ${environmentOnly})`, async () => {
  const root = await mkdtemp("./ai-tmp/detection-");
  const env = await Env.open(root, { dir: root, settingsDir: null, init: { providers: false, tools: false, detect: false, models: false } });
  let release;
  let signal;
  const pending = new Promise((resolve) => { release = resolve; });
  class Stalled {
    static detect(options) { signal = options.signal; return pending; }
  }
  if (environmentOnly) {
    Stalled.detectEnvironmentOnly = true;
    Stalled.detectEnvironment = () => pending;
  }
  providerAdd(env, "stalled", Stalled);
  let timer;
  try {
    const outcome = await Promise.race([
      detect(env, { timeout: 10 }).then(() => "finished"),
      new Promise((resolve) => { timer = setTimeout(() => resolve("blocked"), 100); }),
    ]);
    if (!environmentOnly) expect(signal.aborted).toBe(true);
    expect(outcome).toBe("finished");
  } finally {
    clearTimeout(timer);
    release({});
    await env.close();
    await rm(root, { recursive: true, force: true });
  }
});
}

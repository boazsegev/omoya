import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import Context from "../lib/context.js";
import { runCommand, catalog } from "../lib/app/web/commands.js";
import { createCommands } from "../lib/app/tui/commands.js";
import Agent from "../lib/agent.js";
import { testEnv } from "./fakes.js";

for (const surface of ["web", "tui"]) {
  test(`${surface} confirms project deletion and preserves other projects beyond the list limit`, async () => {
    mkdirSync("./ai-tmp", { recursive: true });
    const dir = resolve(mkdtempSync("./ai-tmp/project-delete-"));
    const env = await testEnv({ sessions: dir });
    const agent = await Agent.create({ env, context: [] });
    try {
      for (let i = 0; i < 55; i++) {
        const context = new Context({ id: `own-${i}`, dir, origin: env.folder });
        context.append(Context.messageUser("saved"));
        await context.close();
      }
      const other = new Context({ id: "other", dir, origin: resolve(dir, "other-project") });
      other.append(Context.messageUser("keep"));
      await other.close();
      const lines = [];
      const commands = surface === "tui" ? createCommands({ agent, log: (line) => lines.push(line), copy: () => false }) : null;
      const run = async () => surface === "web" ? runCommand(agent, "/session-delete-project!") : commands.handle("/session-delete-project!");
      agent.question = { ask: async () => [{ labels: ["Cancel"] }] };
      await run();
      expect(Context.list({ dir, limit: Infinity })).toHaveLength(56);
      agent.question = { ask: async (questions) => {
        expect(questions[0].question).toContain(env.folder);
        expect(questions[0].question).toContain("55 session file(s)");
        return [{ labels: ["Delete all"] }];
      } };
      await run();
      expect(Context.list({ dir, limit: Infinity }).map((item) => item.id)).toEqual(["other"]);
      await run();
      if (surface === "web") expect(catalog(agent).commands).toContain("/session-delete-project!");
    } finally {
      await agent.close();
    }
  });
}

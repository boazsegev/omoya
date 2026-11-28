import { test, expect } from "bun:test";
import Agent from "../lib/agent.js";
const { fileActivityRecord: recordFileActivity, fileActivity: projectFileActivity } = Agent;
import { resolve } from "node:path";

test("file activity remembers unique project files and separates splice source from target", () => {
  const root = resolve(`ai-cache/activity-${crypto.randomUUID()}`);
  const context = { agent: { folder: resolve(root, "agent") } };
  recordFileActivity("file-read", { path: "a.md" }, context);
  recordFileActivity("file-read", { path: "a.md" }, context);
  recordFileActivity("file-write", { path: "b.md" }, context);
  recordFileActivity("file-edit", { path: "b.md" }, context);
  recordFileActivity("file-edit-undo", { path: "c.md" }, context);
  recordFileActivity("file-splice", { source: { path: "source.md" }, target: { path: "target.md" } }, context);
  recordFileActivity("bash", { path: "ignored.md" }, context);
  expect(projectFileActivity(root, context.agent)).toEqual({ read: ["agent/a.md", "agent/source.md"], changed: ["agent/b.md", "agent/c.md", "agent/target.md"] });
  expect(projectFileActivity(resolve(root, "other"), context.agent)).toEqual({ read: [], changed: [] });
  expect(projectFileActivity(root, context.agent)).toEqual(projectFileActivity(root, context.agent));
});

 test("file activity never leaks between agents sharing a project or to unowned reads", () => {
  const root = resolve("ai-cache/isolated-activity");
  const a = { folder: root };
  const b = { folder: root };
  recordFileActivity("file-read", { path: "a.md" }, { agent: a });
  recordFileActivity("file-write", { path: "b.md" }, { agent: b });
  recordFileActivity("file-read", { path: "unowned.md" }, { env: { folder: root } });
  expect(projectFileActivity(root, a)).toEqual({ read: ["a.md"], changed: [] });
  expect(projectFileActivity(root, b)).toEqual({ read: [], changed: ["b.md"] });
  expect(projectFileActivity(root)).toEqual({ read: [], changed: [] });
});

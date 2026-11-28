import { test, expect } from "bun:test";
import { expandLinePrompts } from "../lib/app/shared/prompts.js";
import { createCommands } from "../lib/app/tui/commands.js";
import { runCommand } from "../lib/app/web/commands.js";

const prompts = new Map([["prefix", { body: "Before" }], ["postfix", { body: "After" }]]);
const input = "Please fix this\n/postfix details";
const expected = "Please fix this\nAfter\ndetails";
const agent = { env: { prompts: () => prompts } };

test("TUI fills multiline prompts without running later-line commands", async () => {
  let fill;
  const commands = createCommands({ agent, copy: () => {}, onFillInput: (text) => { fill = text; } });
  expect(await commands.handle(input)).toBe(true);
  expect(fill).toBe(expected);
  expect(await commands.handle("text\n/quit")).toBe(false);
});

test("web fills multiline prompts without running later-line commands", async () => {
  expect(await runCommand(agent, input)).toEqual({ fill: expected });
});

test("line prompts preserve text and expand prefix and postfix in one pass", () => {
  expect(expandLinePrompts("/prefix\nTask\n//postfix", prompts)).toBe("Before\nTask\nAfter");
  expect(expandLinePrompts("text /prefix\n/unknown\n/prefix/path", prompts)).toBe("text /prefix\n/unknown\n/prefix/path");
  expect(expandLinePrompts("/prefix", new Map([["prefix", { body: "/postfix" }], ...prompts].reverse()))).toBe("/postfix");
});

test("later-line completion offers prompts but not commands or tools", async () => {
  const { computeCompletions } = await import("../lib/app/tui/completion.js");
  const text = "Task\n/po";
  expect(computeCompletions(text, text.length, { prompts: ["/postfix"], commands: ["/pop"], shims: ["/power"] })).toEqual({ start: 5, end: text.length, candidates: ["/postfix"] });
});

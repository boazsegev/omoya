// Inline transcript scrolling over a long, soft-wrapped assistant answer (the
// reported case: a table plus a wrapped last paragraph). Two contracts:
// 1. every scroll step moves the viewport by exactly one row — no jump at
//    the transition from the live tail (offset 0) into scrolled history;
// 2. native scrollback + the live screen hold every laid-out row exactly
//    once — nothing dropped at the scrollback/live boundary — both for a
//    finished answer and one that streamed in.
import { describe, expect, test } from "bun:test";
import { GTUI } from "../lib/app/gtui/gtui.js";
import { createTheme } from "../lib/app/gtui/theme.js";
import { measureView } from "../lib/app/gtui/layout.js";
import { createInlineTerminalRenderer, inlineHostInternals } from "../lib/app/gtui/terminal-inline-host.js";
import { createTranscriptProjector } from "../lib/app/tui/transcript.js";
import { TerminalScreen } from "./terminal-screen.js";

const ANSWER = `Lorem ipsum dolor sit amet, **consectetur adipiscing elit**, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat:

| # | Lorem ipsum | Dolor sit | Amet consectetur |
|---|---|---|---|
| 1 | **Lorem ipsum – dolor** | Lorem ipsum dolor | Lorem ipsum dolor sit amet (lorem); consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua |
| 2 | **Dolor & Sit – Amet** | Dolor sit amet et | Ut enim ad minim veniam; quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat |
| 3 | **Amet & Lorem – Ipsum** | Amet lorem ipsum | Duis aute irure dolor in reprehenderit — in voluptate velit esse cillum dolore eu fugiat nulla pariatur |
| 4 | **Ipsum Dolor – Sit Amet** | Ipsum dolor amet | Excepteur sint occaecat cupidatat non proident; sunt in culpa qui officia deserunt mollit anim id est laborum |
| 5 | **Lorem Ipsum** | Lorem dolor sit amet | Sed ut perspiciatis unde omnis iste natus error sit voluptatem accusantium doloremque laudantium (totam rem aperiam) |

**Lorem ipsum dolor** sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt:
- **Loremipsumdolor** (Ipsum) — Lorem ipsum #1 dolor sit amet, consectetur adipiscing elit.
- **Dolor Ipsum** (Lorem) — Lorem ipsum #2, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.

**Lorem:**
- Lorem ipsum dolor sit amet — consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.
- Ut enim ad minim veniam 9 (lorem-ipsum) dolor sit amet 16–18, consectetur adipiscing elit.

Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua (lorem, ipsum, dolor), ut enim ad minim veniam quis nostrud exercitation ullamco laboris?
`;

const SIZES = [[40, 12], [60, 8], [80, 20], [100, 30], [120, 45]];
const theme = createTheme();
const plain = (rows) => rows.map((line) => line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trimEnd());
const blocks = (text, open = false) => [
  { type: "user", text: "lorem ipsum dolor sit", group: "message", section: "User", ordinal: 0 },
  { type: "text", text, open, group: "message", section: "Text", ordinal: 1 },
];
const root = (items, offset = 0) => GTUI.view.column({}, [
  GTUI.view.scroll({ id: "history", anchor: "end", offset, priority: 0 }, [GTUI.view.feed({ id: "feed", items })]),
  GTUI.view.text({ margin: 0, priority: 20 }, "BOTTOM"),
]);

function session(width, height) {
  const output = new TerminalScreen(width, height);
  const renderer = createInlineTerminalRenderer({ write: (bytes) => output.write(bytes), rows: () => height });
  const render = (node) => renderer.render(node, theme, { width, height });
  const screen = () => {
    const lines = output.text().split("\n");
    while (lines.length < height) lines.push("");
    return plain(lines.slice(0, lines.findIndex((line) => line.startsWith("BOTTOM"))));
  };
  const physical = () => {
    const lines = plain([...output.history, ...output.text().split("\n")]);
    return lines.slice(0, lines.findIndex((line) => line.startsWith("BOTTOM")));
  };
  return { render, screen, physical };
}

/** The whole feed laid out at the inline render width (one column short). */
function fullLayout(items, width) {
  const feed = GTUI.view.feed({ id: "all", items });
  const height = measureView(feed, { width: width - 1, height: 4096, theme }).height;
  return plain(inlineHostInternals.rowsFor(feed, width - 1, theme, undefined, height).rows);
}

const trimLeadingBlank = (rows) => { const out = rows.slice(); while (out[0] === "") out.shift(); return out; };

describe("inline transcript scrolling over a long soft-wrapped answer", () => {
  test("final Markdown repaint replaces streamed text even when live rows reached native scrollback", () => {
    const width = 40, height = 8;
    const projector = createTranscriptProjector();
    const streamed = session(width, height);
    const draft = Array.from({ length: 35 }, (_, index) => `draft ${index}`).join("\n");
    streamed.render(root(projector.project(blocks(draft, true))));
    const final = "**final** and $x^2$";
    const finalItems = projector.project(blocks(final));
    streamed.render(root(finalItems));
    const fresh = session(width, height);
    fresh.render(root(createTranscriptProjector().project(blocks(final))));
    expect(trimLeadingBlank(streamed.physical())).toEqual(trimLeadingBlank(fresh.physical()));
    expect(streamed.physical().join("\n")).not.toContain("draft 0");
  });

  for (const [width, height] of SIZES) {
    test(`${width}x${height}: each scroll step shifts the viewport by one row`, () => {
      const items = createTranscriptProjector().project(blocks(ANSWER));
      const tui = session(width, height);
      tui.render(root(items, 0));
      let previous = tui.screen();
      for (let offset = 1; offset < 40; offset++) {
        tui.render(root(items, offset));
        const current = tui.screen();
        if (current.join("\n") === previous.join("\n")) break; // clamped at the top
        expect(current.length).toBe(previous.length);
        expect(current.slice(1)).toEqual(previous.slice(0, -1));
        previous = current;
      }
    });

    test(`${width}x${height}: scrollback + screen hold every row once (finished and streamed)`, () => {
      const finished = createTranscriptProjector().project(blocks(ANSWER));
      const expected = trimLeadingBlank(fullLayout(finished, width));
      const done = session(width, height);
      done.render(root(finished));
      expect(trimLeadingBlank(done.physical())).toEqual(expected);

      const projector = createTranscriptProjector();
      const streamed = session(width, height);
      for (let at = 0; at < ANSWER.length; at += 97) streamed.render(root(projector.project(blocks(ANSWER.slice(0, at), true))));
      streamed.render(root(projector.project(blocks(ANSWER))));
      expect(trimLeadingBlank(streamed.physical())).toEqual(expected);
    });
  }
});

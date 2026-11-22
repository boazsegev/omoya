import { describe, expect, test } from "bun:test";
import { diagramRender } from "../lib/app/markdown/diagram.js";
import { simple, styled } from "./fixtures/mermaid-samples.js";

function svgExpect(source) {
  const svg = diagramRender(source);
  expect(typeof svg).toBe("string");
  expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg"');
  expect(svg).toContain('role="img"');
  expect(svg).toContain("<title>");
  expect(svg).toContain("<desc>");
  expect(svg).not.toMatch(/<(?:script|foreignObject|style|image|a)\b|\s(?:style|on\w+|href|id)="/i);
  expect(svg).not.toMatch(/(?:NaN|Infinity|undefined)/);
  return svg;
}

function flowGeometry(svg) {
  const nodes = [...svg.matchAll(/<g class="md-diagram-node"[^>]*>([\s\S]*?)<\/g>/g)].map((match) => {
    const body = match[1];
    const attributes = (tag) => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((attribute) => [attribute[1], attribute[2]]));
    const rectangle = /<rect\b[^>]*>/.exec(body);
    let left;
    let right;
    let top;
    let bottom;
    if (rectangle) {
      const box = attributes(rectangle[0]);
      left = Number(box.x);
      top = Number(box.y);
      right = left + Number(box.width);
      bottom = top + Number(box.height);
    } else {
      const polygon = attributes(/<polygon\b[^>]*>/.exec(body)[0]);
      const points = polygon.points.split(" ").map((point) => point.split(",").map(Number));
      left = Math.min(...points.map(([x]) => x));
      right = Math.max(...points.map(([x]) => x));
      top = Math.min(...points.map(([, y]) => y));
      bottom = Math.max(...points.map(([, y]) => y));
    }
    const label = [...body.matchAll(/<tspan[^>]*>(.*?)<\/tspan>/g)].map((line) => line[1]).join(" ");
    return { label, left, right, top, bottom, x: (left + right) / 2, y: (top + bottom) / 2 };
  });
  const routes = [...svg.matchAll(/<path class="md-diagram-edge" d="([^"]*)"/g)].map((match) => [...match[1].matchAll(/[ML] ([\d.-]+) ([\d.-]+)/g)].map((point) => point.slice(1).map(Number)));
  return { nodes, routes };
}

describe("strict builtin Mermaid flowcharts", () => {
  test("renders the basic Start-to-End diagram with accessible SVG", () => {
    const svg = svgExpect("flowchart TD\nA[Start] --> B[End]");
    expect(svg).toContain("Start");
    expect(svg).toContain("End");
    expect(svg).toContain('aria-label="Flowchart (TD)"');
    expect(svg).toContain("viewBox=");
    expect(svg).toContain("<path");
  });

  test("accepts every direction, both headers, three node shapes and chained labeled arrows", () => {
    for (const header of ["flowchart", "graph"]) {
      for (const direction of ["TD", "TB", "LR", "BT", "RL"]) {
        const svg = svgExpect(`${header} ${direction}; A[Start] -->|continue| B(Rounded) --> C{Ready?}; C --> D; D -->|again| A; A --> A`);
        expect(svg).toContain("continue");
        expect(svg).toContain("Rounded");
        expect(svg).toContain("Ready?");
        expect(svg).toContain('rx="16"');
        expect(svg).toContain("<polygon");
      }
    }
  });

  test("supports standalone nodes, forward references, blank lines and CRLF", () => {
    const svg = svgExpect('graph LR\r\n\r\nA --> B\r\nB["The end"]\r\nC(Isolated)\r\n');
    expect(svg).toContain("The end");
    expect(svg).toContain("Isolated");
    expect(diagramRender("graph TD\nA[One]\nA[One]")).not.toBeNull();
  });

  test("directions reverse actual node positions and output is deterministic", () => {
    function positions(direction) {
      const svg = svgExpect(`graph ${direction}\nA[First] --> B[Last]`);
      const first = /<text x="([\d.]+)" y="([\d.]+)"[^>]*><tspan[^>]*>First<\/tspan>/.exec(svg);
      const last = /<text x="([\d.]+)" y="([\d.]+)"[^>]*><tspan[^>]*>Last<\/tspan>/.exec(svg);
      expect(first).not.toBeNull();
      expect(last).not.toBeNull();
      return { first: first.slice(1).map(Number), last: last.slice(1).map(Number) };
    }
    for (const direction of ["TD", "TB", "BT", "LR", "RL"]) {
      const { first, last } = positions(direction);
      if (direction === "LR") expect(first[0]).toBeLessThan(last[0]);
      else if (direction === "RL") expect(first[0]).toBeGreaterThan(last[0]);
      else if (direction === "BT") expect(first[1]).toBeGreaterThan(last[1]);
      else expect(first[1]).toBeLessThan(last[1]);
    }
    const source = "flowchart TD\nA --> B";
    expect(diagramRender(source)).toBe(diagramRender(source));
  });

  test("renders the exact styled user sample with groups, classes, stadiums and dotted feedback", () => {
    const svg = svgExpect(styled);
    expect(svg).toContain('class="md-diagram-svg"');
    expect((svg.match(/class="md-diagram-group"/g) ?? []).length).toBe(3);
    expect((svg.match(/class="md-diagram-node"/g) ?? []).length).toBe(10);
    for (const label of ["✨ A new idea", "📝 Design", "🛠 Development", "🚀 Launch", "🎉 Celebrate!", "Needs work", "Not yet", "Looks good", "Yes!", "Next iteration"]) {
      expect(svg).toContain(label);
    }
    for (const color of ["#ede9fe", "#7c3aed", "#3b0764", "#dbeafe", "#2563eb", "#172554", "#fef3c7", "#d97706", "#451a03", "#dcfce7", "#16a34a", "#052e16", "#f5f3ff", "#a78bfa", "#eff6ff", "#60a5fa", "#f0fdf4", "#4ade80"]) {
      expect(svg).toContain(`="${color}"`);
    }
    expect(svg).toContain('stroke-width="3px"');
    expect(svg).toContain('stroke-width="2px"');
    expect((svg.match(/rx="22"/g) ?? []).length).toBe(2);
    expect(svg).toContain('stroke-dasharray="6 4"');
    expect(svg).toContain('fill="var(--surface-2, Canvas)"');
    expect(diagramRender(styled)).toBe(svg);
  });

  test("keeps the exact simple branching loop layered without serializing cycle descendants", () => {
    const svg = svgExpect(simple);
    const positions = flowGeometry(svg).nodes;
    const start = positions.find((node) => node.label === "Start");
    const decision = positions.find((node) => node.label === "Does the chart render?");
    const yes = positions.find((node) => node.label === "Looks good!");
    const no = positions.find((node) => node.label === "Check Mermaid support");
    const done = positions.find((node) => node.label === "Done");
    expect(start.y).toBeLessThan(decision.y);
    expect(decision.y).toBeLessThan(yes.y);
    expect(yes.y).toBe(no.y);
    expect(yes.x).not.toBe(no.x);
    expect(done.y).toBeGreaterThan(yes.y);
    expect(svg).toBe(diagramRender(simple));
  });

  test("routes branching, skip, feedback and self arrows outside unrelated node bounds in every direction", () => {
    for (const direction of ["TD", "TB", "BT", "LR", "RL"]) {
      for (const source of [simple, styled, "flowchart TD\nA --> B --> C --> D\nA --> D\nD --> B\nB --> B"]) {
        const svg = svgExpect(source.replace(/flowchart (?:TD|TB)/, `flowchart ${direction}`));
        const { nodes, routes } = flowGeometry(svg);
        expect(routes.length).toBeGreaterThan(0);
        for (const route of routes) {
          // Endpoints identify the two nodes allowed to touch an edge.
          const endpoints = [route[0], route[route.length - 1]];
          const unrelated = nodes.filter((node) => !endpoints.some(([x, y]) => x >= node.left - 0.01 && x <= node.right + 0.01 && y >= node.top - 0.01 && y <= node.bottom + 0.01));
          for (let index = 1; index < route.length; index++) {
            const [ax, ay] = route[index - 1];
            const [bx, by] = route[index];
            expect(ax === bx || ay === by).toBe(true);
            for (const node of unrelated) {
              const crosses = ax === bx
                ? ax > node.left && ax < node.right && Math.max(ay, by) > node.top && Math.min(ay, by) < node.bottom
                : ay > node.top && ay < node.bottom && Math.max(ax, bx) > node.left && Math.min(ax, bx) < node.right;
              expect(crosses).toBe(false);
            }
          }
        }
      }
    }
  });

  test("resolves forward class/style references, direct overrides and safe literal group titles", () => {
    const svg = svgExpect('flowchart LR\nclass A task\nstyle A fill:#abcd,stroke-width:.5px\nstyle G color:#12345678\nclassDef task fill:#fff,stroke:#123,color:#ABCDEF,stroke-width:2.125px\nsubgraph G["<Design & review>"]\nA(["Start"]) -.->|"quoted | \\"label\\""| B\nend');
    expect(svg).toContain('fill="#abcd"');
    expect(svg).toContain('stroke="#123"');
    expect(svg).toContain('fill="#ABCDEF"');
    expect(svg).toContain('fill="#12345678"');
    expect(svg).toContain('stroke-width=".5px"');
    expect(svg).toContain('&lt;Design &amp; review&gt;');
    expect(svg).toContain('quoted | &quot;label&quot;');
    expect(svgExpect("flowchart TD\nsubgraph G\nA --> B\nend")).toContain('fill="var(--surface, Canvas)"');
    expect(svgExpect("flowchart TD\nA\nclass A one,two\nclassDef one fill:#fff\nclassDef two stroke:#000,stroke-width:32px")).toContain('stroke-width="32px"');
  });

  test("rejects unsafe styles, unknown references and malformed groups without partial output", () => {
    for (const suffix of [
      "style A fill:url(https://example.com)", "style A fill:var(--fg)", "style A fill:currentColor",
      "style A fill:#12", "style A fill:#12345", "style A fill:#ggg", "style A opacity:0.5",
      "style A stroke-width:2", "style A stroke-width:-1px", "style A stroke-width:33px", "style A stroke-width:1e2px",
      "style A stroke-width:2em", "style A stroke-width:1.2345px", "style A color:#fff!important",
      "style A fill:#fff,onload:bad", "style A fill:#fff,", "style Missing fill:#fff",
      "class A Missing", "class Missing task\nclassDef task fill:#fff", "classDef task background:#fff",
      "end", "subgraph Empty\nend", "subgraph G\nA", "subgraph G\nsubgraph H\nA\nend\nend",
      "subgraph G\nA\nend\nsubgraph G\nB\nend", "subgraph A\nB\nend", "A([bad])suffix", "A([bad)",
      'A -->|"unfinished| B', 'A -->|"quoted" trailing| B',
    ]) expect(diagramRender(`flowchart TD\nA --> B\n${suffix}`)).toBeNull();
  });

  test("rejects the entire source on unsupported syntax or conflicting definitions", () => {
    for (const suffix of [
      "A --- B", "A -.- B", "A ==> B", "A -->", "A -->|open B", "A -->|| B", "A --> B garbage",
      "A --> B -->", "A & B --> C", "A((Circle))", "A[[Subroutine]]", "A[/Parallelogram/]",
      "A[Unclosed", "A[label]suffix", "A[First]\nA[Second]", "A[One]\nA(Two)",
      "subgraph Group\nA --> B", "direction LR", "style A fill:red", "classDef foo fill:red",
      "class A foo", "click A \"https://example.com\"", "linkStyle 0 stroke:red", "%% comment", "%%{init: {}}%%",
      "A@{ shape: rect }", "A --> B:::className", "A: bad", "title Unsupported",
    ]) expect(diagramRender(`flowchart TD\nA[Start] --> B[End]\n${suffix}`)).toBeNull();
    for (const source of ["flowchart XX\nA --> B", "graph\nA", "flowchart td\nA", "flowchart TD extra\nA", "flowchart TD"]) {
      expect(diagramRender(source)).toBeNull();
    }
  });
});

describe("strict builtin Mermaid sequence diagrams", () => {
  test("renders participant aliases, solid/dashed messages and self-messages", () => {
    const svg = svgExpect('sequenceDiagram\nparticipant Alpha as "Alpha & ipsum"\nparticipant Beta\nAlpha->>Beta: Hello\nBeta-->>Alpha: Reply\nAlpha->>Alpha: Think');
    expect(svg).toContain("Alpha &amp; ipsum");
    expect(svg).toContain("Beta");
    expect(svg).toContain("Hello");
    expect(svg).toContain("Reply");
    expect(svg).toContain("Think");
    expect(svg).toContain('stroke-dasharray="6 4"');
    expect(svg).toContain('<title>Sequence diagram</title>');
  });

  test("infers participants from messages and accepts later matching declarations", () => {
    expect(svgExpect("sequenceDiagram\nAlpha ->> Beta: Question: details\nparticipant Alpha as Requester\nBeta -->> Alpha: Answer")).toContain("Requester");
    expect(svgExpect("sequenceDiagram\nparticipant Solo")).toContain("Solo");
    expect(diagramRender("sequenceDiagram\nparticipant A as One\nparticipant A as One")).not.toBeNull();
  });

  test("rejects unsupported messages, activations, grouping and directives without partial success", () => {
    for (const line of [
      "A->B: Plain", "A-->B: Plain", "A-xB: Cross", "A->>+B: Activate", "A->>B", "A->>B:",
      "participant A trailing", "actor A", "Note over A: note", "loop repeat", "alt option", "end",
      "activate A", "deactivate A", "autonumber", "%% comment", "A->>B: \"unterminated", "A->>B: \"valid\" trailing",
    ]) expect(diagramRender(`sequenceDiagram\nparticipant A\nparticipant B\nA->>B: valid\n${line}`)).toBeNull();
    expect(diagramRender("sequenceDiagram\nparticipant A as One\nparticipant A as Two")).toBeNull();
    expect(diagramRender("sequenceDiagram")).toBeNull();
  });
});

describe("strict builtin Mermaid pie diagrams", () => {
  test("renders optional titles, escaped quoted labels and numeric values", () => {
    const svg = svgExpect('pie title Traffic & usage\n"HTTP": 10\n"Other \\"protocol\\"": 2.5\n"Unused": 0');
    expect(svg).toContain('<title>Pie chart: Traffic &amp; usage</title>');
    expect(svg).toContain("HTTP: 10");
    expect(svg).toContain("Other &quot;protocol&quot;: 2.5");
    expect(svg).toContain("Unused: 0");
    expect(svgExpect('pie\ntitle Separate title\n"A": .5\n"B": 1.5')).toContain("Separate title");
    expect(svgExpect('pie\n"Everything": 1')).toContain("<circle");
  });

  test("rejects invalid values, labels, empty totals, trailing syntax and unsupported options", () => {
    for (const source of [
      "pie", 'pie\n"A": 0', 'pie\n"A": -1', 'pie\n"A": +1', 'pie\n"A": 1e3', 'pie\n"A": Infinity',
      'pie\n"A": NaN', 'pie\n"A": 1.', 'pie\n"A": 01', 'pie\n"A": 1000000000001', 'pie\n"A": 1 junk',
      'pie\nA: 1', 'pie\n"A: 1', 'pie\n"": 1', 'pie\n"A": 1\n"A": 2',
      'pie showData\n"A": 1', 'pie title One\ntitle Two\n"A": 1', 'pie\n"A": 1\ntitle Late',
      'pie\n"A": 1; "B": 2', 'pie\n"A": 1\nstyle A fill:red',
    ]) expect(diagramRender(source)).toBeNull();
  });
});

describe("diagram safety and resource bounds", () => {
  test("escapes every user-controlled text context without interpreting HTML or entities", () => {
    for (const source of [
      'flowchart TD\nA["<script>alert(1)</script> & \\"quoted\\""] -->|<img src=x onerror=bad>| B',
      'sequenceDiagram\nparticipant A as <svg onload=bad>\nA->>A: <script>bad</script> &quot;',
      'pie title <svg onload=bad>\n"<script>bad</script> & \\"quoted\\"": 1',
    ]) {
      const svg = svgExpect(source);
      expect(svg).toContain("&lt;");
      expect(svg).not.toContain("<script>");
      expect(svg).not.toContain("<img");
      expect(svg).not.toContain("<svg onload");
    }
    expect(svgExpect('flowchart TD\nA["literal &lt;tag&gt;"]')).toContain("&amp;lt;tag&amp;gt;");
    expect(svgExpect('flowchart TD\nA["😀 וצלז"]')).toContain("😀 וצלז");
  });

  test("rejects unknown escapes, control characters and malformed Unicode", () => {
    for (const source of [
      'flowchart TD\nA["bad\\nlabel"]', 'sequenceDiagram\nA->>B: "bad\\tlabel"', 'pie\n"bad\\x": 1',
      "flowchart TD\nA[bad\u0000label]", "sequenceDiagram\nA->>B: bad\u0001", "pie\n\"bad\ud800\": 1",
    ]) expect(diagramRender(source)).toBeNull();
  });

  test("returns null instead of coercing or throwing for any nonstring input", () => {
    for (const value of [undefined, null, false, 1, 1n, [], {}, Symbol("x"), { toString() { throw new Error("must not coerce"); } }]) {
      expect(diagramRender(value)).toBeNull();
    }
    for (const source of ["", " \n ", "not Mermaid", "```mermaid\nflowchart TD\nA\n```", "stateDiagram-v2\nA --> B", "%%{init: {}}%%\nflowchart TD\nA"] ) {
      expect(diagramRender(source)).toBeNull();
    }
  });

  test("caps source length, line count, text length, nodes, edges, participants, messages and slices", () => {
    expect(diagramRender("flowchart TD\nA" + " ".repeat(16384))).toBeNull();
    expect(diagramRender("flowchart TD\n" + "\n".repeat(256) + "A")).toBeNull();
    expect(diagramRender(`flowchart TD\nA[${"x".repeat(161)}]`)).toBeNull();
    expect(diagramRender(`flowchart TD\n${Array.from({ length: 65 }, (_, index) => `N${index}`).join("\n")}`)).toBeNull();
    expect(diagramRender(`flowchart TD;${"A;".repeat(257)}`)).toBeNull();
    expect(diagramRender(`flowchart TD\n${"A --> B\n".repeat(129)}`)).toBeNull();
    expect(diagramRender(`sequenceDiagram\n${Array.from({ length: 25 }, (_, index) => `participant P${index}`).join("\n")}`)).toBeNull();
    expect(diagramRender(`sequenceDiagram\n${"A->>B: Message\n".repeat(129)}`)).toBeNull();
    expect(diagramRender(`sequenceDiagram\nA->>B: ${"x".repeat(161)}`)).toBeNull();
    expect(diagramRender(`pie\n${Array.from({ length: 33 }, (_, index) => `"Slice ${index}": 1`).join("\n")}`)).toBeNull();
    expect(diagramRender(`pie\n"${"x".repeat(161)}": 1`)).toBeNull();
    expect(diagramRender('pie\n"A": 0.0000000000000000000000001')).toBeNull();
  });

  test("accepts item bounds and keeps generated element count bounded", () => {
    const sources = [
      `flowchart TD\n${Array.from({ length: 64 }, (_, index) => `N${index}`).join("\n")}`,
      `flowchart TD\n${"A -->|label| B\n".repeat(128)}`,
      `sequenceDiagram\n${Array.from({ length: 24 }, (_, index) => `participant P${index}`).join("\n")}`,
      `sequenceDiagram\n${"A->>B: Message\n".repeat(128)}`,
      `pie\n${Array.from({ length: 32 }, (_, index) => `"Slice ${index}": 1`).join("\n")}`,
      `flowchart TD\nA[${"x".repeat(160)}]`,
    ];
    for (const source of sources) {
      const svg = svgExpect(source);
      expect((svg.match(/<[A-Za-z]/g) ?? []).length).toBeLessThan(5000);
    }
  });
});

test("built-in diagram defaults follow semantic theme colors without hardcoded Canvas fills", () => {
  const flow = diagramRender('flowchart TD\nA --> B');
  expect(flow).toContain('fill="var(--surface-2, Canvas)"');
  expect(flow).toContain('stroke="var(--accent, currentColor)"');
  const pie = diagramRender('pie\n"A": 1\n"B": 2');
  expect(pie).toContain('fill="var(--accent, #2563eb)"');
  expect(pie).toContain('fill="var(--warn, #ea580c)"');
});

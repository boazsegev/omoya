/** Dependency-free, browser-safe Mermaid subset. No source text becomes SVG markup.
 * Grammar and bounds are documented on diagramRender; unsupported syntax fails closed.
 */
const LIMITS = Object.freeze({ source: 16384, lines: 256, text: 160, nodes: 64, edges: 128, participants: 24, messages: 128, slices: 32 });
const ID = /^[A-Za-z_][A-Za-z0-9_]{0,63}/;
const RESERVED = new Set(["subgraph", "end", "direction", "style", "classDef", "class", "click", "linkStyle", "flowchart", "graph", "sequenceDiagram", "pie", "title", "accTitle", "accDescr"]);
const COLORS = ["var(--accent, #2563eb)", "var(--warn, #ea580c)", "var(--ok, #16a34a)", "var(--link, #9333ea)", "var(--danger, #db2777)", "var(--muted, #0891b2)", "var(--border, #ca8a04)", "var(--fg, #64748b)"];

function escape(text) {
  return text.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function number(value) {
  return String(Math.round(value * 1000) / 1000);
}

function textValid(text) {
  return text.length > 0 && text.length <= LIMITS.text;
}

// Only quote and backslash escapes have defined semantics in this subset.
function quotedRead(input, start = 0) {
  if (input[start] !== '"') return null;
  let text = "";
  for (let index = start + 1; index < input.length; index++) {
    const character = input[index];
    if (character === '"') return textValid(text) ? { text, end: index + 1 } : null;
    if (character === "\\") {
      const next = input[++index];
      if (next !== '"' && next !== "\\") return null;
      text += next;
    } else text += character;
    if (text.length > LIMITS.text) return null;
  }
  return null;
}

function labelRead(input) {
  const text = input.trim();
  if (text.startsWith('"')) {
    const quoted = quotedRead(text);
    return quoted && quoted.end === text.length ? quoted.text : null;
  }
  return textValid(text) && !/["\\]/.test(text) ? text : null;
}

function linesWrap(text, width = 26) {
  const characters = Array.from(text);
  const lines = [];
  while (characters.length > width) {
    let end = characters.slice(0, width + 1).lastIndexOf(" ");
    if (end < width / 2) end = width;
    lines.push(characters.splice(0, end).join(""));
    while (characters[0] === " ") characters.shift();
  }
  if (characters.length) lines.push(characters.join(""));
  return lines;
}

function textDraw(lines, { x, y, anchor = "middle", weight = "normal" }) {
  const top = y - (lines.length - 1) * 8;
  return `<text x="${number(x)}" y="${number(top)}" text-anchor="${anchor}" dominant-baseline="middle" font-weight="${weight}">${lines.map((line, index) => `<tspan x="${number(x)}" dy="${index ? 16 : 0}">${escape(line)}</tspan>`).join("")}</text>`;
}

function svgDraw(body, { width, height, title, description }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" class="md-diagram-svg" width="${number(width)}" height="${number(height)}" viewBox="0 0 ${number(width)} ${number(height)}" role="img" aria-label="${escape(title)}" focusable="false" font-family="system-ui, sans-serif" font-size="14" fill="currentColor"><title>${escape(title)}</title><desc>${escape(description)}</desc>${body}</svg>`;
}

function arrowHead(from, to) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (!length) return "";
  const dx = (to.x - from.x) / length;
  const dy = (to.y - from.y) / length;
  return `<path d="M ${number(to.x)} ${number(to.y)} L ${number(to.x - dx * 9 - dy * 4)} ${number(to.y - dy * 9 + dx * 4)} L ${number(to.x - dx * 9 + dy * 4)} ${number(to.y - dy * 9 - dx * 4)} Z" fill="currentColor"/>`;
}

function arrowDraw(from, to, { dashed = false } = {}) {
  return `<path d="M ${number(from.x)} ${number(from.y)} L ${number(to.x)} ${number(to.y)}" fill="none" stroke="var(--accent, currentColor)" stroke-width="1.5"${dashed ? ' stroke-dasharray="6 4"' : ""}/>${arrowHead(from, to)}`;
}

// Split statements outside quoted text/shapes. The parser validates each shape.
function flowStatements(input) {
  const statements = [];
  let start = 0;
  const closings = [];
  let quoted = false;
  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (quoted) {
      if (character === "\\") index++;
      else if (character === '"') quoted = false;
      else if (character === "\n") return null;
      continue;
    }
    if (character === '"') { quoted = true; continue; }
    if ("[({".includes(character)) closings.push({ "[": "]", "(": ")", "{": "}" }[character]);
    else if ("])}".includes(character)) {
      if (closings.pop() !== character) return null;
    } else if (character === "\n" && closings.length) return null;
    else if (!closings.length && (character === ";" || character === "\n")) {
      const statement = input.slice(start, index).trim();
      if (statement) statements.push(statement);
      start = index + 1;
    }
  }
  if (closings.length || quoted) return null;
  const last = input.slice(start).trim();
  if (last) statements.push(last);
  return statements.length <= LIMITS.lines ? statements : null;
}

// CSS is never accepted verbatim: only these presentation attributes and values.
function flowStyleRead(input) {
  const style = {};
  for (const declaration of input.split(",")) {
    const match = /^(fill|stroke|color|stroke-width)[ \t]*:[ \t]*(\S+)$/.exec(declaration.trim());
    if (!match) return null;
    const [, property, value] = match;
    if (property === "stroke-width") {
      if (!/^(?:\d{1,2}(?:\.\d{1,3})?|\.\d{1,3})px$/.test(value) || Number(value.slice(0, -2)) > 32) return null;
    } else if (!/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return null;
    style[property] = value;
  }
  return style;
}

function flowStyleDraw(style, { group = false } = {}) {
  return `fill="${style.fill ?? (group ? "var(--surface, Canvas)" : "var(--surface-2, Canvas)")}" stroke="${style.stroke ?? "var(--accent, currentColor)"}" stroke-width="${style["stroke-width"] ?? "1.5"}"`;
}

function flowParse(input) {
  const statements = flowStatements(input);
  if (!statements) return null;
  const header = /^(?:flowchart|graph)[ \t]+(TD|TB|LR|BT|RL)$/.exec(statements.shift() ?? "");
  if (!header) return null;
  const nodes = new Map();
  const groups = new Map();
  const classes = new Map();
  const assignments = [];
  const styles = [];
  const edges = [];
  let group = null;
  for (const statement of statements) {
    if (statement === "end") {
      if (!group) return null;
      group = null;
      continue;
    }
    if (/^subgraph\b/.test(statement)) {
      const match = /^subgraph[ \t]+([A-Za-z_][A-Za-z0-9_]{0,63})(?:[ \t]*\[(.*)\])?$/.exec(statement);
      if (!match || group || RESERVED.has(match[1]) || nodes.has(match[1]) || groups.has(match[1]) || groups.size >= LIMITS.nodes) return null;
      const label = match[2] === undefined ? match[1] : labelRead(match[2]);
      if (label === null) return null;
      group = { id: match[1], label, style: {}, nodes: [], x: 0, y: 0, width: 0, height: 0 };
      groups.set(group.id, group);
      continue;
    }
    if (/^(?:classDef|class|style)\b/.test(statement)) {
      const match = /^(classDef|class|style)[ \t]+([A-Za-z_][A-Za-z0-9_]{0,63}(?:[ \t]*,[ \t]*[A-Za-z_][A-Za-z0-9_]{0,63})*)[ \t]+(.+)$/.exec(statement);
      if (!match) return null;
      const ids = match[2].split(",").map((id) => id.trim());
      if (match[1] === "class") {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}(?:[ \t]*,[ \t]*[A-Za-z_][A-Za-z0-9_]{0,63})*$/.test(match[3])) return null;
        assignments.push({ ids, classes: match[3].split(",").map((id) => id.trim()) });
      } else {
        const style = flowStyleRead(match[3]);
        if (!style) return null;
        if (match[1] === "classDef") {
          for (const id of ids) classes.set(id, { ...classes.get(id), ...style });
        } else styles.push({ ids, style });
      }
      continue;
    }
    let position = 0;
    function nodeRead() {
      while (/[ \t]/.test(statement[position] ?? "") && position < statement.length) position++;
      const id = ID.exec(statement.slice(position))?.[0];
      if (!id || RESERVED.has(id) || groups.has(id)) return null;
      position += id.length;
      while (/[ \t]/.test(statement[position] ?? "") && position < statement.length) position++;
      let shape = "rectangle";
      let label = id;
      const stadium = statement.slice(position, position + 2) === "([";
      const opening = stadium ? "([" : statement[position];
      const closing = { "[": "]", "(": ")", "{": "}", "([": "])" }[opening];
      const explicit = Boolean(closing);
      if (closing) {
        shape = { "[": "rectangle", "(": "rounded", "{": "diamond", "([": "stadium" }[opening];
        position += opening.length;
        const start = position;
        let quoted = false;
        while (position < statement.length) {
          const character = statement[position];
          if (quoted && character === "\\") { position += 2; continue; }
          if (character === '"') quoted = !quoted;
          if (!quoted && statement.startsWith(closing, position)) break;
          if (!quoted && "[({])}".includes(character)) return null;
          position++;
        }
        if (position >= statement.length) return null;
        const rawLabel = statement.slice(start, position).trim();
        position += closing.length;
        if (!rawLabel.startsWith('"') && /^[\\/]|[\\/]$/.test(rawLabel)) return null;
        label = labelRead(rawLabel);
        if (label === null) return null;
      }
      const previous = nodes.get(id);
      if (previous) {
        if (explicit && previous.explicit && (previous.label !== label || previous.shape !== shape)) return null;
        if (explicit) Object.assign(previous, { label, shape, explicit });
        if (group && !previous.group) previous.group = group.id;
        return previous;
      }
      if (nodes.size >= LIMITS.nodes) return null;
      const node = { id, label, shape, explicit, group: group?.id ?? null, style: {}, rank: 0, x: 0, y: 0, width: 0, height: 0, lines: [] };
      nodes.set(id, node);
      return node;
    }
    let from = nodeRead();
    if (!from) return null;
    while (position < statement.length) {
      while (/[ \t]/.test(statement[position] ?? "") && position < statement.length) position++;
      if (position === statement.length) break;
      const arrow = /^(-->|-\.->)/.exec(statement.slice(position))?.[0];
      if (!arrow) return null;
      position += arrow.length;
      while (/[ \t]/.test(statement[position] ?? "") && position < statement.length) position++;
      let label = "";
      if (statement[position] === "|") {
        let end = position + 1;
        let quoted = false;
        for (; end < statement.length; end++) {
          if (quoted && statement[end] === "\\") { end++; continue; }
          if (statement[end] === '"') quoted = !quoted;
          else if (!quoted && statement[end] === "|") break;
        }
        if (end >= statement.length || quoted) return null;
        label = labelRead(statement.slice(position + 1, end));
        if (label === null || /[\[\]{}]/.test(label)) return null;
        position = end + 1;
      }
      const to = nodeRead();
      if (!to || edges.length >= LIMITS.edges) return null;
      edges.push({ from: from.id, to: to.id, label, dashed: arrow === "-.->", back: false });
      from = to;
    }
  }
  if (group) return null;
  for (const assignment of assignments) {
    for (const id of assignment.ids) {
      const target = nodes.get(id) ?? groups.get(id);
      if (!target) return null;
      for (const name of assignment.classes) {
        const style = classes.get(name);
        if (!style) return null;
        Object.assign(target.style, style);
      }
    }
  }
  for (const entry of styles) {
    for (const id of entry.ids) {
      const target = nodes.get(id) ?? groups.get(id);
      if (!target) return null;
      Object.assign(target.style, entry.style);
    }
  }
  for (const node of nodes.values()) if (node.group) groups.get(node.group).nodes.push(node);
  if ([...groups.values()].some((entry) => !entry.nodes.length)) return null;
  return nodes.size ? { direction: header[1], nodes: [...nodes.values()], groups: [...groups.values()], edges } : null;
}

function flowBoundary(node, target) {
  const dx = target.x - node.x;
  const dy = target.y - node.y;
  const factor = node.shape === "diamond"
    ? 1 / (Math.abs(dx) / (node.width / 2) + Math.abs(dy) / (node.height / 2))
    : Math.min(dx ? node.width / 2 / Math.abs(dx) : Infinity, dy ? node.height / 2 / Math.abs(dy) : Infinity);
  return { x: node.x + dx * factor, y: node.y + dy * factor };
}

function flowDraw(graph) {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const incoming = new Map(graph.nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(graph.nodes.map((node) => [node.id, []]));
  for (const edge of graph.edges) outgoing.get(edge.from).push(edge);
  // Remove only DFS back-edges from ranking, not every descendant of a cycle.
  // The remaining DAG preserves parallel branches and uses longest-path ranks.
  const visited = new Set();
  const active = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    active.add(id);
    for (const edge of outgoing.get(id)) {
      if (active.has(edge.to)) edge.back = true;
      else visit(edge.to);
    }
    active.delete(id);
  }
  for (const node of graph.nodes) visit(node.id);
  for (const edge of graph.edges) if (!edge.back) incoming.set(edge.to, incoming.get(edge.to) + 1);
  const queue = graph.nodes.filter((node) => incoming.get(node.id) === 0);
  for (let index = 0; index < queue.length; index++) {
    const node = queue[index];
    for (const edge of outgoing.get(node.id)) {
      if (edge.back) continue;
      const next = byId.get(edge.to);
      next.rank = Math.max(next.rank, node.rank + 1);
      incoming.set(edge.to, incoming.get(edge.to) - 1);
      if (!incoming.get(edge.to)) queue.push(next);
    }
  }
  const layers = Array.from({ length: Math.max(...graph.nodes.map((node) => node.rank)) + 1 }, () => []);
  for (const node of graph.nodes) {
    node.lines = linesWrap(node.label, node.shape === "diamond" ? 18 : 26);
    const multiplier = node.shape === "diamond" ? 2 : 1;
    node.width = Math.max(80, ...node.lines.map((line) => Array.from(line).length * 8 + 28)) * multiplier;
    node.height = Math.max(44, node.lines.length * 16 + 24) * multiplier;
    layers[node.rank].push(node);
  }
  const horizontal = graph.direction === "LR" || graph.direction === "RL";
  const reverse = graph.direction === "RL" || graph.direction === "BT";
  const mainSize = (node) => horizontal ? node.width : node.height;
  const crossSize = (node) => horizontal ? node.height : node.width;
  const groupTitleHeight = Math.max(16, ...graph.groups.map((group) => linesWrap(group.label).length * 16));
  const gap = Math.max(96, groupTitleHeight + 48);
  const margin = Math.max(72, groupTitleHeight + 28);
  const gutter = 176;
  const layerMain = layers.map((layer) => Math.max(...layer.map(mainSize)));
  const layerCross = layers.map((layer) => layer.reduce((sum, node) => sum + crossSize(node), 0) + (layer.length - 1) * 64);
  const crossSpan = Math.max(...layerCross, graph.groups.length ? 240 : 0);
  const mainSpan = layerMain.reduce((sum, size) => sum + size, 0) + (layers.length - 1) * gap + margin * 2;
  const width = horizontal ? mainSpan : crossSpan + gutter * 2;
  const height = horizontal ? crossSpan + gutter * 2 : mainSpan;
  const point = (cross, main) => horizontal
    ? { x: reverse ? width - main : main, y: cross }
    : { x: cross, y: reverse ? height - main : main };
  const positions = new Map();
  const after = [];
  const before = [];
  let main = margin;
  for (const [rank, layer] of layers.entries()) {
    let cross = gutter + (crossSpan - layerCross[rank]) / 2;
    before[rank] = main - gap / 2;
    after[rank] = main + layerMain[rank] + gap / 2;
    for (const node of layer) {
      const location = { cross: cross + crossSize(node) / 2, main: main + layerMain[rank] / 2 };
      positions.set(node.id, location);
      Object.assign(node, point(location.cross, location.main));
      cross += crossSize(node) + 64;
    }
    main += layerMain[rank] + gap;
  }
  let body = "";
  for (const group of graph.groups) {
    const lines = linesWrap(group.label);
    const titleHeight = lines.length * 16 + 20;
    const left = Math.min(...group.nodes.map((node) => node.x - node.width / 2)) - 24;
    const right = Math.max(...group.nodes.map((node) => node.x + node.width / 2)) + 24;
    group.x = Math.min(left, (left + right) / 2 - 120);
    group.y = Math.min(...group.nodes.map((node) => node.y - node.height / 2)) - titleHeight;
    group.width = Math.max(right - left, 240);
    group.height = Math.max(...group.nodes.map((node) => node.y + node.height / 2)) + 24 - group.y;
    body += `<g class="md-diagram-group" fill="${group.style.color ?? "var(--fg, currentColor)"}"><rect x="${number(group.x)}" y="${number(group.y)}" width="${number(group.width)}" height="${number(group.height)}" rx="8" ${flowStyleDraw(group.style, { group: true })}/>${textDraw(lines, { x: group.x + 14, y: group.y + 10 + lines.length * 8, anchor: "start", weight: "600" })}</g>`;
  }
  // Routes use rank gaps and outer gutters; only short, obstacle-free routes
  // can cross the plotting area. No segment is allowed through another node.
  function blocked(points, from, to) {
    for (let index = 1; index < points.length; index++) {
      const a = points[index - 1];
      const b = points[index];
      for (const node of graph.nodes) {
        if (node === from || node === to) continue;
        const left = node.x - node.width / 2 - 8;
        const right = node.x + node.width / 2 + 8;
        const top = node.y - node.height / 2 - 8;
        const bottom = node.y + node.height / 2 + 8;
        if (a.x === b.x ? a.x > left && a.x < right && Math.max(a.y, b.y) > top && Math.min(a.y, b.y) < bottom
          : a.y > top && a.y < bottom && Math.max(a.x, b.x) > left && Math.min(a.x, b.x) < right) return true;
      }
    }
    return false;
  }
  let labels = "";
  for (const [edgeIndex, edge] of graph.edges.entries()) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    const start = positions.get(from.id);
    const end = positions.get(to.id);
    const source = flowBoundary(from, point(start.cross, start.main + 1));
    const target = flowBoundary(to, point(end.cross, end.main - 1));
    const exit = after[from.rank];
    const entry = before[to.rank];
    let route = [source, point(start.cross, exit), point(end.cross, exit), target];
    if (edge.back || to.rank !== from.rank + 1 || blocked(route, from, to)) {
      const lane = 40 + (edgeIndex % 8) * 16;
      const cross = (start.cross + end.cross) / 2 < gutter + crossSpan / 2 ? gutter - lane : gutter + crossSpan + lane;
      route = [source, point(start.cross, exit), point(cross, exit), point(cross, entry), point(end.cross, entry), target];
    }
    route = route.filter((location, index) => !index || location.x !== route[index - 1].x || location.y !== route[index - 1].y);
    body += `<path class="md-diagram-edge" d="${route.map((location, index) => `${index ? "L" : "M"} ${number(location.x)} ${number(location.y)}`).join(" ")}" fill="none" stroke="var(--accent, currentColor)" stroke-width="1.5"${edge.dashed ? ' stroke-dasharray="6 4"' : ""}/>${arrowHead(route[route.length - 2], route[route.length - 1])}`;
    // Label the longest segment; label backgrounds remain theme-aware.
    let labelStart = route[0];
    let labelEnd = route[1];
    let longest = -1;
    for (let index = 1; index < route.length; index++) {
      const a = route[index - 1];
      const b = route[index];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length > longest) { longest = length; labelStart = a; labelEnd = b; }
    }
    let x = (labelStart.x + labelEnd.x) / 2;
    let y = (labelStart.y + labelEnd.y) / 2;
    if (edge.label) {
      const lines = linesWrap(edge.label);
      const labelWidth = Math.max(...lines.map((line) => Array.from(line).length)) * 8 + 12;
      const labelHeight = lines.length * 16 + 8;
      x = Math.max(labelWidth / 2 + 4, Math.min(width - labelWidth / 2 - 4, x));
      y = Math.max(labelHeight / 2 + 4, Math.min(height - labelHeight / 2 - 4, y));
      labels += `<rect x="${number(x - labelWidth / 2)}" y="${number(y - labelHeight / 2)}" width="${labelWidth}" height="${labelHeight}" fill="var(--surface-2, Canvas)"/>${textDraw(lines, { x, y })}`;
    }
  }
  for (const node of graph.nodes) {
    const left = node.x - node.width / 2;
    const top = node.y - node.height / 2;
    body += `<g class="md-diagram-node" fill="${node.style.color ?? "var(--fg, currentColor)"}">`;
    body += node.shape === "diamond"
      ? `<polygon points="${number(node.x)},${number(top)} ${number(left + node.width)},${number(node.y)} ${number(node.x)},${number(top + node.height)} ${number(left)},${number(node.y)}" ${flowStyleDraw(node.style)}/>`
      : `<rect x="${number(left)}" y="${number(top)}" width="${node.width}" height="${node.height}" rx="${node.shape === "stadium" ? node.height / 2 : node.shape === "rounded" ? 16 : 0}" ${flowStyleDraw(node.style)}/>`;
    body += textDraw(node.lines, { x: node.x, y: node.y }) + "</g>";
  }
  return svgDraw(body + labels, { width, height, title: `Flowchart (${graph.direction})`, description: graph.nodes.map((node) => node.label).join("; ") + ". " + graph.edges.map((edge) => `${byId.get(edge.from).label} → ${byId.get(edge.to).label}${edge.label ? `: ${edge.label}` : ""}`).join("; ") });
}

function sequenceParse(lines) {
  if (lines.shift() !== "sequenceDiagram") return null;
  const participants = new Map();
  const messages = [];
  function participantRead(id, label = id, explicit = false) {
    if (RESERVED.has(id)) return null;
    const previous = participants.get(id);
    if (previous) {
      if (explicit && previous.explicit && previous.label !== label) return null;
      if (explicit) Object.assign(previous, { label, explicit });
      return previous;
    }
    if (participants.size >= LIMITS.participants) return null;
    const participant = { id, label, explicit, x: 100 + participants.size * 220, lines: [] };
    participants.set(id, participant);
    return participant;
  }
  for (const line of lines) {
    const declaration = /^participant[ \t]+([A-Za-z_][A-Za-z0-9_]{0,63})(?:[ \t]+as[ \t]+(.+))?$/.exec(line);
    if (declaration) {
      const label = declaration[2] === undefined ? declaration[1] : labelRead(declaration[2]);
      if (label === null || !participantRead(declaration[1], label, true)) return null;
      continue;
    }
    const message = /^([A-Za-z_][A-Za-z0-9_]{0,63})[ \t]*(-->>|->>)[ \t]*([A-Za-z_][A-Za-z0-9_]{0,63})[ \t]*:[ \t]*(.+)$/.exec(line);
    if (!message || messages.length >= LIMITS.messages) return null;
    const label = labelRead(message[4]);
    if (label === null || !participantRead(message[1]) || !participantRead(message[3])) return null;
    messages.push({ from: message[1], to: message[3], dashed: message[2] === "-->>", label });
  }
  return participants.size ? { participants: [...participants.values()], messages } : null;
}

function sequenceDraw(sequence) {
  const byId = new Map(sequence.participants.map((participant) => [participant.id, participant]));
  for (const participant of sequence.participants) participant.lines = linesWrap(participant.label, 24);
  const boxHeight = Math.max(...sequence.participants.map((participant) => participant.lines.length * 16 + 24));
  const width = (sequence.participants.length - 1) * 220 + 300;
  let y = boxHeight + 52;
  let messages = "";
  for (const message of sequence.messages) {
    const from = byId.get(message.from);
    const to = byId.get(message.to);
    const lines = linesWrap(message.label);
    const lineY = y + lines.length * 16 + 12;
    messages += textDraw(lines, { x: from === to ? from.x + 100 : (from.x + to.x) / 2, y: y + (lines.length - 1) * 8 });
    if (from === to) {
      messages += `<path d="M ${from.x} ${lineY} h 48 v 20 h -48" fill="none" stroke="var(--accent, currentColor)" stroke-width="1.5"${message.dashed ? ' stroke-dasharray="6 4"' : ""}/>${arrowHead({ x: from.x + 12, y: lineY + 20 }, { x: from.x, y: lineY + 20 })}`;
    } else messages += arrowDraw({ x: from.x, y: lineY }, { x: to.x, y: lineY }, { dashed: message.dashed });
    y = lineY + 48;
  }
  const height = y + 24;
  let body = "";
  for (const participant of sequence.participants) {
    body += `<path d="M ${participant.x} ${boxHeight + 24} V ${height - 16}" fill="none" stroke="var(--accent, currentColor)" stroke-dasharray="4 4"/><rect x="${participant.x - 96}" y="24" width="192" height="${boxHeight}" rx="4" fill="var(--surface-2, Canvas)" stroke="var(--accent, currentColor)"/>${textDraw(participant.lines, { x: participant.x, y: 24 + boxHeight / 2 })}`;
  }
  return svgDraw(body + messages, { width, height, title: "Sequence diagram", description: sequence.participants.map((participant) => participant.label).join("; ") + ". " + sequence.messages.map((message) => `${byId.get(message.from).label} → ${byId.get(message.to).label}: ${message.label}`).join("; ") });
}

function pieParse(lines) {
  const header = /^pie(?:[ \t]+title[ \t]+(.+))?$/.exec(lines.shift() ?? "");
  if (!header) return null;
  let title = header[1] === undefined ? "" : labelRead(header[1]);
  if (title === null) return null;
  const slices = [];
  const labels = new Set();
  let total = 0;
  for (const line of lines) {
    if (line.startsWith("title ") || line.startsWith("title\t")) {
      if (title || slices.length) return null;
      title = labelRead(line.slice(5));
      if (title === null) return null;
      continue;
    }
    const label = quotedRead(line);
    if (!label || labels.has(label.text) || slices.length >= LIMITS.slices) return null;
    const match = /^[ \t]*:[ \t]*((?:0|[1-9][0-9]*)(?:\.[0-9]+)?|\.[0-9]+)$/.exec(line.slice(label.end));
    if (!match || match[1].length > 24) return null;
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value > 1e12) return null;
    total += value;
    labels.add(label.text);
    slices.push({ label: label.text, value });
  }
  return total > 0 ? { title, slices, total } : null;
}

function pieDraw(pie) {
  const titleLines = pie.title ? linesWrap(pie.title, 60) : [];
  const top = titleLines.length ? 32 + titleLines.length * 16 : 16;
  const center = { x: 136, y: top + 124 };
  let body = titleLines.length ? textDraw(titleLines, { x: 320, y: 20 + (titleLines.length - 1) * 8, weight: "600" }) : "";
  let angle = -Math.PI / 2;
  let y = top + 16;
  for (const [index, slice] of pie.slices.entries()) {
    const color = COLORS[index % COLORS.length];
    if (slice.value) {
      const next = angle + slice.value / pie.total * Math.PI * 2;
      if (next - angle >= Math.PI * 2 - 1e-10) body += `<circle cx="${center.x}" cy="${center.y}" r="104" fill="${color}"/>`;
      else body += `<path d="M ${center.x} ${center.y} L ${number(center.x + Math.cos(angle) * 104)} ${number(center.y + Math.sin(angle) * 104)} A 104 104 0 ${next - angle > Math.PI ? 1 : 0} 1 ${number(center.x + Math.cos(next) * 104)} ${number(center.y + Math.sin(next) * 104)} Z" fill="${color}" stroke="var(--surface, Canvas)"/>`;
      angle = next;
    }
    const lines = linesWrap(`${slice.label}: ${slice.value}`, 36);
    body += `<rect x="276" y="${y - 6}" width="12" height="12" fill="${color}"/>${textDraw(lines, { x: 300, y: y + (lines.length - 1) * 8, anchor: "start" })}`;
    y += lines.length * 16 + 12;
  }
  return svgDraw(body, { width: 620, height: Math.max(top + 252, y + 16), title: pie.title ? `Pie chart: ${pie.title}` : "Pie chart", description: pie.slices.map((slice) => `${slice.label}: ${slice.value}`).join("; ") });
}

/**
 * Render one complete, deliberately small Mermaid subset to standalone accessible SVG.
 * Supported grammar (case-sensitive; ASCII identifiers start with a letter or underscore):
 * - `flowchart|graph TD|TB|LR|BT|RL`, newline/semicolon-separated node references or
 *   chained `A[label] -->|label| B(rounded) --> C{diamond}`. Bare IDs are rectangles.
 *   Stadiums `A([label])`, dotted arrows `-.->`, and quoted edge labels are supported.
 *   Non-nested `subgraph ID[label]` / `end` groups, `classDef names declarations`,
 *   `class IDs names` and `style IDs declarations` support fill/stroke/color hex
 *   (3/4/6/8 digits), and stroke-width in px (0–32, up to 3 decimal places).
 *   Classes/styles may precede targets; direct styles override assigned classes.
 * - `sequenceDiagram`, newline-separated `participant ID [as label]` declarations
 *   and `ID ->> ID: message` / `ID -->> ID: message`; undeclared participants are inferred.
 * - `pie [title text]`, an optional separate `title text` before any slices, then
 *   newline-separated `"label": nonnegative-decimal` slices with a positive total.
 * Labels are literal text, optionally double-quoted (pie labels must be quoted).
 * Quoted labels accept only escaped quote/backslash. HTML is never interpreted.
 * No comments, directives, links, nested groups/shapes (except stadiums), or other syntax.
 * Conflicting node/participant definitions and duplicate pie labels fail closed.
 * Limits: 16,384 UTF-16 units, 256 lines/statements, 160 units per label, 64 flow nodes,
 * 128 edges/messages, 24 participants, 32 slices; pie values <= 1e12 (24 numeric characters).
 * Layout is deterministic and approximate; DFS breaks cycles for layered ranking,
 * and orthogonal edge routes use rank gaps/gutters rather than crossing other nodes.
 * Runs synchronously with bounded work/memory, no DOM/network/global state or dependencies.
 * @param {string} source Complete Mermaid source; nonstrings are rejected without coercion.
 * @returns {string|null} Newly allocated escaped SVG, or null on ANY unsupported syntax,
 * invalid input, exceeded limit or internal error. Never returns partial output or throws.
 * Does not mutate or retain input; calls are independent and safe to retry.
 */
export function diagramRender(source) {
  try {
    if (typeof source !== "string" || !source.length || source.length > LIMITS.source) return null;
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/u.test(source) || /[\ud800-\udfff]/u.test(source)) return null;
    const normalized = source.replace(/\r\n?/g, "\n");
    if (normalized.split("\n").length > LIMITS.lines) return null;
    const input = normalized.trim();
    const lines = input.split("\n");
    if (!input) return null;
    if (/^(?:flowchart|graph)[ \t]/.test(input)) {
      const graph = flowParse(input);
      return graph ? flowDraw(graph) : null;
    }
    const statements = lines.map((line) => line.trim()).filter(Boolean);
    if (statements[0] === "sequenceDiagram") {
      const sequence = sequenceParse(statements);
      return sequence ? sequenceDraw(sequence) : null;
    }
    if (/^pie(?:[ \t]|$)/.test(statements[0])) {
      const pie = pieParse(statements);
      return pie ? pieDraw(pie) : null;
    }
    return null;
  } catch {
    return null;
  }
}

// Maintainer note for future AI agents:
// This script intentionally avoids document/ZIP helper packages. It may import
// Omoya Markdown; all WordprocessingML and package ZIP bytes are authored here.
// Keep these concepts separate: heading rank (1..6), list nesting level (0..3),
// and ordered-list restart group. Do not mutate marked tokens; use side maps.
// Word list layout is fragile: level-0 markers start at the text margin via
// left=360/hanging=360, continuation paragraphs align at left=360, and numbering
// levels use <w:suff w:val="space"/> to avoid tab-stop gaps after wide numerals.
// Markdown-like inline whitespace is intentionally collapsed except in code.
// Tight lists intentionally use zero after-spacing between list paragraphs.
// Before changing list/paragraph rendering, smoke-test indentation, line breaks,
// tight-list spacing, hyperlinks, tables, RTL headings, and package XML validity.

import { deflateRawSync } from 'node:zlib';

import { App } from "../../lib/app.js";

const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const STRONG_LTR_RE = /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u052F]/;
const DATE_PLACEHOLDER_RE = /\{\{\s*DATE\s*\}\}/g;

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT_TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CONTENT_TYPE_BASE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const FONT_BODY_RTL = 'David';
const FONT_BODY_LTR = 'Calibri';
const FONT_QUOTE = 'Calibri';
const FONT_CODE = 'Consolas';
const FONT_SIZE_BODY = 24;
const FONT_SIZE_MAJOR_HEADING = 28;

const PAGE_WIDTH_A4 = 11906;
const PAGE_HEIGHT_A4 = 16838;
const PAGE_MARGIN_25MM = 1417; // 25mm * 1440 twips/in / 25.4mm/in, rounded
const PARAGRAPH_AFTER = 60;
const HEADING_BEFORE = 40;
const LINE_SPACING_15 = 360;
const QUOTE_INDENT = 720;
const FIRST_LIST_INDENT = 360;
const LIST_INDENT_STEP = 360;
const LIST_HANGING = 360;
const MAX_LIST_LEVEL = 3;

const STYLE_NORMAL = 'Normal';
const STYLE_LIST = 'ListParagraph';
const STYLE_QUOTE = 'IntenseQuote';
const STYLE_LINK = 'Hyperlink';

const BULLET_NUM_ID = 1;
const ORDERED_NUM_ID_START = 2;
const BULLET_ABSTRACT_ID = 1;
const ORDERED_ABSTRACT_ID = 2;
const FIRST_EXTERNAL_RID = 100;

const CRC_TABLE = makeCrcTable();

function containsRtl(text) {
  return RTL_RE.test(String(text ?? ''));
}

function directionStats(text) {
  let rtl = 0;
  let ltr = 0;

  for (const char of String(text ?? '')) {
    if (RTL_RE.test(char)) rtl++;
    else if (STRONG_LTR_RE.test(char)) ltr++;
  }

  return { rtl, ltr };
}

function textIsRtl(text, defaultRtl = false) {
  const { rtl, ltr } = directionStats(text);
  if (rtl === ltr) return Boolean(defaultRtl);
  return rtl > ltr;
}

function bodyFont(isRtl) {
  return isRtl ? FONT_BODY_RTL : FONT_BODY_LTR;
}

function clampListLevel(listLevel) {
  return Math.max(0, Math.min(MAX_LIST_LEVEL, Number(listLevel) || 0));
}

function headingRank(rawRank) {
  return Math.max(1, Math.min(6, Number(rawRank) || 1));
}

function headingSize(rank) {
  return rank <= 3 ? FONT_SIZE_MAJOR_HEADING : FONT_SIZE_BODY;
}

function headingAlignment(rank, _isRtl) {
  if (rank === 1 || rank === 4) return 'center';
  if (rank === 3 || rank === 6) return 'right';
  return 'left';
}

function headingBidi(_rank, isRtl) {
  return isRtl;
}

function headingSpacing(rank) {
  return rank === 1 || rank === 2 || rank === 4 || rank === 5
    ? { before: HEADING_BEFORE }
    : undefined;
}

function listIndent(listLevel) {
  const level = clampListLevel(listLevel);
  return { left: FIRST_LIST_INDENT + level * LIST_INDENT_STEP, hanging: LIST_HANGING };
}

function listContinuationIndent(listLevel) {
  const level = clampListLevel(listLevel);
  return { left: FIRST_LIST_INDENT + level * LIST_INDENT_STEP };
}

function addIndent(leftBase, extraLeft) {
  return { left: (leftBase?.left ?? 0) + extraLeft };
}

// CommonMark decodes entity/numeric character references in running text but
// leaves them literal inside code spans and code blocks; those call sites never
// route through this function, so decoding here follows the same rule for free.
const HTML_ENTITY_MAP = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', minus: '−',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  sbquo: '‚', bdquo: '„', laquo: '«', raquo: '»',
  copy: '©', reg: '®', trade: '™',
  deg: '°', plusmn: '±', times: '×', divide: '÷',
  frac12: '½', frac14: '¼', frac34: '¾',
  sect: '§', para: '¶', middot: '·', bull: '•',
  dagger: '†', Dagger: '‡', permil: '‰',
  euro: '€', pound: '£', cent: '¢', yen: '¥',
  shy: '­', larr: '←', rarr: '→', uarr: '↑', darr: '↓',
  lrm: '‎', rlm: '‏', zwnj: '‌', zwj: '‍',
};
const HTML_ENTITY_RE = /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g;

function decodeHtmlEntities(text) {
  return String(text ?? '').replace(HTML_ENTITY_RE, (match, body) => {
    if (body[0] !== '#') return HTML_ENTITY_MAP[body] ?? match;

    const codePoint = body[1] === 'x' || body[1] === 'X'
      ? Number.parseInt(body.slice(2), 16)
      : Number.parseInt(body.slice(1), 10);

    try {
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    } catch {
      return match;
    }
  });
}

function normalizeMarkdownText(text) {
  return decodeHtmlEntities(text).replace(/[ \t\r\n\f]+/g, ' ');
}

function normalizeParagraphText(text) {
  return normalizeMarkdownText(text).trim();
}

function trimInlineBoundaryWhitespace(tokens = []) {
  return trimInlineEnd(trimInlineStart(tokens));
}

function trimInlineStart(tokens) {
  const result = [];
  let shouldTrim = true;

  for (const token of tokens) {
    if (!shouldTrim) {
      result.push(token);
      continue;
    }

    const trimmed = trimTokenStart(token);
    if (trimmed.token) result.push(trimmed.token);
    shouldTrim = trimmed.shouldContinue;
  }

  return result;
}

function trimInlineEnd(tokens) {
  const result = [];
  let shouldTrim = true;

  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index];

    if (!shouldTrim) {
      result.unshift(token);
      continue;
    }

    const trimmed = trimTokenEnd(token);
    if (trimmed.token) result.unshift(trimmed.token);
    shouldTrim = trimmed.shouldContinue;
  }

  return result;
}

function trimTokenStart(token) {
  if (token.tokens) return trimNestedInlineToken(token, trimInlineStart);
  if (typeof token.text === 'string') return trimTextToken(token, /^[ \t\r\n\f]+/);
  return { token, shouldContinue: false };
}

function trimTokenEnd(token) {
  if (token.tokens) return trimNestedInlineToken(token, trimInlineEnd);
  if (typeof token.text === 'string') return trimTextToken(token, /[ \t\r\n\f]+$/);
  return { token, shouldContinue: false };
}

function trimNestedInlineToken(token, trimChildren) {
  const tokens = trimChildren(token.tokens);
  if (tokens.length === 0) return { token: undefined, shouldContinue: true };
  return { token: { ...token, tokens }, shouldContinue: false };
}

function trimTextToken(token, pattern) {
  const text = token.text.replace(pattern, '');
  if (text.length === 0) return { token: undefined, shouldContinue: true };
  return { token: { ...token, text }, shouldContinue: false };
}

function collectText(token) {
  if (!token) return '';
  if (Array.isArray(token)) return token.map(collectText).join('');
  if (token.type === 'text' || token.type === 'codespan') return token.text ?? '';
  if (token.items) return token.items.map(collectText).join('');
  if (token.tokens) return token.tokens.map(collectText).join('');
  if (token.items) return token.items.map(collectText).join('');
  if (token.header && token.rows) return [...token.header, ...token.rows.flat()].map(collectText).join('');
  return token.text ?? '';
}

function escText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escAttr(value) {
  return escText(value).replace(/"/g, '&quot;');
}

function xml(name, attrs = {}, content = '') {
  const attrText = Object.entries(attrs)
    .filter(([, value]) => value !== undefined && value !== null && value !== false)
    .map(([key, value]) => (value === true ? ` ${key}` : ` ${key}="${escAttr(value)}"`))
    .join('');

  if (content === null) return `<${name}${attrText}/>`;
  const body = Array.isArray(content) ? content.join('') : content;
  return `<${name}${attrText}>${body}</${name}>`;
}

function runProps(options = {}) {
  const font = options.font ?? bodyFont(options.rtl);
  const size = options.size ?? FONT_SIZE_BODY;
  const parts = [xml('w:rFonts', { 'w:ascii': font, 'w:hAnsi': font, 'w:cs': font }, null)];

  if (options.style) parts.push(xml('w:rStyle', { 'w:val': options.style }, null));
  if (options.bold) parts.push(xml('w:b', {}, null), xml('w:bCs', {}, null));
  if (options.italics) parts.push(xml('w:i', {}, null), xml('w:iCs', {}, null));
  if (options.strike) parts.push(xml('w:strike', {}, null));
  if (options.underline) parts.push(xml('w:u', { 'w:val': 'single' }, null));
  if (options.rtl && font !== FONT_CODE) parts.push(xml('w:rtl', {}, null));

  parts.push(xml('w:color', { 'w:val': 'auto' }, null));
  parts.push(xml('w:sz', { 'w:val': size }, null), xml('w:szCs', { 'w:val': size }, null));
  return xml('w:rPr', {}, parts);
}

function textRun(text, options = {}) {
  const parts = [runProps(options)];
  const lines = String(text ?? '').split('\n');

  for (let i = 0; i < lines.length; i++) {
    if (i > 0) parts.push(xml('w:br', {}, null));
    parts.push(xml('w:t', { 'xml:space': 'preserve' }, escText(lines[i])));
  }

  return xml('w:r', {}, parts);
}

function textRunsWithDateFields(text, options = {}) {
  const value = String(text ?? '');
  const runs = [];
  let cursor = 0;

  for (const match of value.matchAll(DATE_PLACEHOLDER_RE)) {
    if (match.index > cursor) runs.push(textRun(value.slice(cursor, match.index), options));
    runs.push(...dateFieldRuns(options));
    cursor = match.index + match[0].length;
  }

  if (cursor < value.length) runs.push(textRun(value.slice(cursor), options));
  return runs.length > 0 ? runs : [textRun('', options)];
}

function dateFieldRuns(options = {}) {
  return [
    fieldRun(xml('w:fldChar', { 'w:fldCharType': 'begin' }, null), options),
    fieldRun(xml('w:instrText', { 'xml:space': 'preserve' }, ' DATE \\@ "yyyy-MM-dd" '), options),
    fieldRun(xml('w:fldChar', { 'w:fldCharType': 'separate' }, null), options),
    textRun(formattedCurrentDate(), options),
    fieldRun(xml('w:fldChar', { 'w:fldCharType': 'end' }, null), options),
  ];
}

function fieldRun(content, options = {}) {
  return xml('w:r', {}, runProps(options) + content);
}

function formattedCurrentDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function lineBreakRun(kind) {
  return xml('w:r', {}, xml('w:br', kind ? { 'w:type': kind } : {}, null));
}

function inlineRuns(tokens = [], renderState, inherited = {}) {
  const runs = [];

  for (const token of tokens) {
    switch (token.type) {
      case 'text': {
        const text = normalizeMarkdownText(token.text);
        const isRtl = textIsRtl(text, inherited.rtl ?? renderState.defaultRtl);
        runs.push(...textRunsWithDateFields(text, {
          ...inherited,
          rtl: isRtl,
          font: inherited.font ?? renderState.defaultFont,
        }));
        break;
      }
      case 'strong':
        runs.push(...inlineRuns(token.tokens, renderState, { ...inherited, bold: true }));
        break;
      case 'em':
        runs.push(...inlineRuns(token.tokens, renderState, { ...inherited, italics: true }));
        break;
      case 'del':
        runs.push(...inlineRuns(token.tokens, renderState, { ...inherited, strike: true }));
        break;
      case 'codespan': {
        const text = token.text ?? '';
        runs.push(...textRunsWithDateFields(text, {
          ...inherited,
          font: FONT_CODE,
          rtl: textIsRtl(text, inherited.rtl ?? renderState.defaultRtl),
        }));
        break;
      }
      case 'link': {
        const rId = renderState.addHyperlink(decodeHtmlEntities(token.href ?? ''));
        const children = inlineRuns(token.tokens, renderState, {
          ...inherited,
          style: STYLE_LINK,
          underline: true,
        });
        runs.push(xml('w:hyperlink', { 'r:id': rId, 'w:history': 1 }, children));
        break;
      }
      case 'br':
        runs.push(lineBreakRun());
        break;
      case 'html':
        if (/^\s*<br\s*\/?\s*>\s*$/i.test(token.raw ?? token.text ?? '')) runs.push(lineBreakRun());
        break;
      case 'space':
        break;
      default:
        if (token.tokens) {
          runs.push(...inlineRuns(token.tokens, renderState, inherited));
        } else if (token.text) {
          const text = normalizeMarkdownText(token.text);
          runs.push(...textRunsWithDateFields(text, {
            ...inherited,
            rtl: textIsRtl(text, inherited.rtl ?? renderState.defaultRtl),
          }));
        }
        break;
    }
  }

  return runs;
}

function spacing(attrs = {}) {
  return xml('w:spacing', {
    'w:before': attrs.before,
    'w:after': attrs.after ?? PARAGRAPH_AFTER,
    'w:line': attrs.line ?? LINE_SPACING_15,
    'w:lineRule': 'auto',
  }, null);
}

function paragraphProps(options = {}) {
  const parts = [];

  if (options.style) parts.push(xml('w:pStyle', { 'w:val': options.style }, null));
  if (options.numbering) parts.push(numberingProps(options.numbering));
  if (options.bidi !== undefined) parts.push(xml('w:bidi', options.bidi ? {} : { 'w:val': 0 }, null));
  if (options.justification) parts.push(xml('w:jc', { 'w:val': options.justification }, null));
  if (options.indent) parts.push(indentProps(options.indent));

  parts.push(spacing(options.spacing));
  return xml('w:pPr', {}, parts);
}

function numberingProps(numbering) {
  return xml('w:numPr', {}, [
    xml('w:ilvl', { 'w:val': clampListLevel(numbering.listLevel) }, null),
    xml('w:numId', { 'w:val': numbering.numId }, null),
  ]);
}

function indentProps(indent) {
  return xml('w:ind', {
    'w:left': indent.left,
    'w:right': indent.right,
    'w:hanging': indent.hanging,
  }, null);
}

function paragraph(runs, options = {}) {
  return xml('w:p', {}, paragraphProps(options) + runs.join(''));
}

function renderBlocks(tokens, renderState, blockState = {}) {
  const blocks = [];
  const listLevel = blockState.listLevel ?? 0;

  for (const token of tokens) {
    switch (token.type) {
      case 'heading':
        blocks.push(renderHeading(token, renderState, blockState));
        break;
      case 'paragraph':
      case 'text':
        blocks.push(renderParagraphToken(token, renderState, blockState));
        break;
      case 'list':
        blocks.push(...renderList(token, renderState, { ...blockState, listLevel }));
        break;
      case 'blockquote':
        blocks.push(...renderBlocks(token.tokens ?? [], renderState, {
          ...blockState,
          isQuote: true,
          indent: addIndent(blockState.indent, QUOTE_INDENT),
        }));
        break;
      case 'code':
        blocks.push(...renderCodeBlock(token, blockState));
        break;
      case 'table':
        blocks.push(renderTable(token, renderState, blockState));
        break;
      case 'hr':
        blocks.push(paragraph([lineBreakRun('page')], { spacing: { after: 0 } }));
        break;
      case 'space':
        break;
      default:
        if (token.tokens) blocks.push(...renderBlocks(token.tokens, renderState, blockState));
        break;
    }
  }

  return blocks;
}

function blockParagraphStyle(blockState) {
  if (blockState.isQuote) return STYLE_QUOTE;
  return blockState.style;
}

function blockDefaultFont(blockState) {
  return blockState.isQuote ? FONT_QUOTE : undefined;
}

function renderHeading(token, renderState, blockState = {}) {
  const rank = headingRank(token.depth);
  const text = normalizeParagraphText(collectText(token));
  const isRtl = textIsRtl(text, blockState.rtl ?? renderState.defaultRtl);

  const headingRuns = inlineRuns(
    trimInlineBoundaryWhitespace(token.tokens ?? [{ type: 'text', text }]),
    { ...renderState, defaultRtl: isRtl, defaultFont: bodyFont(isRtl) },
    { rtl: isRtl, font: bodyFont(isRtl), size: headingSize(rank) }
  );

  return paragraph(
    headingRuns,
    {
      style: `Heading${rank}`,
      bidi: headingBidi(rank, isRtl),
      justification: headingAlignment(rank, isRtl),
      indent: blockState.indent,
      spacing: headingSpacing(rank),
    }
  );
}

function renderParagraphToken(token, renderState, blockState = {}) {
  const text = collectText(token);
  const isRtl = textIsRtl(text, blockState.rtl ?? renderState.defaultRtl);
  const localState = { ...renderState, defaultFont: blockDefaultFont(blockState), defaultRtl: isRtl };

  return paragraph(
    inlineRuns(trimInlineBoundaryWhitespace(token.tokens || [token]), localState),
    {
      style: blockParagraphStyle(blockState),
      bidi: isRtl,
      justification: 'both',
      indent: blockState.indent,
      numbering: blockState.numbering,
      spacing: blockState.spacing,
    }
  );
}

function renderCodeBlock(token, blockState = {}) {
  const lines = String(token.text ?? '').split('\n');
  return lines.map((line, index) => {
    const isFirstLine = index === 0;
    return paragraph(
      textRunsWithDateFields(line, { font: FONT_CODE, rtl: containsRtl(line) }),
      {
        style: blockState.style,
        bidi: containsRtl(line),
        justification: 'both',
        indent: isFirstLine ? blockState.indent : blockState.afterNumberIndent ?? blockState.indent,
        numbering: isFirstLine ? blockState.numbering : undefined,
        spacing: blockState.codeSpacing ?? { before: 40, after: 40 },
      }
    );
  });
}

function renderList(token, renderState, blockState = {}) {
  const blocks = [];
  const listLevel = clampListLevel(blockState.listLevel);
  const numId = token.ordered
    ? orderedNumId(renderState.orderedGroups.get(token) ?? 1)
    : BULLET_NUM_ID;
  const isTight = token.loose === false;

  for (const item of token.items ?? []) {
    // The builtin Markdown lexer stores inline tokens directly in list items.
    const inline = item.indent !== undefined;
    const normalized = inline ? { ...item, tokens: [{ type: "paragraph", tokens: item.tokens }] } : item;
    const level = inline ? clampListLevel(Math.floor(String(item.indent).replace(/\t/g, "    ").length / 2)) : listLevel;
    blocks.push(...renderListItem(normalized, renderState, { ...blockState, listLevel: level, numId, isTight }));
  }

  return blocks;
}

function renderListItem(item, renderState, listState) {
  const itemState = {
    ...listState,
    isTight: listState.isTight && item.loose !== true,
  };
  const blocks = [];
  let pendingContent = [];
  let usedNumber = false;

  const flushContent = () => {
    if (pendingContent.length === 0) return;
    const rendered = renderListItemContent(pendingContent, renderState, itemState, usedNumber);
    blocks.push(...rendered.blocks);
    usedNumber = rendered.usedNumber;
    pendingContent = [];
  };

  for (const token of item.tokens ?? []) {
    if (token.type === 'space') continue;

    if (token.type === 'list') {
      flushContent();
      if (!usedNumber) {
        blocks.push(numberedEmptyListParagraph(itemState));
        usedNumber = true;
      }
      blocks.push(...renderList(token, renderState, {
        ...itemState,
        listLevel: itemState.listLevel + 1,
        isQuote: itemState.isQuote,
      }));
      continue;
    }

    pendingContent.push(token);
  }

  flushContent();
  if (!usedNumber) blocks.push(numberedEmptyListParagraph(itemState));
  return blocks;
}

function renderListItemContent(tokens, renderState, listState, numberAlreadyUsed = false) {
  const blocks = [];
  let usedNumber = numberAlreadyUsed;

  if (tokens.length === 0) {
    if (!usedNumber) {
      blocks.push(numberedEmptyListParagraph(listState));
      usedNumber = true;
    }
    return { blocks, usedNumber };
  }

  if (tokens.every(isSimpleListParagraph)) {
    return renderSimpleListItemParagraphs(tokens, renderState, listState, usedNumber);
  }

  for (const token of tokens) {
    const numbering = usedNumber ? undefined : { numId: listState.numId, listLevel: listState.listLevel };
    const rendered = renderListItemBlock(token, renderState, listState, numbering);
    usedNumber = usedNumber || rendered.usedNumber;
    blocks.push(...rendered.blocks);
  }

  if (!usedNumber) {
    blocks.unshift(numberedEmptyListParagraph(listState));
    usedNumber = true;
  }

  return { blocks, usedNumber };
}

function isSimpleListParagraph(token) {
  return token.type === 'paragraph' || token.type === 'text';
}

function renderSimpleListItemParagraphs(tokens, renderState, listState, numberAlreadyUsed = false) {
  const paragraphs = [];
  const baseState = listState.isQuote ? { ...renderState, defaultFont: FONT_QUOTE } : renderState;
  const fallbackRtl = listState.rtl ?? renderState.defaultRtl;
  let usedNumber = numberAlreadyUsed;

  for (const segment of simpleListParagraphSegments(tokens)) {
    const isNumbered = !usedNumber;
    const isRtl = textIsRtl(segment.text, fallbackRtl);
    const localState = { ...baseState, defaultRtl: isRtl };

    paragraphs.push(paragraph(inlineRuns(segment.tokens, localState), {
      style: listItemStyle(listState),
      numbering: isNumbered ? { numId: listState.numId, listLevel: listState.listLevel } : undefined,
      bidi: isRtl,
      justification: 'both',
      indent: listItemIndent(listState, isNumbered),
      spacing: listParagraphSpacing(listState),
    }));

    usedNumber = usedNumber || isNumbered;
  }

  if (paragraphs.length === 0 && !usedNumber) {
    paragraphs.push(numberedEmptyListParagraph(listState));
    usedNumber = true;
  }

  return { blocks: paragraphs, usedNumber };
}

function simpleListParagraphSegments(tokens) {
  const segments = [];

  for (const token of tokens) {
    for (const inlineSegment of splitInlineParagraphs(token.tokens || [token])) {
      const tokens = trimInlineBoundaryWhitespace(inlineSegment);
      if (tokens.length === 0) continue;
      segments.push({ tokens, text: collectText(tokens) });
    }
  }

  return segments;
}

function splitInlineParagraphs(tokens) {
  const segments = [[]];

  for (const token of tokens) {
    if (isInlineParagraphBreak(token)) {
      startInlineSegment(segments);
    } else if (token.tokens) {
      splitNestedInlineToken(token, segments);
    } else {
      segments.at(-1).push(token);
    }
  }

  return segments.filter((segment) => segment.length > 0);
}

function isInlineParagraphBreak(token) {
  if (token.type === 'br') return true;
  return token.type === 'html' && /^\s*<br\s*\/?\s*>\s*$/i.test(token.raw ?? token.text ?? '');
}

function splitNestedInlineToken(token, segments) {
  const childSegments = splitInlineParagraphs(token.tokens);

  for (let index = 0; index < childSegments.length; index++) {
    if (index > 0) startInlineSegment(segments);
    segments.at(-1).push({ ...token, tokens: childSegments[index] });
  }
}

function startInlineSegment(segments) {
  if (segments.at(-1).length > 0) segments.push([]);
}

function renderListItemBlock(token, renderState, listState, numbering) {
  const continuation = {
    listLevel: listState.listLevel,
    style: listItemStyle(listState),
    indent: listItemIndent(listState, false),
    isQuote: listState.isQuote,
    spacing: listParagraphSpacing(listState),
  };

  if (token.type === 'paragraph' || token.type === 'text') {
    return {
      usedNumber: Boolean(numbering),
      blocks: [renderParagraphToken(token, renderState, {
        ...continuation,
        indent: listItemIndent(listState, Boolean(numbering)),
        numbering,
      })],
    };
  }

  if (token.type === 'code') {
    return {
      usedNumber: Boolean(numbering),
      blocks: renderCodeBlock(token, {
        ...continuation,
        indent: listItemIndent(listState, Boolean(numbering)),
        afterNumberIndent: listItemIndent(listState, false),
        codeSpacing: listParagraphSpacing(listState) ?? { before: 40, after: 40 },
        numbering,
      }),
    };
  }

  if (token.type === 'blockquote') {
    if (!numbering) {
      return {
        usedNumber: false,
        blocks: renderBlocks(token.tokens ?? [], renderState, {
          ...continuation,
          isQuote: true,
          indent: addIndent(continuation.indent, QUOTE_INDENT),
        }),
      };
    }

    return {
      usedNumber: true,
      blocks: renderListItemContent(token.tokens ?? [], renderState, { ...listState, isQuote: true }).blocks,
    };
  }

  if (numbering) {
    return {
      usedNumber: true,
      blocks: [
        numberedEmptyListParagraph(listState),
        ...renderBlocks([token], renderState, continuation),
      ],
    };
  }

  return { usedNumber: false, blocks: renderBlocks([token], renderState, continuation) };
}

function listItemStyle(listState) {
  return listState.isQuote ? STYLE_QUOTE : STYLE_LIST;
}

function listItemIndent(listState, isNumbered) {
  const base = isNumbered ? listIndent(listState.listLevel) : listContinuationIndent(listState.listLevel);
  return listState.isQuote ? addIndent(base, QUOTE_INDENT) : base;
}

function listParagraphSpacing(listState) {
  return listState.isTight ? { after: 0 } : undefined;
}

function numberedEmptyListParagraph(listState) {
  return paragraph([textRun('', {})], {
    style: listItemStyle(listState),
    numbering: { numId: listState.numId, listLevel: listState.listLevel },
    justification: 'both',
    indent: listItemIndent(listState, true),
    spacing: listParagraphSpacing(listState),
  });
}

function renderTable(token, renderState, blockState = {}) {
  const tableText = collectText(token);
  const isRtl = textIsRtl(tableText, blockState.rtl ?? renderState.defaultRtl);
  const tableState = { ...renderState, defaultRtl: isRtl };
  const rows = [];

  if (hasTableHeader(token.header)) rows.push(tableRow(token.header, tableState, { isHeader: true }));
  for (const row of token.rows ?? []) rows.push(tableRow(row, tableState));

  const props = [
    xml('w:tblW', { 'w:w': 5000, 'w:type': 'pct' }, null),
    tableBorders(),
  ];

  if (isRtl) props.push(xml('w:bidiVisual', {}, null));
  if (blockState.indent?.left) props.push(xml('w:tblInd', { 'w:w': blockState.indent.left, 'w:type': 'dxa' }, null));

  return xml('w:tbl', {}, xml('w:tblPr', {}, props) + rows.join(''));
}

function hasTableHeader(header = []) {
  return header.some((cell) => cellText(cell).trim().length > 0);
}

function tableRow(cells, renderState, options = {}) {
  const props = options.isHeader ? xml('w:trPr', {}, xml('w:tblHeader', {}, null)) : '';
  return xml('w:tr', {}, props + cells.map((cell) => tableCell(cell, renderState, options)).join(''));
}

function tableCell(cell, renderState, options = {}) {
  const text = cellText(cell);
  const isRtl = textIsRtl(text, renderState.defaultRtl);
  const tokens = trimInlineBoundaryWhitespace(cell.tokens ?? [{ type: 'text', text }]);
  const runs = inlineRuns(tokens, { ...renderState, defaultRtl: isRtl }, { bold: options.isHeader });
  const content = paragraph(runs, { bidi: isRtl, justification: 'both' });
  return xml('w:tc', {}, xml('w:tcPr', {}, xml('w:tcW', { 'w:w': 0, 'w:type': 'auto' }, null)) + content);
}

function cellText(cell) {
  if (typeof cell === 'string') return cell;
  return cell?.text ?? collectText(cell);
}

function tableBorders() {
  const border = (name) => xml(name, { 'w:val': 'nil' }, null);
  return xml('w:tblBorders', {}, [
    border('w:top'),
    border('w:left'),
    border('w:bottom'),
    border('w:right'),
    border('w:insideH'),
    border('w:insideV'),
  ]);
}

// Top-level ordered-list restart rules mirror print-writer.css's counter selectors
// (`h1 + ol, p + ol, h4 + ol, p + h5 + ol, hr + h6 + ol { counter-reset: item; }`,
// plus `ol:first-of-type` for the very first list). Verified empirically against
// that stylesheet: only h1/h4/paragraph force a restart; h5 restarts only when a
// paragraph immediately precedes it; h6 restarts only when an hr immediately
// precedes it. Every other preceding sibling (bullet list, table, code block,
// blockquote, h2/h3, a bare h5/h6, a bare hr) lets numbering continue.
function planOrderedLists(tokens) {
  const groups = new WeakMap();
  let groupCount = 0;
  let sawTopLevelOrderedList = false;
  let prevTopLevel;
  let prevPrevTopLevel;

  function scan(blockTokens, isTopLevel, inheritedGroup) {
    for (const token of blockTokens) {
      if (token.type === 'space') continue;

      if (token.type === 'list') {
        const group = assignListGroup(token, isTopLevel, inheritedGroup);
        for (const item of token.items ?? []) scan(item.tokens ?? [], false, group);
        if (isTopLevel) advanceTopLevel(token);
        continue;
      }

      if (token.type === 'blockquote') {
        scan(token.tokens ?? [], isTopLevel, inheritedGroup);
        if (isTopLevel) advanceTopLevel(token);
        continue;
      }

      if (isTopLevel) advanceTopLevel(token);
    }
  }

  function advanceTopLevel(token) {
    prevPrevTopLevel = prevTopLevel;
    prevTopLevel = token.type === 'heading'
      ? { type: 'heading', rank: headingRank(token.depth) }
      : { type: token.type };
  }

  function assignListGroup(token, isTopLevel, inheritedGroup) {
    if (!token.ordered) return inheritedGroup;

    if (!isTopLevel) {
      if (inheritedGroup) groups.set(token, inheritedGroup);
      return inheritedGroup;
    }

    if (shouldRestartTopLevelOrderedList()) groupCount++;
    sawTopLevelOrderedList = true;
    groups.set(token, groupCount);
    return groupCount;
  }

  function shouldRestartTopLevelOrderedList() {
    if (!sawTopLevelOrderedList) return true;

    const prev = prevTopLevel;
    if (!prev) return true;
    if (prev.type !== 'heading') return prev.type === 'paragraph' || prev.type === 'text';

    if (prev.rank === 1 || prev.rank === 4) return true;
    if (prev.rank === 5) return isParagraphLike(prevPrevTopLevel);
    if (prev.rank === 6) return prevPrevTopLevel?.type === 'hr';
    return false;
  }

  function isParagraphLike(entry) {
    return entry?.type === 'paragraph' || entry?.type === 'text';
  }

  scan(tokens, true, undefined);
  return { groups, count: groupCount };
}

function orderedNumId(group) {
  return ORDERED_NUM_ID_START + Math.max(0, (Number(group) || 1) - 1);
}

function buildDocumentXml(bodyBlocks) {
  return XML_DECLARATION + xml('w:document', {
    'xmlns:w': W_NS,
    'xmlns:r': R_NS,
  }, xml('w:body', {}, bodyBlocks.join('') + sectionProps()));
}

function sectionProps() {
  return xml('w:sectPr', {}, [
    xml('w:pgSz', { 'w:w': PAGE_WIDTH_A4, 'w:h': PAGE_HEIGHT_A4 }, null),
    xml('w:pgMar', {
      'w:top': PAGE_MARGIN_25MM,
      'w:right': PAGE_MARGIN_25MM,
      'w:bottom': PAGE_MARGIN_25MM,
      'w:left': PAGE_MARGIN_25MM,
    }, null),
  ]);
}

function buildStylesXml(defaultRtl = false) {
  const defaultBodyFont = bodyFont(defaultRtl);

  return XML_DECLARATION + xml('w:styles', { 'xmlns:w': W_NS }, [
    documentDefaults(defaultRtl),
    paragraphStyle(STYLE_NORMAL, 'Normal', '', normalParagraphProps(defaultRtl), defaultRunProps(defaultBodyFont, FONT_SIZE_BODY), true),
    headingStyle(1, defaultRtl),
    headingStyle(2, defaultRtl),
    headingStyle(3, defaultRtl),
    headingStyle(4, defaultRtl),
    headingStyle(5, defaultRtl),
    headingStyle(6, defaultRtl),
    paragraphStyle(STYLE_LIST, 'List Paragraph', STYLE_NORMAL, normalParagraphProps(defaultRtl), defaultRunProps(defaultBodyFont, FONT_SIZE_BODY), false),
    paragraphStyle(STYLE_QUOTE, 'Intense Quote', STYLE_NORMAL, quoteParagraphProps(defaultRtl), defaultRunProps(FONT_QUOTE, FONT_SIZE_BODY), true),
    characterStyle(STYLE_LINK, 'Hyperlink', 'DefaultParagraphFont', hyperlinkRunProps()),
  ]);
}

function documentDefaults(defaultRtl = false) {
  return xml('w:docDefaults', {}, [
    xml('w:rPrDefault', {}, defaultRunProps(bodyFont(defaultRtl), FONT_SIZE_BODY)),
    xml('w:pPrDefault', {}, normalParagraphProps(defaultRtl)),
  ]);
}

function headingStyle(rank, defaultRtl = false) {
  return paragraphStyle(
    `Heading${rank}`,
    `heading ${rank}`,
    STYLE_NORMAL,
    headingParagraphProps(rank, defaultRtl),
    headingRunProps(bodyFont(defaultRtl), headingSize(rank), rank !== 6),
    true
  );
}

function paragraphStyle(id, name, basedOn, pPr, rPr, quickFormat) {
  const parts = [xml('w:name', { 'w:val': name }, null)];
  if (basedOn) parts.push(xml('w:basedOn', { 'w:val': basedOn }, null));
  parts.push(xml('w:next', { 'w:val': STYLE_NORMAL }, null));
  if (quickFormat) parts.push(xml('w:qFormat', {}, null));
  parts.push(pPr, rPr);
  return xml('w:style', { 'w:type': 'paragraph', 'w:styleId': id }, parts);
}

function characterStyle(id, name, basedOn, rPr) {
  return xml('w:style', { 'w:type': 'character', 'w:styleId': id }, [
    xml('w:name', { 'w:val': name }, null),
    xml('w:basedOn', { 'w:val': basedOn }, null),
    rPr,
  ]);
}

function defaultRunProps(font, size) {
  return xml('w:rPr', {}, [
    xml('w:rFonts', { 'w:ascii': font, 'w:hAnsi': font, 'w:cs': font }, null),
    xml('w:color', { 'w:val': 'auto' }, null),
    xml('w:sz', { 'w:val': size }, null),
    xml('w:szCs', { 'w:val': size }, null),
  ]);
}

function headingRunProps(font, size, isBold = true) {
  const parts = [xml('w:rFonts', { 'w:ascii': font, 'w:hAnsi': font, 'w:cs': font }, null)];

  if (isBold) parts.push(xml('w:b', {}, null), xml('w:bCs', {}, null));

  parts.push(
    xml('w:color', { 'w:val': 'auto' }, null),
    xml('w:sz', { 'w:val': size }, null),
    xml('w:szCs', { 'w:val': size }, null)
  );

  return xml('w:rPr', {}, parts);
}

function hyperlinkRunProps() {
  return xml('w:rPr', {}, [
    xml('w:color', { 'w:val': 'auto' }, null),
    xml('w:u', { 'w:val': 'single' }, null),
  ]);
}

function normalParagraphProps(defaultRtl = false) {
  const parts = [];
  if (defaultRtl) parts.push(xml('w:bidi', {}, null));
  parts.push(xml('w:jc', { 'w:val': 'both' }, null), spacing());
  return xml('w:pPr', {}, parts);
}

function headingParagraphProps(rank, defaultRtl = false) {
  const parts = [xml('w:keepNext', {}, null)];
  if (defaultRtl) parts.push(xml('w:bidi', {}, null));
  parts.push(spacing(headingSpacing(rank)));
  return xml('w:pPr', {}, parts);
}

function quoteParagraphProps(defaultRtl = false) {
  const parts = [xml('w:ind', { 'w:left': QUOTE_INDENT, 'w:right': QUOTE_INDENT }, null)];
  if (defaultRtl) parts.push(xml('w:bidi', {}, null));
  parts.push(xml('w:jc', { 'w:val': 'both' }, null), spacing());
  return xml('w:pPr', {}, parts);
}

function buildNumberingXml(orderedGroupCount) {
  const nums = [
    abstractNum(BULLET_ABSTRACT_ID, bulletLevels()),
    abstractNum(ORDERED_ABSTRACT_ID, orderedLevels()),
    num(BULLET_NUM_ID, BULLET_ABSTRACT_ID),
  ];

  for (let group = 1; group <= Math.max(1, orderedGroupCount); group++) {
    nums.push(num(orderedNumId(group), ORDERED_ABSTRACT_ID, ORDERED_LIST_LEVELS));
  }

  return XML_DECLARATION + xml('w:numbering', { 'xmlns:w': W_NS }, nums);
}

function bulletLevels() {
  return ['•', '◦', '•', '◦'].map((symbol, listLevel) => numberingLevel(listLevel, 'bullet', symbol));
}

function orderedLevels() {
  return ['%1.', '%1.%2.', '%1.%2.%3.', '%1.%2.%3.%4.']
    .map((pattern, listLevel) => numberingLevel(listLevel, 'decimal', pattern));
}

const ORDERED_LIST_LEVELS = Array.from({ length: MAX_LIST_LEVEL + 1 }, (_, level) => level);

function abstractNum(id, levels) {
  return xml('w:abstractNum', { 'w:abstractNumId': id }, [
    xml('w:multiLevelType', { 'w:val': 'hybridMultilevel' }, null),
    ...levels,
  ]);
}

function numberingLevel(listLevel, format, label) {
  const rPr = format === 'bullet'
    ? xml('w:rPr', {}, xml('w:rFonts', { 'w:ascii': FONT_BODY_LTR, 'w:hAnsi': FONT_BODY_LTR, 'w:cs': FONT_BODY_LTR }, null))
    : '';

  return xml('w:lvl', { 'w:ilvl': listLevel }, [
    xml('w:start', { 'w:val': 1 }, null),
    xml('w:numFmt', { 'w:val': format }, null),
    xml('w:lvlText', { 'w:val': label }, null),
    xml('w:lvlJc', { 'w:val': 'left' }, null),
    xml('w:suff', { 'w:val': 'space' }, null),
    xml('w:pPr', {}, indentProps(listIndent(listLevel))),
    rPr,
  ]);
}

function num(numId, abstractNumId, restartLevels) {
  const abstractRef = xml('w:abstractNumId', { 'w:val': abstractNumId }, null);
  if (!restartLevels) return xml('w:num', { 'w:numId': numId }, abstractRef);

  // Separate <w:num> instances sharing one abstractNumId are not reliably
  // restarted at 1 by Word's own rendering unless each carries an explicit
  // startOverride; without this, numbering can silently continue past a
  // group boundary (e.g. after H1/H4) even though numId itself differs.
  return xml('w:num', { 'w:numId': numId }, [
    abstractRef,
    ...restartLevels.map((ilvl) => xml('w:lvlOverride', { 'w:ilvl': ilvl },
      xml('w:startOverride', { 'w:val': 1 }, null))),
  ]);
}

function buildRootRelsXml() {
  return XML_DECLARATION + xml('Relationships', { xmlns: REL_NS }, xml('Relationship', {
    Id: 'rId1',
    Type: `${OFFICE_REL}/officeDocument`,
    Target: 'word/document.xml',
  }, null));
}

function buildDocumentRelsXml(hyperlinks) {
  const relationships = [
    xml('Relationship', { Id: 'rId1', Type: `${OFFICE_REL}/styles`, Target: 'styles.xml' }, null),
    xml('Relationship', { Id: 'rId2', Type: `${OFFICE_REL}/numbering`, Target: 'numbering.xml' }, null),
  ];

  for (const link of hyperlinks) {
    relationships.push(xml('Relationship', {
      Id: link.rId,
      Type: `${OFFICE_REL}/hyperlink`,
      Target: link.href,
      TargetMode: 'External',
    }, null));
  }

  return XML_DECLARATION + xml('Relationships', { xmlns: REL_NS }, relationships);
}

function buildContentTypesXml() {
  return XML_DECLARATION + xml('Types', { xmlns: CONTENT_TYPES_NS }, [
    xml('Default', { Extension: 'rels', ContentType: 'application/vnd.openxmlformats-package.relationships+xml' }, null),
    xml('Default', { Extension: 'xml', ContentType: 'application/xml' }, null),
    xml('Override', { PartName: '/word/document.xml', ContentType: `${CONTENT_TYPE_BASE}.document.main+xml` }, null),
    xml('Override', { PartName: '/word/styles.xml', ContentType: `${CONTENT_TYPE_BASE}.styles+xml` }, null),
    xml('Override', { PartName: '/word/numbering.xml', ContentType: `${CONTENT_TYPE_BASE}.numbering+xml` }, null),
  ]);
}

function createPackage(files) {
  const localParts = [];
  const centralParts = [];
  const timestamp = dosTimestamp(new Date());
  let offset = 0;

  for (const file of files) {
    const encodedName = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.content, 'utf8');
    const compressed = deflateRawSync(data, { level: 9 });
    const checksum = crc32(data);

    localParts.push(localFileHeader({ encodedName, data, compressed, checksum, timestamp }), encodedName, compressed);
    centralParts.push(centralFileHeader({ encodedName, data, compressed, checksum, timestamp, offset }), encodedName);
    offset += 30 + encodedName.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  return Buffer.concat([...localParts, centralDirectory, endOfCentralDirectory(files.length, centralDirectory.length, offset)]);
}

function localFileHeader(entry) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0x0800, 6);
  header.writeUInt16LE(8, 8);
  header.writeUInt16LE(entry.timestamp.time, 10);
  header.writeUInt16LE(entry.timestamp.date, 12);
  header.writeUInt32LE(entry.checksum, 14);
  header.writeUInt32LE(entry.compressed.length, 18);
  header.writeUInt32LE(entry.data.length, 22);
  header.writeUInt16LE(entry.encodedName.length, 26);
  header.writeUInt16LE(0, 28);
  return header;
}

function centralFileHeader(entry) {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(0x0800, 8);
  header.writeUInt16LE(8, 10);
  header.writeUInt16LE(entry.timestamp.time, 12);
  header.writeUInt16LE(entry.timestamp.date, 14);
  header.writeUInt32LE(entry.checksum, 16);
  header.writeUInt32LE(entry.compressed.length, 20);
  header.writeUInt32LE(entry.data.length, 24);
  header.writeUInt16LE(entry.encodedName.length, 28);
  header.writeUInt16LE(0, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE(0, 38);
  header.writeUInt32LE(entry.offset, 42);
  return header;
}

function endOfCentralDirectory(fileCount, directorySize, directoryOffset) {
  const record = Buffer.alloc(22);
  record.writeUInt32LE(0x06054b50, 0);
  record.writeUInt16LE(0, 4);
  record.writeUInt16LE(0, 6);
  record.writeUInt16LE(fileCount, 8);
  record.writeUInt16LE(fileCount, 10);
  record.writeUInt32LE(directorySize, 12);
  record.writeUInt32LE(directoryOffset, 16);
  record.writeUInt16LE(0, 20);
  return record;
}

function makeCrcTable() {
  return Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    return value >>> 0;
  });
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTimestamp(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** Render Markdown to DOCX bytes without reading or writing files. */
export async function markdownToDocx(source) {
  const tokens = await App.Markdown.lexMarkdown(source);
  const defaultRtl = textIsRtl(collectText(tokens));
  const orderedPlan = planOrderedLists(tokens);
  const hyperlinks = [];
  const renderState = {
    defaultRtl,
    orderedGroups: orderedPlan.groups,
    addHyperlink(href) {
      const rId = `rId${FIRST_EXTERNAL_RID + hyperlinks.length}`;
      hyperlinks.push({ rId, href });
      return rId;
    },
  };

  const bodyBlocks = renderBlocks(tokens, renderState);
  const output = createPackage([
    { name: '[Content_Types].xml', content: buildContentTypesXml() },
    { name: '_rels/.rels', content: buildRootRelsXml() },
    { name: 'word/document.xml', content: buildDocumentXml(bodyBlocks) },
    { name: 'word/_rels/document.xml.rels', content: buildDocumentRelsXml(hyperlinks) },
    { name: 'word/styles.xml', content: buildStylesXml(defaultRtl) },
    { name: 'word/numbering.xml', content: buildNumberingXml(orderedPlan.count) },
  ]);

  return output;
}

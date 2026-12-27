// How the web's note editor shows each line of a note written in the app's Markdown (the rules of
// rich-text.ts): which characters are marks to hide, and what they mean. Nothing is added or left
// out of the text; the editor only draws it differently. Android's formatted box has the same rules
// in Kotlin (modules/ink-canvas, editor/MarkdownPlan.kt): a change here belongs there too.

import { INDENT_MAX, type Align, type BoxKind } from '@/lib/rich-text';
import { isTableDivider } from '@/lib/table';

/** How a run of characters looks. */
export type RunStyle = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  highlight?: boolean;
  code?: boolean;
  link?: boolean;
  /** A ticked item's words. */
  faded?: boolean;
  /** An equation's source. */
  serif?: boolean;
};

/** Some characters of a line (from `start` to `end`, counted from the line's start). */
export type Run = {
  start: number;
  end: number;
  style?: RunStyle;
  /** A mark: not shown. */
  hide?: boolean;
  /** A place mark ("{#Causes}"): shown as a small flag. */
  flag?: boolean;
};

export type LineKind =
  /** A paragraph, or an empty line. */
  | 'text'
  | 'heading'
  | 'bullet'
  /** A numbered or lettered list item: its marker is `marker` ("3.", "C."). */
  | 'number'
  | 'check'
  /** "---": drawn as a line across. */
  | 'rule'
  /** A line of block syntax only (":::center", ":::", a closing "```"): hidden, and short. */
  | 'fence'
  /** A box's first line (":::good Advantages"): its title, the marks hidden. */
  | 'title'
  /** A line shown as a label in place of its words: an image, a diagram, the start of code. */
  | 'label'
  | 'code'
  | 'math'
  /** A line of a table, its "|"s drawn as the lines between cells. */
  | 'row'
  /** The |---|---| line under a table's header. */
  | 'divider';

export type PlanRow = {
  /** The "|"s, from the line's start. */
  pipes: number[];
  /** The cells between them: start and end, from the line's start. */
  cells: [number, number][];
  header: boolean;
  /** Which table of the text. */
  table: number;
  first: boolean;
};

/** How one line of the text is shown. */
export type PlanLine = {
  /** Where it starts in the text, and how long it is (without its "\n"). */
  start: number;
  length: number;
  kind: LineKind;
  /** A heading's level. */
  level: number;
  indent: number;
  marker?: string;
  done?: boolean;
  /** How many characters at the line's start are marks (its indent and list marker): hidden. */
  prefix: number;
  align: Align;
  box?: BoxKind;
  boxTop?: boolean;
  boxBottom?: boolean;
  /** For label lines, and a textbook block's name on its title line. */
  label?: string;
  runs: Run[];
  row?: PlanRow;
  /** A fence line inside a diagram: its source, not shown at all. */
  inside?: boolean;
};

const INLINE = /`([^`\n]+)`|\{#[^{}|\n]{0,80}\}|\[\[([^[\]\n]{1,300})\]\]|\*\*(.+?)\*\*|__(.+?)__|==(.+?)==|~~(.+?)~~|\*([^*\s][^*]*?)\*/g;
/** A pair of marks with nothing between them yet, as the toolbar puts them in: "****". */
const EMPTY_PAIR = /\*\*\*\*|____|====|~~~~/g;

const FENCE_OPEN = /^:::\s*([a-zA-Z]+)\b\s*(.*)$/;
const IMAGE_LINE = /^:::\s*image\s+([A-Za-z0-9-]{1,100})\s*$/i;
const CODE_FENCE = /^```\s*([\w+#.-]*)\s*$/;
const SVG_FENCE = /^```\s*svg\b/i;
const MATH_FENCE = /^```\s*(math|latex|tex|katex)\s*$/i;
const MATH_ENVIRONMENT = /^\\begin\{(equation|align|gather|multline|alignat|flalign)(\*?)\}/;
const RULE_LINE = /^([-*_])(?: *\1){2,}$/;
const CHECK_LINE = /^[-•] \[([ xX])\](?: (.*))?$/;
const NUMBER_LINE = /^(\d+)\. /;
const LETTER_LINE = /^([A-Za-z])\. /;

const ALIGNS = new Map<string, Align>([
  ['left', 'left'],
  ['center', 'center'],
  ['right', 'right'],
]);
const BOX_KINDS = new Map<string, BoxKind>([
  ['good', 'good'],
  ['pros', 'good'],
  ['advantages', 'good'],
  ['bad', 'bad'],
  ['cons', 'bad'],
  ['limitations', 'bad'],
  ['note', 'note'],
  ['info', 'note'],
  ['key', 'note'],
  ['tip', 'note'],
]);
/** Textbook blocks (":::definition Limits") and what the editor calls them. */
const ENV_KINDS = new Map<string, string>([
  ['definition', 'Definition'],
  ['defn', 'Definition'],
  ['theorem', 'Theorem'],
  ['thm', 'Theorem'],
  ['lemma', 'Lemma'],
  ['proposition', 'Proposition'],
  ['prop', 'Proposition'],
  ['corollary', 'Corollary'],
  ['remark', 'Remark'],
  ['proof', 'Proof'],
  ['example', 'Example'],
  ['exercise', 'Exercise'],
  ['exercises', 'Exercise'],
  ['problem', 'Exercise'],
  ['problems', 'Exercise'],
  ['practice', 'Exercise'],
  ['hint', 'Hint'],
  ['solution', 'Solution'],
  ['answer', 'Answer'],
  ['answers', 'Answer'],
  ['summary', 'Summary'],
  ['references', 'References'],
  ['bibliography', 'References'],
]);

const hideAll = (line: string): Run[] => (line ? [{ start: 0, end: line.length, hide: true }] : []);

/** The match of a global pattern at or after `at`. */
function find(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** Every line of the text, as the editor shows it. */
export function planMarkdown(text: string): PlanLine[] {
  const lines = text.split('\n');
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }
  const n = lines.length;
  const out: PlanLine[] = new Array(n);
  /** The blocks open at a line: each sets an alignment or a box. */
  const stack: { align?: Align; box?: BoxKind }[] = [];
  let tables = 0;

  const align = (): Align => stack.findLast((f) => f.align)?.align ?? 'left';
  const box = () => stack.findLast((f) => f.box)?.box;
  const plain = (k: number, kind: LineKind, more: Partial<PlanLine> = {}): PlanLine => ({
    start: starts[k],
    length: lines[k].length,
    kind,
    level: 0,
    indent: 0,
    prefix: 0,
    align: align(),
    box: box(),
    runs: [],
    ...more,
  });
  const fence = (k: number, more: Partial<PlanLine> = {}) => plain(k, 'fence', { runs: hideAll(lines[k]), ...more });
  /** A diagram, from line `from` to line `to`: a label, its source not shown. */
  const diagram = (from: number, to: number) => {
    out[from] = plain(from, 'label', { label: 'Diagram' });
    for (let k = from + 1; k <= Math.min(to, n - 1); k++) out[k] = fence(k, { inside: true });
  };

  let i = 0;
  while (i < n) {
    const line = lines[i];
    const t = line.trim();

    // :::image <id>: one of the note's pictures.
    if (IMAGE_LINE.test(t)) {
      out[i] = plain(i, 'label', { label: 'Picture' });
      i++;
      continue;
    }

    const open = FENCE_OPEN.exec(t);
    if (open) {
      const kind = open[1].toLowerCase();
      const rest = open[2];
      const titleAt = rest ? line.lastIndexOf(rest) : line.length;
      const alignKind = ALIGNS.get(kind);
      if (alignKind) {
        stack.push({ align: alignKind });
        // Words after ":::center" are the block's first line (its marks hidden with the words' own).
        out[i] = rest.trim() ? { ...bareLine(starts[i], line, titleAt), align: align(), box: box() } : fence(i);
        i++;
        continue;
      }
      const env = ENV_KINDS.get(kind);
      const boxKind = BOX_KINDS.get(kind);
      if (env || boxKind) {
        const shown = boxKind ?? 'note';
        stack.push({ box: shown });
        const runs: Run[] = [{ start: 0, end: titleAt, hide: true }];
        inline(line.slice(titleAt), titleAt, { bold: true }, runs);
        out[i] = plain(i, !env && !rest.trim() ? 'fence' : 'title', { box: shown, boxTop: true, label: env, prefix: titleAt, runs });
        i++;
        continue;
      }
      if (kind === 'diagram' || kind === 'svg') {
        const end = fenceEnd(lines, i);
        diagram(i, end);
        i = end + 1;
        continue;
      }
    }

    if (t === ':::' && stack.length > 0) {
      const closed = stack.pop()!;
      out[i] = closed.box ? fence(i, { box: closed.box, boxBottom: true }) : fence(i);
      i++;
      continue;
    }

    // ```svg … ```: a diagram.
    if (SVG_FENCE.test(t)) {
      const end = nextFence(lines, i);
      diagram(i, end);
      i = end + 1;
      continue;
    }

    // Displayed equations.
    const mathEnd = displayMathEnd(lines, i);
    if (mathEnd >= 0) {
      for (let k = i; k <= mathEnd; k++) out[k] = { ...mathLine(starts[k], lines[k], k === i, k === mathEnd), box: box() };
      i = mathEnd + 1;
      continue;
    }

    // ```lang … ``` code; an unclosed fence runs to the end, as in Markdown.
    const code = CODE_FENCE.exec(t);
    if (code) {
      const end = nextFence(lines, i);
      out[i] = plain(i, 'label', { label: code[1] ? `Code · ${code[1]}` : 'Code' });
      for (let k = i + 1; k < Math.min(end, n); k++) out[k] = plain(k, 'code', { align: 'left' });
      if (end < n) out[end] = fence(end);
      i = end + 1;
      continue;
    }

    // A bare <svg>…</svg>.
    if (/^<svg(?=[ >]|$)/i.test(t)) {
      let end = i;
      while (end < n && !/<\/svg>/i.test(lines[end])) end++;
      if (end < n) {
        diagram(i, end);
        i = end + 1;
        continue;
      }
    }

    // Two or more "|" lines in a row make a table.
    if (t.startsWith('|')) {
      let end = i;
      while (end + 1 < n && lines[end + 1].trim().startsWith('|')) end++;
      if (end > i) {
        const divided = isTableDivider(lines[i]);
        const header = !divided && isTableDivider(lines[i + 1]);
        // Its first line is a row, or the |---| line of a table without a header.
        const top = divided ? i + 1 : i;
        for (let k = i; k <= end; k++) {
          out[k] =
            isTableDivider(lines[k])
              ? plain(k, 'divider', { align: 'left', runs: hideAll(lines[k]) })
              : { ...tableRow(starts[k], lines[k], header && k === i, tables, k === top), box: box() };
        }
        tables++;
        i = end + 1;
        continue;
      }
    }

    out[i] = { ...bareLine(starts[i], line, 0), align: align(), box: box() };
    i++;
  }
  return out;
}

/** A table cell's words, as they are typed in: only marks count, and no line is a block ("- " is a dash). */
export function planCell(text: string, align: Align, bold: boolean): PlanLine[] {
  let start = 0;
  return text.split('\n').map((line) => {
    const runs: Run[] = [];
    inline(line, 0, bold ? { bold: true } : {}, runs);
    const plan: PlanLine = { start, length: line.length, kind: 'text', level: 0, indent: 0, prefix: 0, align, runs };
    start += line.length + 1;
    return plan;
  });
}

/** A line that is part of a table: a row of it, or a |---| line. */
export const isOfTable = (line: PlanLine) => line.kind === 'row' || line.kind === 'divider';

/** The lines with the tables' ones hidden, for a text box where the table editor is drawn in their place. */
export const withTablesHidden = (lines: PlanLine[]): PlanLine[] =>
  lines.map((line) =>
    isOfTable(line) ? { ...line, kind: 'divider', prefix: 0, row: undefined, runs: line.length > 0 ? [{ start: 0, end: line.length, hide: true }] : [] } : line,
  );

/** A line of the text that is no block's syntax: a heading, a list item, a rule or a paragraph. */
function bareLine(start: number, line: string, from: number): PlanLine {
  const base: PlanLine = { start, length: line.length, kind: 'text', level: 0, indent: 0, prefix: 0, align: 'left', runs: [] };
  const written = line.slice(from);
  if (!written.trim()) return base;
  const lead = /^[ \t]*/.exec(written)![0];
  const width = [...lead].reduce((sum, c) => sum + (c === '\t' ? 2 : 1), 0);
  const indent = Math.min(INDENT_MAX, Math.floor(width / 2));
  const bare = written.slice(lead.length);
  const at = from + lead.length;

  const item = (kind: LineKind, marker: string | undefined, prefix: number, more: Partial<PlanLine> = {}, style: RunStyle = {}): PlanLine => {
    const runs: Run[] = [{ start: 0, end: at + prefix, hide: true }];
    inline(bare.slice(prefix), at + prefix, style, runs);
    return { ...base, kind, indent, marker, prefix: at + prefix, runs, ...more };
  };

  const heading = /^(#{1,4}) /.exec(bare);
  if (heading) return item('heading', undefined, heading[0].length, { level: heading[1].length }, { bold: true });
  if (RULE_LINE.test(bare.trim())) return { ...base, kind: 'rule', runs: hideAll(line) };
  const check = CHECK_LINE.exec(bare);
  if (check) {
    const done = check[1] !== ' ';
    return item('check', undefined, Math.min(bare.length, 6), { done }, done ? { faded: true, strike: true } : {});
  }
  if (bare.startsWith('- ') || bare.startsWith('• ')) return item('bullet', '•', 2);
  const number = NUMBER_LINE.exec(bare) ?? LETTER_LINE.exec(bare);
  if (number) return item('number', `${number[1]}.`, number[0].length);

  const runs: Run[] = at > 0 ? [{ start: 0, end: at, hide: true }] : [];
  inline(bare, at, {}, runs);
  return { ...base, indent, prefix: at, runs };
}

/** A line of a displayed equation: its "$$" (or "\[", "```math") hidden, the rest in italics. */
function mathLine(start: number, line: string, first: boolean, last: boolean): PlanLine {
  const runs: Run[] = [];
  let from = 0;
  let to = line.length;
  if (first) {
    const t = line.trimStart();
    const open = t.startsWith('$$') || t.startsWith('\\[') ? 2 : MATH_FENCE.test(t.trim()) ? t.length : 0;
    if (open > 0) {
      from = line.length - t.length + open;
      runs.push({ start: 0, end: from, hide: true });
    }
  }
  if (last && to > from) {
    const trimmed = line.trimEnd();
    const closes = (trimmed.endsWith('$$') || trimmed.endsWith('\\]')) && trimmed.length - 2 >= from;
    const close = closes ? 2 : trimmed.trim() === '```' ? trimmed.length - from : 0;
    if (close > 0) {
      to = trimmed.length - close;
      runs.push({ start: to, end: line.length, hide: true });
    }
  }
  const shown = to > from;
  if (shown) runs.push({ start: from, end: to, style: { italic: true, serif: true } });
  runs.sort((a, b) => a.start - b.start);
  return { start, length: line.length, kind: shown ? 'math' : 'fence', level: 0, indent: 0, prefix: 0, align: 'center', runs };
}

/** A row of a table: its "|"s and cells (header cells bold). */
function tableRow(start: number, line: string, header: boolean, table: number, first: boolean): PlanLine {
  const pipes: number[] = [];
  for (let k = 0; k < line.length; k++) {
    // A "|" inside a link to a note ("[[Title|words]]") doesn't split cells.
    if (line.startsWith('[[', k)) {
      const close = line.indexOf(']]', k + 2);
      if (close > 0) {
        k = close + 1;
        continue;
      }
    }
    // "\|" is a "|" in a cell's words.
    if (line[k] === '|' && line[k - 1] !== '\\') pipes.push(k);
  }
  const lead = line.length - line.trimStart().length;
  const runs: Run[] = lead > 0 ? [{ start: 0, end: lead, hide: true }] : [];
  const cells: [number, number][] = [];
  pipes.forEach((pipe, p) => {
    const from = pipe + 1;
    const to = pipes[p + 1] ?? line.length;
    if (p === pipes.length - 1 && !line.slice(from).trim()) return;
    cells.push([from, to]);
    inline(line.slice(from, to), from, header ? { bold: true } : {}, runs);
  });
  return { start, length: line.length, kind: 'row', level: 0, indent: 0, prefix: 0, align: 'left', runs, row: { pipes, cells, header, table, first } };
}

const styled = (style: RunStyle) => Object.keys(style).length > 0;

/** The styled runs of some words that start at `offset` in their line, their marks hidden. */
function inline(s: string, offset: number, style: RunStyle, out: Run[]) {
  let at = 0;
  const words = (from: number, to: number) => {
    if (to > from && styled(style)) out.push({ start: offset + from, end: offset + to, style });
  };
  while (at < s.length) {
    const empty = find(EMPTY_PAIR, s, at);
    const m = find(INLINE, s, at);
    // An empty pair of marks (the toolbar's "****", ready to type in): both hidden.
    if (empty && (!m || empty.index < m.index)) {
      words(at, empty.index);
      const o = offset + empty.index;
      out.push({ start: o, end: o + 2, hide: true }, { start: o + 2, end: o + 4, hide: true });
      at = empty.index + 4;
      continue;
    }
    if (!m) break;
    words(at, m.index);
    const o = offset + m.index;
    const [whole, code, link, bold, underline, highlight, strike] = m;
    const end = o + whole.length;
    if (code !== undefined) {
      out.push({ start: o, end: o + 1, hide: true }, { start: o + 1, end: end - 1, style: { ...style, code: true } }, { start: end - 1, end, hide: true });
    } else if (whole.startsWith('{#')) {
      out.push({ start: o, end, flag: true });
    } else if (link !== undefined) {
      // [[Title|the words shown]]: only the words show.
      const wordsAt = o + 2 + link.indexOf('|') + 1;
      out.push({ start: o, end: wordsAt, hide: true });
      if (end - 2 > wordsAt) out.push({ start: wordsAt, end: end - 2, style: { ...style, link: true } });
      out.push({ start: end - 2, end, hide: true });
    } else {
      const add: RunStyle =
        bold !== undefined
          ? { bold: true }
          : underline !== undefined
            ? { underline: true }
            : highlight !== undefined
              ? { highlight: true }
              : strike !== undefined
                ? { strike: true }
                : { italic: true };
      const mark = add.italic ? 1 : 2;
      out.push({ start: o, end: o + mark, hide: true });
      inline(whole.slice(mark, whole.length - mark), o + mark, { ...style, ...add }, out);
      out.push({ start: end - mark, end, hide: true });
    }
    at = m.index + whole.length;
  }
  words(at, s.length);
}

/** The line of the next "```" after line `i`, or the number of lines when there is none. */
function nextFence(lines: string[], i: number): number {
  let end = i + 1;
  while (end < lines.length && !lines[end].trim().startsWith('```')) end++;
  return end;
}

/** The line of the ":::" closing the block opened on line `start` (the last line if none does). */
function fenceEnd(lines: string[], start: number): number {
  let depth = 0;
  for (let k = start + 1; k < lines.length; k++) {
    const t = lines[k].trim();
    if (t === ':::') {
      if (depth === 0) return k;
      depth--;
    } else if (FENCE_OPEN.test(t) && !IMAGE_LINE.test(t)) {
      depth++;
    }
  }
  return lines.length - 1;
}

/** The last line of a displayed equation starting on line `i`, or -1 (an unclosed one isn't one). */
function displayMathEnd(lines: string[], i: number): number {
  const first = lines[i].trim();
  const closedBy = (open: string, close: string) => {
    const rest = first.slice(open.length);
    if (rest.endsWith(close) && rest.trim().length > close.length) {
      const math = rest.slice(0, -close.length);
      return math.includes(open) || math.includes(close) ? -1 : i;
    }
    for (let j = i + 1; j < lines.length; j++) if (lines[j].trimEnd().endsWith(close)) return j;
    return -1;
  };
  if (first.startsWith('$$')) return closedBy('$$', '$$');
  if (first.startsWith('\\[')) return closedBy('\\[', '\\]');
  if (MATH_FENCE.test(first)) {
    const end = nextFence(lines, i);
    return end < lines.length ? end : -1;
  }
  const env = MATH_ENVIRONMENT.exec(first);
  if (env) {
    const close = `\\end{${env[1]}${env[2]}}`;
    for (let j = i; j < lines.length; j++) if (lines[j].includes(close)) return j;
  }
  return -1;
}

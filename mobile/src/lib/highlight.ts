// Highlighting words while reading: splits a note's text into tappable words that remember where
// they are in the text, so a picked section can be wrapped in "==" marks (see rich-text.ts).
import { latexToText, nextInlineMath } from '@/lib/math-text';
import { toPlainText } from '@/lib/rich-text';

export type HighlightWord = {
  /** Where the word is in the note's text. */
  start: number;
  end: number;
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Highlighted words: where the two "==" around them are. */
  mark?: { open: number; close: number };
  /** Words with the same run have no formatting marks between them, so one "==" pair can hold them. */
  run: number;
};

export type HighlightLine = {
  kind: 'heading' | 'bullet' | 'number' | 'row' | 'text' | 'blank';
  /** "•", "3." … */
  marker?: string;
  words: HighlightWord[];
};

// The same marks, in the same order, as rich-text.ts reads them.
const INLINE = /\*\*(.+?)\*\*|__(.+?)__|==(.+?)==|\*([^*\s][^*]*?)\*/;
const PREFIX = /^(#{1,4} |- |• |(\d+)\. )/;
/** A formula is hidden as this while marks are read, so its signs aren't taken for marks. */
const HIDDEN = '\u0001';

type Style = Pick<HighlightWord, 'bold' | 'italic' | 'underline' | 'mark'>;

/** The line with every formula hidden (same length, so places don't move), and the formulas. */
function hideFormulas(line: string) {
  const formulas: { start: number; end: number; text: string }[] = [];
  let masked = line;
  for (let at = 0; ; ) {
    const found = nextInlineMath(line, at);
    if (!found) return { masked, formulas };
    formulas.push({ start: found.start, end: found.end, text: latexToText(found.math) });
    masked = masked.slice(0, found.start) + HIDDEN.repeat(found.end - found.start) + masked.slice(found.end);
    at = found.end;
  }
}

/** The words of one line (or table cell), which starts at `offset` in the note's text. */
function lineWords(line: string, offset: number, nextRun: () => number): HighlightWord[] {
  const { masked, formulas } = hideFormulas(line);

  const shown = (start: number, end: number) => {
    let out = '';
    let at = start;
    for (const f of formulas) {
      if (f.start < start || f.end > end) continue;
      out += line.slice(at, f.start) + f.text;
      at = f.end;
    }
    return (out + line.slice(at, end)).replace(/\\\$/g, '$');
  };

  const words: HighlightWord[] = [];
  const plain = (from: number, to: number, style: Style) => {
    const run = nextRun();
    for (const m of masked.slice(from, to).matchAll(/\S+/g)) {
      const start = from + m.index;
      const end = start + m[0].length;
      words.push({ ...style, run, start: offset + start, end: offset + end, text: shown(start, end) });
    }
  };
  const read = (from: number, to: number, style: Style) => {
    let at = from;
    while (at < to) {
      const match = INLINE.exec(masked.slice(at, to));
      if (!match) return plain(at, to, style);
      const open = at + match.index;
      const end = open + match[0].length;
      if (open > at) plain(at, open, style);
      const [, bold, underline, highlight] = match;
      if (bold !== undefined) read(open + 2, end - 2, { ...style, bold: true });
      else if (underline !== undefined) read(open + 2, end - 2, { ...style, underline: true });
      else if (highlight !== undefined) read(open + 2, end - 2, { ...style, mark: { open: offset + open, close: offset + end - 2 } });
      else read(open + 1, end - 1, { ...style, italic: true });
      at = end;
    }
  };
  read(0, line.length, {});
  return words;
}

/** The last line of a part that can't be highlighted (code, equation, diagram) opened at `i`, or null. */
function skippedUntil(lines: string[], i: number): number | null {
  const first = lines[i].trim();
  const find = (from: number, test: (line: string) => boolean) => {
    for (let j = from; j < lines.length; j++) if (test(lines[j].trim())) return j;
    return null;
  };
  if (first.startsWith('```')) return find(i + 1, (l) => l.startsWith('```')) ?? lines.length;
  if (/^:::\s*(diagram|svg)\b/i.test(first)) return find(i + 1, (l) => l === ':::') ?? lines.length;
  if (/^<svg[\s>]/i.test(first)) return find(i, (l) => /<\/svg>/i.test(l));
  const env = /^\\begin\{([a-z]+\*?)\}/i.exec(first);
  if (env) return find(i, (l) => l.includes(`\\end{${env[1]}}`));
  for (const [open, close] of [['$$', '$$'], ['\\[', '\\]']]) {
    if (!first.startsWith(open)) continue;
    const rest = first.slice(open.length);
    if (rest.endsWith(close) && rest.length > close.length) return i;
    // "$$a$$ and more" is a line of text with a formula in it.
    if (rest.includes(close)) return null;
    return find(i + 1, (l) => l.endsWith(close));
  }
  return null;
}

/** A note's text as lines of words. Code, equations, diagrams and images are left out. */
export function highlightLines(text: string): HighlightLine[] {
  const lines = text.split('\n');
  let runs = 0;
  const nextRun = () => runs++;
  const out: HighlightLine[] = [];
  let offset = 0;
  let skipTo = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const start = offset;
    offset += line.length + 1;
    if (i <= skipTo) continue;
    const trimmed = line.trim();
    const end = skippedUntil(lines, i);
    if (end !== null) {
      skipTo = end;
    } else if (trimmed === '') {
      out.push({ kind: 'blank', words: [] });
    } else if (trimmed.startsWith(':::')) {
      // The first and last lines of a box or textbook block, and image lines.
      continue;
    } else if (trimmed.startsWith('|')) {
      if (/^[\s|:-]+$/.test(trimmed)) continue;
      // Each cell on its own, so a highlight never runs across a "|" (formulas may hold one).
      const words: HighlightWord[] = [];
      for (const cell of hideFormulas(line).masked.matchAll(/[^|]+/g)) {
        words.push(...lineWords(line.slice(cell.index, cell.index + cell[0].length), start + cell.index, nextRun));
      }
      out.push({ kind: 'row', words });
    } else {
      const prefix = PREFIX.exec(line);
      const skip = prefix?.[0].length ?? 0;
      const kind = !prefix ? 'text' : prefix[0].startsWith('#') ? 'heading' : prefix[2] ? 'number' : 'bullet';
      const marker = kind === 'number' ? `${prefix?.[2]}.` : kind === 'bullet' ? '•' : undefined;
      out.push({ kind, marker, words: lineWords(line.slice(skip), start + skip, nextRun) });
    }
  }
  return out;
}

const wordsOf = (text: string) => highlightLines(text).flatMap((line) => line.words);

/**
 * Highlights every word from the one starting at `a` to the one starting at `b` (in either
 * order). Words already highlighted stay as they are. A section with bold or other marks inside
 * it gets one "==" pair for each part, so the marks never cross.
 */
export function highlightRange(text: string, a: number, b: number): string {
  const from = Math.min(a, b);
  const to = Math.max(a, b);
  const parts = new Map<number, { start: number; end: number }>();
  for (const word of wordsOf(text)) {
    if (word.start < from || word.start > to || word.mark) continue;
    const part = parts.get(word.run);
    if (part) part.end = word.end;
    else parts.set(word.run, { start: word.start, end: word.end });
  }

  let out = text;
  // Last part first, so the places of the earlier ones don't move.
  for (const { start, end } of [...parts.values()].sort((x, y) => y.start - x.start)) {
    const next = `${out.slice(0, start)}==${out.slice(start, end)}==${out.slice(end)}`;
    // Text with its own "=" signs can't always be marked: leave it rather than change what it says.
    if (toPlainText(next) === toPlainText(out)) out = next;
  }
  return out;
}

/** Takes off the highlight holding the word that starts at `at`. */
export function removeHighlight(text: string, at: number): string {
  const mark = wordsOf(text).find((word) => word.start === at)?.mark;
  if (!mark) return text;
  return text.slice(0, mark.open) + text.slice(mark.open + 2, mark.close) + text.slice(mark.close + 2);
}

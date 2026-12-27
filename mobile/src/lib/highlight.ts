// Highlighting words while reading: splits a note's text into tappable words that remember where
// they are in the text, so a picked section can be wrapped in "==" marks (see rich-text.ts).
import { latexToText, nextInlineMath } from '@/lib/math-text';
import { lineMarkTokens, NOTE_LINK, readNoteLink, toPlainText } from '@/lib/rich-text';
import { cellRanges, isTableDivider } from '@/lib/table';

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
  /** Where the line's place marks ("{#…}") are in the note's text: they aren't words. */
  marks: { start: number; end: number }[];
};

// The same marks, in the same order, as rich-text.ts reads them.
const INLINE = /\*\*(.+?)\*\*|__(.+?)__|==(.+?)==|\*([^*\s][^*]*?)\*/;
/** A line's heading, list or checklist ("- [ ] ") prefix; the box's mark, or the number, in its groups. */
const PREFIX = /^(#{1,4} |[-•] \[([ xX])\] |- |• |(\d+)\. )/;
/** A formula is hidden as this while marks are read, so its signs aren't taken for marks. */
const HIDDEN = '\u0001';
/** A place mark ("{#…}") is hidden as this: it is no word, and a word next to it starts or ends there. */
const MARK_HIDDEN = '\u0002';
/** A note link ("[[Title]]") is hidden as this while the line's words are found: its words are added for it. */
const LINK_HIDDEN = '\u0003';

/** The text with its note links hidden (same length), so the "|" in "[[Title|words]]" splits nothing. */
const hideLinks = (text: string) => (text.includes('[[') ? text.replace(NOTE_LINK, (link) => LINK_HIDDEN.repeat(link.length)) : text);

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
  const hidden = hideFormulas(line);
  const formulas = hidden.formulas;
  let masked = hidden.masked;
  for (const mark of lineMarkTokens(line)) {
    masked = masked.slice(0, mark.start) + MARK_HIDDEN.repeat(mark.end - mark.start) + masked.slice(mark.end);
  }
  // A note link shows its words, each of them standing for the whole link, so a highlight (or a
  // mark) goes round all of it and never into its brackets.
  const links: { start: number; end: number; words: string[] }[] = [];
  for (const link of masked.matchAll(NOTE_LINK)) {
    const start = link.index;
    const end = start + link[0].length;
    links.push({ start, end, words: readNoteLink(line.slice(start + 2, end - 2)).text.split(/\s+/).filter(Boolean) });
  }
  masked = hideLinks(masked);
  // The line's own characters from `a` to `b`, without any mark in between.
  const visible = (a: number, b: number) => {
    let out = '';
    for (let k = a; k < b; k++) if (masked[k] !== MARK_HIDDEN) out += line[k];
    return out;
  };

  const shown = (start: number, end: number) => {
    let out = '';
    let at = start;
    for (const f of formulas) {
      if (f.start < start || f.end > end) continue;
      out += visible(at, f.start) + f.text;
      at = f.end;
    }
    return (out + visible(at, end)).replace(/\\([$|])/g, '$1');
  };

  const words: HighlightWord[] = [];
  const plain = (from: number, to: number, style: Style) => {
    const run = nextRun();
    for (const m of masked.slice(from, to).matchAll(/\S+/g)) {
      let start = from + m.index;
      let end = start + m[0].length;
      // A mark written against a word ("{#}Binary") isn't part of it.
      while (start < end && masked[start] === MARK_HIDDEN) start++;
      while (end > start && masked[end - 1] === MARK_HIDDEN) end--;
      if (start === end) continue;
      let at = start;
      for (const link of links) {
        if (link.end <= start || link.start >= end) continue;
        if (link.start > at) words.push({ ...style, run, start: offset + at, end: offset + link.start, text: shown(at, link.start) });
        for (const word of link.words) words.push({ ...style, run, start: offset + link.start, end: offset + link.end, text: word });
        at = link.end;
      }
      if (at < end) words.push({ ...style, run, start: offset + at, end: offset + end, text: shown(at, end) });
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
      out.push({ kind: 'blank', words: [], marks: [] });
    } else if (trimmed.startsWith(':::')) {
      // The first and last lines of a box or textbook block, and image lines.
      continue;
    } else if (trimmed.startsWith('|')) {
      if (isTableDivider(trimmed) || trimmed === '|') continue;
      // Each cell on its own, and each line in it ("<br>"), so a highlight never runs across a "|".
      const words: HighlightWord[] = [];
      for (const [from, to] of cellRanges(line)) {
        let at = from;
        for (const part of line.slice(from, to).split(/(<br\s*\/?>)/i)) {
          if (!part.startsWith('<br')) words.push(...lineWords(part, start + at, nextRun));
          at += part.length;
        }
      }
      out.push({ kind: 'row', words, marks: marksAt(line, start) });
    } else {
      const prefix = PREFIX.exec(line);
      const skip = prefix?.[0].length ?? 0;
      const kind = !prefix ? 'text' : prefix[0].startsWith('#') ? 'heading' : prefix[3] ? 'number' : 'bullet';
      const box = prefix?.[2];
      const marker = kind === 'number' ? `${prefix?.[3]}.` : kind === 'bullet' ? (box ? (box === ' ' ? '☐' : '☑') : '•') : undefined;
      out.push({ kind, marker, words: lineWords(line.slice(skip), start + skip, nextRun), marks: marksAt(line, start) });
    }
  }
  return out;
}

/** A line's place marks, where they are in the note's text (the line starts at `offset`). */
const marksAt = (line: string, offset: number) =>
  lineMarkTokens(line).map((mark) => ({ start: offset + mark.start, end: offset + mark.end }));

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

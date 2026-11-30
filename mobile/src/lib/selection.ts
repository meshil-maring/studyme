// Text picked in the textbook reader, found again in the note's own text: the reader only knows
// what it shows (numbered headings, typeset maths), so the picked words are matched against the
// note's words, and where the selection was on the page settles which match when there are several.
import type { Note } from '@/data/types';
import { highlightLines, highlightRange, removeHighlight, type HighlightWord } from '@/lib/highlight';
import { bodyWithoutTitle } from '@/lib/notes';

export type PartKey = 'body' | 'summary' | number;
/** A part of the note that can be highlighted: the text, a Cornell row's notes, or the summary. */
export type Part = { key: PartKey; label?: string; text: string; from: number };

export function noteParts(note: Note): Part[] {
  if (note.style !== 'cornell') {
    // A first heading that only repeats the title isn't shown; what is shown is the end of the body.
    const from = note.body.length - bodyWithoutTitle(note.body, note.title).length;
    return [{ key: 'body', text: note.body, from }];
  }
  return [
    ...note.rows.map((row, i) => ({ key: i, label: row.cue, text: row.notes, from: 0 })),
    ...(note.summary ? [{ key: 'summary' as const, label: 'Summary', text: note.summary, from: 0 }] : []),
  ];
}

export function withPart(note: Note, key: PartKey, text: string): Note {
  if (key === 'body') return { ...note, body: text };
  if (key === 'summary') return { ...note, summary: text };
  return { ...note, rows: note.rows.map((row, i) => (i === key ? { ...row, notes: text } : row)) };
}

/** What the reader says about its selection. */
export type ReaderSelection = {
  text: string;
  /** How far through the page the selection starts, 0–1; null if not known. */
  position: number | null;
  /** The title of the section it is in, if any. */
  section: string | null;
};

/** A word as compared: lower case, letters and digits only. */
export const normalizeWord = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export const selectionWords = (text: string) => text.split(/\s+/).map(normalizeWord).filter(Boolean);

type Located = { part: Part; words: HighlightWord[] };
type Indexed = { part: Part; word: HighlightWord; norm: string; index: number };

/** The selection's words in the note, or null if they can't be found. */
export function locateSelection(note: Note, selection: ReaderSelection): Located | null {
  const withNumbers = selectionWords(selection.text);
  if (withNumbers.length === 0) return null;
  // A list's numbers ("1.", "2.") are shown on the page but aren't words of the text.
  const withoutNumbers = selection.text
    .split(/\s+/)
    .filter((word) => !/^\d+[.)]$/.test(word))
    .map(normalizeWord)
    .filter(Boolean);

  const parts = noteParts(note).map((part) => {
    const shown = part.text.slice(part.from);
    return highlightLines(shown)
      .flatMap((line) => line.words)
      .map((word) => ({ word, norm: normalizeWord(word.text) }))
      .filter((w) => w.norm !== '');
  });
  const all: Indexed[][] = [];
  let index = 0;
  noteParts(note).forEach((part, i) => {
    all.push(parts[i].map(({ word, norm }) => ({ part, word, norm, index: index++ })));
  });
  const total = Math.max(1, index);

  // A selection can start or end part way through a word.
  const matches = (words: Indexed[], at: number, want: string[]) => {
    if (at + want.length > words.length) return false;
    if (want.length === 1) return words[at].norm.includes(want[0]);
    if (!words[at].norm.endsWith(want[0])) return false;
    if (!words[at + want.length - 1].norm.startsWith(want[want.length - 1])) return false;
    for (let k = 1; k < want.length - 1; k++) if (words[at + k].norm !== want[k]) return false;
    return true;
  };

  const find = (want: string[]) => {
    const found: Indexed[][] = [];
    for (const words of all) {
      for (let at = 0; at < words.length; at++) {
        if (matches(words, at, want)) found.push(words.slice(at, at + want.length));
      }
    }
    return found;
  };

  // The page may show a few words the text doesn't have (a heading's number, a label) at either
  // end: up to three are left out, fewest first. Then the same without a list's numbers.
  let found: Indexed[][] = [];
  search: for (const wanted of [withNumbers, withoutNumbers]) {
    for (let drop = 0; drop <= Math.min(3, wanted.length - 1); drop++) {
      for (let head = 0; head <= drop; head++) {
        found = find(wanted.slice(head, wanted.length - (drop - head)));
        if (found.length > 0) break search;
      }
    }
  }
  if (found.length === 0) return null;

  // Several places say the same: take the one nearest to where the selection was on the page.
  const position = selection.position;
  const best =
    position === null
      ? found[0]
      : found.reduce((a, b) => (Math.abs(b[0].index / total - position) < Math.abs(a[0].index / total - position) ? b : a));
  return { part: best[0].part, words: best.map((w) => w.word) };
}

/**
 * The note with the selection highlighted, or, if every word picked is highlighted already,
 * with those highlights taken off. Null if the words can't be found in the note.
 */
export function toggleSelectionHighlight(note: Note, selection: ReaderSelection): Note | null {
  const located = locateSelection(note, selection);
  if (!located) return null;
  const { part, words } = located;
  let shown = part.text.slice(part.from);
  if (words.every((w) => w.mark)) {
    // Each highlight once, last first, so the places of the earlier ones don't move.
    const opens = [...new Map(words.map((w) => [w.mark!.open, w.start])).values()].sort((a, b) => b - a);
    for (const at of opens) shown = removeHighlight(shown, at);
  } else {
    shown = highlightRange(shown, words[0].start, words[words.length - 1].start);
  }
  const text = part.text.slice(0, part.from) + shown;
  return text === part.text ? null : withPart(note, part.key, text);
}

// A list marker: "1." "2)" "(3)" "a." "b)" "(c)" "iv." "IV)", not followed by more of a word or
// number ("e.g.", "3.5"). Group 1 is the number, letter or numeral.
const MARKER_BODY = String.raw`\(?(\d{1,2}|[a-zA-Z]|[ivxIVX]{1,4})[.)]`;
const MARKER_AT = new RegExp(String.raw`(^|\s)${MARKER_BODY}(?![a-zA-Z]\.|\d)(?=\s*\S)`, 'g');
/** A marker at the start of a line, maybe without a space after it ("2.Single"). */
const LINE_MARKER = new RegExp(String.raw`^(${MARKER_BODY})(?=[^\s.)\d])`);
const STARTS_WITH_MARKER = new RegExp(String.raw`^${MARKER_BODY}\s`);

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10 };
function romanValue(text: string): number | null {
  if (!/^[ivx]+$/i.test(text)) return null;
  let total = 0;
  const digits = [...text.toLowerCase()].map((c) => ROMAN[c]);
  digits.forEach((d, i) => (total += d < (digits[i + 1] ?? 0) ? -d : d));
  return total;
}

/** The ways a marker can count: as a number, a letter or a roman numeral (keyed so kinds don't mix). */
function markerValues(label: string): { kind: string; value: number }[] {
  if (/^\d+$/.test(label)) return [{ kind: 'number', value: Number(label) }];
  const out: { kind: string; value: number }[] = [];
  const upper = label === label.toUpperCase();
  if (label.length === 1) out.push({ kind: upper ? 'LETTER' : 'letter', value: label.toLowerCase().charCodeAt(0) - 96 });
  const roman = romanValue(label);
  if (roman !== null) out.push({ kind: upper ? 'ROMAN' : 'roman', value: roman });
  return out;
}

/**
 * Where points that run on inside a line start: markers that count on from each other
 * (1, 2, 3 / a, b, c / i, ii, iii), two or more of them, so a lone "A." in a sentence stays.
 */
function pointStarts(text: string): number[] {
  type Found = { at: number; values: { kind: string; value: number }[] };
  const found: Found[] = [];
  for (const m of text.matchAll(MARKER_AT)) {
    found.push({ at: m.index + m[1].length, values: markerValues(m[2]) });
  }
  const used = new Set<number>();
  const starts: number[] = [];
  for (;;) {
    let best: number[] = [];
    for (let i = 0; i < found.length; i++) {
      if (used.has(i)) continue;
      for (const { kind, value } of found[i].values) {
        const chain = [i];
        let next = value + 1;
        for (let j = i + 1; j < found.length; j++) {
          if (used.has(j)) continue;
          if (found[j].values.some((v) => v.kind === kind && v.value === next)) {
            chain.push(j);
            next++;
          }
        }
        if (chain.length > best.length) best = chain;
      }
    }
    if (best.length < 2) return starts.sort((a, b) => a - b);
    for (const i of best) {
      used.add(i);
      starts.push(found[i].at);
    }
  }
}

/**
 * Picked text tidied for a card: each line's spaces tidied, at most one empty line between
 * paragraphs, and numbered or lettered points ("1. … 2. …", "a) … b) …", "i. … ii. …") each on a
 * line of their own, also when the note ran them together in one paragraph.
 */
export function formatPickedText(text: string): string {
  let out = text
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Last first, so the places of the earlier ones don't move.
  for (const at of pointStarts(out).reverse()) {
    if (at === 0 || out[at - 1] === '\n') continue;
    out = `${out.slice(0, at).trimEnd()}\n${out.slice(at)}`;
  }

  // "2.Single" → "2. Single".
  return out
    .split('\n')
    .map((line) => line.replace(LINE_MARKER, '$1 '))
    .join('\n');
}

/**
 * A first draft of a card from picked text. "Term: meaning" on the first line splits into question
 * and answer; else the section's title is the question and the text the answer.
 */
export function cardFromSelection(selection: ReaderSelection): { front: string; back: string } {
  const text = formatPickedText(selection.text);
  const [first, ...rest] = text.split('\n');
  const split = STARTS_WITH_MARKER.test(first) ? null : /^([^:–—]{2,80}?)\s*(?::|\s[–—]\s)\s*(.*)$/.exec(first);
  if (split) {
    const back = [split[2], ...rest].join('\n').trim();
    if (back.length >= 2) return { front: split[1].trim(), back };
  }
  return { front: selection.section ?? '', back: text };
}

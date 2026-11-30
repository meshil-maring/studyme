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

/** A first draft of a card from picked text: "term: meaning" splits, else the section asks for it. */
export function cardFromSelection(selection: ReaderSelection): { front: string; back: string } {
  const text = selection.text.replace(/\s+/g, ' ').trim();
  const split = /^([^:–—]{2,80}?)\s*(?::|\s[–—]\s)\s*(.{2,})$/.exec(text);
  if (split) return { front: split[1].trim(), back: split[2].trim() };
  return { front: selection.section ?? '', back: text };
}

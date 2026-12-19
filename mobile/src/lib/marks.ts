// Marks: places in a note the student can jump back to, written "{#name}" in the text (see
// rich-text.ts). The textbook reader and the standard view number them in reading order and list
// them at the side; here they are found again in the note's own text to add, rename or remove one.
import type { Note } from '@/data/types';
import {
  lineMarkTokens,
  markToken,
  parseRichText,
  shortLabel,
  type Block,
  type Edit,
  type Selection,
  type Span,
  type SpanMark,
} from '@/lib/rich-text';
import { locateSelection, searchedParts, withPart, type Part, type ReaderSelection } from '@/lib/selection';

export { markToken };

/** A mark of a text, as the reader lists it: its number in reading order and its name. */
export type TextMark = Pick<SpanMark, 'index' | 'label' | 'named' | 'line' | 'nth'>;

/** Every mark in blocks of text, in reading order. */
export function blockMarks(blocks: Block[]): TextMark[] {
  const out: TextMark[] = [];
  const spans = (list: Span[]) => {
    for (const s of list) if (s.mark) out.push({ ...s.mark });
  };
  const visit = (list: Block[]) => {
    for (const block of list) {
      spans(block.spans);
      for (const row of [...(block.header ? [block.header] : []), ...(block.rows ?? [])]) for (const cell of row) spans(cell);
      visit(block.children ?? []);
    }
  };
  visit(blocks);
  return out;
}

/** Every mark in a text, in reading order. */
export const textMarks = (text: string): TextMark[] => blockMarks(parseRichText(text));

/** A mark of a note: which part of the note it is in, and that part's text as shown. */
export type NoteMark = TextMark & { part: Part; shown: string };

/**
 * A note's marks in the order the reader shows them: the text (or, in a Cornell note, each cue
 * and its notes, then the summary). `index` counts across the whole note.
 */
export function noteMarks(note: Note): NoteMark[] {
  let index = 0;
  return searchedParts(note).flatMap((part) => {
    const shown = part.text.slice(part.from);
    return textMarks(shown).map((mark) => ({ ...mark, index: index++, part, shown }));
  });
}

/** Where a mark's "{#…}" is in the text it was read from, or null if it isn't there any more. */
export function markRange(text: string, mark: Pick<TextMark, 'line' | 'nth'>): { start: number; end: number } | null {
  const lines = text.split('\n');
  if (mark.line < 0 || mark.line >= lines.length) return null;
  const token = lineMarkTokens(lines[mark.line])[mark.nth];
  if (!token) return null;
  let offset = 0;
  for (let i = 0; i < mark.line; i++) offset += lines[i].length + 1;
  return { start: offset + token.start, end: offset + token.end };
}

/** The note with a part's shown text replaced; null if nothing changed. */
function withShown(note: Note, part: Part, shown: string): Note | null {
  const text = part.text.slice(0, part.from) + shown;
  return text === part.text ? null : withPart(note, part.key, text);
}

/** The text without the mark from `start` to `end`, and without the space that would be left doubled. */
function cut(text: string, start: number, end: number): string {
  const before = text.slice(0, start);
  const after = text.slice(end);
  // "Binary search {#}" → "Binary search"; "a {#x} b" → "a b".
  if (before.endsWith(' ') && (after === '' || after.startsWith(' ') || after.startsWith('\n'))) {
    return before.slice(0, -1) + after;
  }
  return before + after;
}

/** The note with mark `index` (as noteMarks numbers them) taken off; null if it can't be found. */
export function removeMark(note: Note, index: number): Note | null {
  const mark = noteMarks(note)[index];
  const range = mark ? markRange(mark.shown, mark) : null;
  if (!mark || !range) return null;
  return withShown(note, mark.part, cut(mark.shown, range.start, range.end));
}

/** The note with mark `index` renamed ('' names it after its words again); null if it can't be found. */
export function renameMark(note: Note, index: number, label: string): Note | null {
  const mark = noteMarks(note)[index];
  const range = mark ? markRange(mark.shown, mark) : null;
  if (!mark || !range) return null;
  return withShown(note, mark.part, mark.shown.slice(0, range.start) + markToken(label) + mark.shown.slice(range.end));
}

/** The line around offset `at` of a text: where it starts and ends. */
function lineAround(text: string, at: number): { start: number; end: number } {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  const next = text.indexOf('\n', at);
  return { start, end: next === -1 ? text.length : next };
}

const isHeadingLine = (line: string) => /^#{1,4} /.test(line);

/**
 * Marks the place at offset `at` of a text (where a word starts), or takes its mark off if it has
 * one. In a heading (or when `heading` says the whole line is one, as a Cornell cue is) the mark
 * goes at the end of the line and is named after the heading; elsewhere it goes just before the
 * word (and any "**" or "==" opening there), named `label`. A mark already there (a space or
 * formatting marks between) is taken off instead.
 */
export function toggleMarkAt(
  text: string,
  at: number,
  label: string,
  heading = false,
  /** 'add' leaves a mark that is already there (and says it is marked). */
  mode: 'toggle' | 'add' = 'toggle',
): { text: string; marked: boolean } {
  const line = lineAround(text, at);
  const lineText = text.slice(line.start, line.end);
  const tokens = lineMarkTokens(lineText);
  if (heading || isHeadingLine(lineText)) {
    if (tokens.length > 0 && mode === 'add') return { text, marked: true };
    if (tokens.length > 0) {
      // Every mark in the heading goes, last first so the places of the others don't move.
      let out = lineText;
      for (const t of [...tokens].reverse()) out = cut(out, t.start, t.end);
      return { text: text.slice(0, line.start) + out + text.slice(line.end), marked: false };
    }
    const kept = lineText.trimEnd();
    return { text: `${text.slice(0, line.start)}${kept} ${markToken()}${text.slice(line.start + kept.length)}`, marked: true };
  }
  const column = at - line.start;
  const before = tokens.find((t) => t.end <= column && /^[\s*_=~]*$/.test(lineText.slice(t.end, column)));
  if (before && mode === 'add') return { text, marked: true };
  if (before) {
    return { text: text.slice(0, line.start) + cut(lineText, before.start, before.end) + text.slice(line.end), marked: false };
  }
  // Before the "**" or "==" that opens the word, so the mark isn't inside the formatting.
  let place = at;
  while (place > line.start && /[*_=~]/.test(text[place - 1])) place--;
  return { text: text.slice(0, place) + markToken(shortLabel(label)) + text.slice(place), marked: true };
}

/**
 * The editor's Mark button: a mark at the cursor, named after the words selected (or, with none,
 * after the words after it), or the mark taken off if there is one. In a heading it marks the section.
 * The cursor and selection stay with the words they were on.
 */
export function markAtCursor(text: string, selection: Selection): Edit {
  const done = toggleMarkAt(text, selection.start, text.slice(selection.start, selection.end).trim());
  let first = 0;
  while (first < text.length && first < done.text.length && text[first] === done.text[first]) first++;
  const delta = done.text.length - text.length;
  const moved = (at: number) => (first <= at ? Math.max(0, at + delta) : at);
  return { text: done.text, selection: { start: moved(selection.start), end: moved(selection.end) } };
}

/** How a place is marked: 'add' leaves a mark that is already there; `heading` marks a section (only a heading's words count). */
export type MarkOptions = { mode?: 'toggle' | 'add'; heading?: boolean };

/** Whether the words at offset `at` of a part are a heading's (a Cornell cue is one). */
function inHeading(part: Part, at: number): boolean {
  if (typeof part.key === 'object') return true;
  const shown = part.text.slice(part.from);
  const line = lineAround(shown, at);
  return isHeadingLine(shown.slice(line.start, line.end));
}

/**
 * The note with the place picked in the reader marked (or its mark taken off): see toggleMarkAt.
 * The mark is named after the words picked. Null if they can't be found in the note.
 */
export function toggleMarkAtSelection(
  note: Note,
  selection: ReaderSelection,
  { mode = 'toggle', heading = false }: MarkOptions = {},
): { note: Note; marked: boolean } | null {
  const located = locateSelection(note, selection, heading ? (part, words) => inHeading(part, words[0].start) : undefined);
  if (!located) return null;
  const { part, words } = located;
  const shown = part.text.slice(part.from);
  const done = toggleMarkAt(shown, words[0].start, selection.text, typeof part.key === 'object', mode);
  // Already marked ('add'): the note as it was.
  const next = done.text === shown ? note : withShown(note, part, done.text);
  return next ? { note: next, marked: done.marked } : null;
}

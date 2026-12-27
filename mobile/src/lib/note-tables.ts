// The tables in a note's text: where each one is, which cell a place in the text is in, and putting
// a changed table back. The text box shows them as tables to work in (components/notes/table); a
// cell being typed in is a place in the note's text like any other, so commands ("Bold"), links,
// voice typing and undo work in it as in the rest of the note.

import { liveInline } from '@/lib/live-markdown';
import { planMarkdown } from '@/lib/markdown-plan';
import type { BoxKind, Edit, Selection } from '@/lib/rich-text';
import {
  alignCells,
  asLaterState,
  cellRanges,
  isInRange,
  isOneCell,
  readCell,
  readTable,
  rowLines,
  setCellText,
  textOffset,
  writeTable,
  writtenOffset,
  type CellAlign,
  type CellRange,
  type Table,
} from '@/lib/table';

export type NoteTable = {
  /** Where its lines start and end in the note's text. */
  start: number;
  end: number;
  /** The coloured box it is in, if any. */
  box?: BoxKind;
  table: Table;
};

/** Past this many characters a note is shown as written, its tables too (as the text boxes do). */
const MAX_TEXT = 60000;

/** The note's tables, in order. The ones in `before` (of the text as it was) keep their ids. */
export function noteTables(text: string, before: readonly NoteTable[] = []): NoteTable[] {
  if (text.length > MAX_TEXT || !/^[ \t]*\|/m.test(text)) return [];
  const found: NoteTable[] = [];
  let last = -1;
  let within = false;
  for (const line of planMarkdown(text)) {
    if (line.kind !== 'row' && line.kind !== 'divider') {
      within = false;
      continue;
    }
    // Two tables are never next to each other: a line of another kind is between them.
    if (!within) {
      found.push({ start: line.start, end: line.start, box: line.box, table: null as unknown as Table });
      last++;
      within = true;
    }
    found[last].end = line.start + line.length;
  }
  // The same table: at the same place in the list, or (one added or deleted) with the same words.
  const written = before.map((t) => writeTable(t.table));
  return found.map((t, k) => {
    const lines = text.slice(t.start, t.end).split('\n');
    const read = readTable(lines);
    const now = writeTable(read);
    const same = found.length === before.length ? k : written.indexOf(now);
    const old = before[same];
    return { ...t, table: old ? asLaterState(old.table, read) : read };
  });
}

/** The text with a table's new state in place of `at`. */
export const withTable = (text: string, at: NoteTable, table: Table): string => text.slice(0, at.start) + writeTable(table) + text.slice(at.end);

/** The text without a table, and one empty line where there would be two; the cursor goes there. */
export function withoutTable(text: string, at: NoteTable): Edit {
  let before = text.slice(0, at.start);
  let after = text.slice(at.end).replace(/^\n/, '');
  if (/(^|\n)\n$/.test(before) && after.startsWith('\n')) after = after.slice(1);
  if (after === '' && before.endsWith('\n\n')) before = before.slice(0, -1);
  return { text: before + after, selection: { start: before.length, end: before.length } };
}

/** A cell, by its table's number in the note, its row's and its column's. */
export type CellPlace = { table: number; row: number; column: number };

/** Where a cell is written in the text, from the text's start. */
function cellRange(text: string, tables: readonly NoteTable[], place: CellPlace): [number, number] | null {
  const at = tables[place.table];
  if (!at) return null;
  const lines = text.slice(at.start, at.end).split('\n');
  const k = rowLines(lines)[place.row];
  if (k === undefined) return null;
  const range = cellRanges(lines[k])[place.column];
  if (!range) return null;
  const lineStart = at.start + lines.slice(0, k).reduce((sum, line) => sum + line.length + 1, 0);
  return [lineStart + range[0], lineStart + range[1]];
}

/** A selection in a cell's words as one in the note's text; without one, all the cell's words. */
export function selectionInNote(text: string, tables: readonly NoteTable[], place: CellPlace, words?: Selection): Selection | null {
  const range = cellRange(text, tables, place);
  if (!range) return null;
  const written = text.slice(range[0], range[1]);
  const { start, end } = words ?? { start: 0, end: readCell(written).length };
  return { start: range[0] + writtenOffset(written, start), end: range[0] + writtenOffset(written, end) };
}

/** The cell a selection of the text is in, and where in the cell's words; null when it is in none, or in more than one. */
export function cellAt(text: string, tables: readonly NoteTable[], selection: Selection): { place: CellPlace; words: Selection } | null {
  const from = Math.min(selection.start, selection.end);
  const to = Math.max(selection.start, selection.end);
  const table = tables.findIndex((t) => from > t.start && to <= t.end);
  if (table < 0) return null;
  const at = tables[table];
  const lines = text.slice(at.start, at.end).split('\n');
  const ofRows = rowLines(lines);
  let lineStart = at.start;
  for (const [k, line] of lines.entries()) {
    const row = ofRows.indexOf(k);
    if (from >= lineStart && to <= lineStart + line.length) {
      if (row < 0) return null;
      const column = cellRanges(line).findIndex(([a, b]) => from >= lineStart + a && to <= lineStart + b);
      if (column < 0) return null;
      const [a, b] = cellRanges(line)[column];
      const written = line.slice(a, b);
      return {
        place: { table, row, column },
        words: { start: textOffset(written, from - lineStart - a), end: textOffset(written, to - lineStart - a) },
      };
    }
    lineStart += line.length + 1;
  }
  return null;
}

/** Several cells of a table of the note. */
export type CellsPlace = { table: number; range: CellRange };

/**
 * Selected cells as a selection of the note's text: from the first one's words to the end of the
 * last one's. So the note's cursor, its commands and undo know them, as they know a single cell.
 */
export function cellsInNote(text: string, tables: readonly NoteTable[], { table, range }: CellsPlace): Selection | null {
  const first = selectionInNote(text, tables, { table, row: range.top, column: range.left });
  const last = selectionInNote(text, tables, { table, row: range.bottom, column: range.right });
  return first && last && { start: first.start, end: last.end };
}

/** The cells a selection from one cell of a table to another stands for; null for any other selection. */
export function cellsAt(text: string, tables: readonly NoteTable[], selection: Selection): CellsPlace | null {
  const at = (offset: number) => cellAt(text, tables, { start: offset, end: offset })?.place;
  const first = at(Math.min(selection.start, selection.end));
  const last = at(Math.max(selection.start, selection.end));
  if (!first || !last || first.table !== last.table) return null;
  const range = { top: first.row, bottom: last.row, left: Math.min(first.column, last.column), right: Math.max(first.column, last.column) };
  return isOneCell(range) ? null : { table: first.table, range };
}

/** A line of a cell's words as they are seen: without the marks for their styles. */
export const wordsSeen = (line: string) =>
  liveInline(line)
    .map((piece) => (piece.syntax ? '' : piece.link ? piece.text.slice(piece.text.indexOf('|') + 1) : piece.text))
    .join('');

/** Cells as text to copy: a tab between columns and a line for each row, which spreadsheets take as cells. */
export function cellsToCopy(table: Table, range: CellRange): string {
  const seen = (text: string) => text.split('\n').map(wordsSeen).join('\n');
  if (isOneCell(range)) return seen(table.rows[range.top].cells[range.left].text);
  return table.rows
    .slice(range.top, range.bottom + 1)
    .map((row) =>
      row.cells
        .slice(range.left, range.right + 1)
        .map((cell) => seen(cell.text))
        // Several lines in a cell: in quotes, as spreadsheets write them.
        .map((text) => (/[\n\t]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text))
        .join('\t'),
    )
    .join('\n');
}

/** The text after typing `words` in a cell, and its tables. */
export function typedInCell(text: string, tables: readonly NoteTable[], place: CellPlace, words: string): { text: string; tables: NoteTable[] } {
  const at = tables[place.table];
  const next = withTable(text, at, setCellText(at.table, place.row, place.column, words));
  return { text: next, tables: noteTables(next, tables) };
}

/**
 * What a command does when the cursor is in a table's cell: 'style' styles the cell's words (bold),
 * or those of all the selected cells; 'words' puts something in them (a link); 'below' adds something
 * under the table (a box, another table); a side moves the words there. A command without one (a
 * heading, a list) can't be used in a table.
 */
export type InTable = 'style' | 'words' | 'below' | CellAlign;

type Change = (text: string, selection: Selection) => Edit;

const STYLE_MARKS = ['**', '__', '==', '~~', '*'];

/** How far in from both ends of a line its words are, when `mark` is round all of them ("==**Asha**==" with "**": 4); else 0. */
function insideMark(line: string, mark: string): number {
  let at = 0;
  for (;;) {
    const rest = line.slice(at, line.length - at);
    const round = STYLE_MARKS.find((m) => rest.length > m.length * 2 && rest.startsWith(m) && rest.endsWith(m) && !rest.slice(m.length, -m.length).includes(m));
    if (!round) return 0;
    at += round.length;
    if (round === mark) return at;
  }
}

/** A line with `mark` round all of it, and no more round parts of it. */
function styleLine(line: string, mark: string): string {
  const pair = mark === '*' ? null : new RegExp(`${mark.replace(/[*~]/g, '\\$&')}(.+?)${mark.replace(/[*~]/g, '\\$&')}`, 'g');
  // What is in `code` is as written.
  const plain = pair ? line.split(/(`[^`]+`)/).map((part, k) => (k % 2 === 1 ? part : part.replace(pair, '$1'))).join('') : line;
  return `${mark}${plain}${mark}`;
}

/** Styles the words of every cell of a range, or takes the style off when they all have it. */
function styleCells(table: Table, range: CellRange, mark: string): Table {
  const linesOf = (r: number, c: number) => (isInRange(range, r, c) ? table.rows[r].cells[c].text.split('\n') : []);
  const all = table.rows.every((row, r) => row.cells.every((_, c) => linesOf(r, c).every((line) => !line.trim() || insideMark(line, mark) > 0)));
  let next = table;
  table.rows.forEach((row, r) =>
    row.cells.forEach((cell, c) => {
      if (!isInRange(range, r, c)) return;
      const lines = linesOf(r, c).map((line) => {
        const inside = insideMark(line, mark);
        if (!line.trim() || (inside > 0) !== all) return line;
        if (!all) return styleLine(line, mark);
        const words = line.slice(inside, line.length - inside);
        return line.slice(0, inside - mark.length) + words + line.slice(line.length - inside + mark.length);
      });
      next = setCellText(next, r, c, lines.join('\n'));
    }),
  );
  return next;
}

/** Runs a command on several selected cells. */
function editCells(text: string, tables: NoteTable[], cells: CellsPlace, change: Change, inTable: InTable): Edit | null {
  const { table, range } = cells;
  if (inTable === 'words' || inTable === 'below') {
    // It goes in one place: after the first cell's words, or under the table.
    const words = selectionInNote(text, tables, { table, row: range.top, column: range.left });
    return words && editNote(text, { start: words.end, end: words.end }, change, inTable);
  }
  const at = tables[table];
  // The mark a style's command puts round words.
  const mark = inTable === 'style' ? change('x', { start: 0, end: 1 }).text.split('x')[0] : '';
  const next = withTable(text, at, inTable === 'style' ? styleCells(at.table, range, mark) : alignCells(at.table, range, inTable));
  const selection = cellsInNote(next, noteTables(next), cells);
  return selection && { text: next, selection };
}

/** Runs a command where the cursor is, in a table too (see InTable); null when it can't be used there. */
export function editNote(text: string, selection: Selection, change: Change, inTable?: InTable): Edit | null {
  const tables = noteTables(text);
  const cell = tables.length > 0 ? cellAt(text, tables, selection) : null;
  const cells = cell || tables.length === 0 ? null : cellsAt(text, tables, selection);
  if (cells) return inTable ? editCells(text, tables, cells, change, inTable) : null;
  if (!cell) return change(text, selection);
  if (!inTable) return null;
  const { place } = cell;
  const at = tables[place.table];
  if (inTable === 'below') {
    // On a line of its own under the table, which stays apart from what is added.
    const next = text.slice(at.end);
    const blank = next.startsWith('\n\n') || next === '\n' ? '' : '\n';
    const cursor = at.end + 1;
    return change(`${text.slice(0, at.end)}${blank}${next}`, { start: cursor, end: cursor });
  }
  const was = at.table.rows[place.row].cells[place.column].text;
  let words = cell.words;
  let changed = at.table;
  if (inTable === 'style' || inTable === 'words') {
    const mark = inTable === 'style' ? change('x', { start: 0, end: 1 }).text.split('x')[0] : null;
    // Each line of the words on its own: marks ("**") only work within a line.
    const from = Math.min(words.start, words.end);
    const to = Math.max(words.start, words.end);
    const parts: Selection[] = [];
    let lineStart = 0;
    for (const line of was.split('\n')) {
      const part = { start: Math.max(from, lineStart), end: Math.min(to, lineStart + line.length) };
      // A whole line that has the style already: its words without the marks, which takes it off.
      const inside = mark && part.start === lineStart && part.end === lineStart + line.length ? insideMark(line, mark) : 0;
      if (part.start < part.end) parts.push({ start: part.start + inside, end: part.end - inside });
      lineStart += line.length + 1;
    }
    let cellText = was;
    // Last line first, so the places of the earlier ones don't move.
    for (const [k, part] of (parts.length > 0 ? parts : [{ start: from, end: from }]).reverse().entries()) {
      const edit = change(cellText, part);
      words = { start: edit.selection.start, end: k === 0 ? edit.selection.end : words.end + edit.text.length - cellText.length };
      cellText = edit.text;
    }
    changed = setCellText(changed, place.row, place.column, cellText);
  } else {
    changed = alignCells(changed, { top: place.row, bottom: place.row, left: place.column, right: place.column }, inTable);
  }
  const next = withTable(text, at, changed);
  return { text: next, selection: selectionInNote(next, noteTables(next), place, words) ?? selection };
}

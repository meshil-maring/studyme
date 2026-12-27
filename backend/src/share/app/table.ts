// Copied from mobile/src/lib/table.ts by scripts/copy-app-files.ts. Don't change it here: change
// the app's file, then run npm run share:copy.
// A table of a note, apart from how it is shown: its rows, columns and cells, reading it from the
// note's text and writing it back, and every change the table editor makes to it. Changes return a
// new table; rows and cells that didn't change stay the same objects, so only what did is drawn again.
//
// A table is saved as Markdown, so notes sync, are shared and are read by AI apps as before:
//
//   | Name | Marks |        the first row; the line under it makes it the header
//   |:---|--:|              …and says where each column's words are: ":--" left, ":-:" center,
//   | Asha | 91 |           "--:" right, "---" no place of its own (left)
//
// What else the editor can set goes in lines of the same kind, which every version of the app
// already reads as "not a row", so a note opens in an older one too:
//
//   |-------------------- |---|   a column 20 characters wide: as many dashes as its width, then one
//                                 space (which no AI app or Markdown tool writes that way)
//   | Asha | 91 |
//   |------ |:-:|                 under a row, the row's own: its second cell in the center, and the
//                                 row at least 6 characters tall
//
// Widths and heights are in characters (half the text's size), so a table keeps its shape at every
// text size. A table without a header starts with its |---| line. In a cell, "<br>" is a new line,
// "\|" a "|", and "\-" a dash that would otherwise make its row a |---| line.

import { nextInlineMath } from './math-text.ts';

export type CellAlign = 'left' | 'center' | 'right';

export type TableCell = {
  id: string;
  /** What is written in it (Markdown: **bold**, [[links]]…); "\n" is a new line. */
  text: string;
  /** Where its words are; null: where its column's are. */
  align: CellAlign | null;
};

export type TableColumn = {
  id: string;
  align: CellAlign | null;
  /** In characters; null: as wide as its words. */
  width: number | null;
};

export type TableRow = {
  id: string;
  /** One for each column. */
  cells: TableCell[];
  /** At least this tall, in characters; null: as tall as its words. */
  height: number | null;
};

export type Table = {
  id: string;
  /** Whether the first row is a header. */
  header: boolean;
  columns: TableColumn[];
  rows: TableRow[];
};

/** The narrowest and widest a column can be made, and the tallest a row (characters). */
export const WIDTH_MIN = 5;
export const WIDTH_MAX = 120;
export const HEIGHT_MIN = 4;
export const HEIGHT_MAX = 80;

let lastId = 0;
/** Ids tell rows, columns and cells apart while a note is open; they aren't saved. */
const newId = (kind: 't' | 'r' | 'c' | 'x') => `${kind}${++lastId}`;

// --- The lines of a table -----------------------------------------------------------------------

export const isTableLine = (line: string) => line.trimStart().startsWith('|');

/** A |---|:---:| line: under the header, or a row's own settings. */
export function isTableDivider(line: string): boolean {
  return line.includes('|') && line.includes('-') && /^[|:\-\s]+$/.test(line);
}

const NOTE_LINK = /\[\[[^[\]\n]{1,300}\]\]/g;

/** Formulas and links to notes: a "|" inside one ("$|x|$", "[[Title|words]]") is part of it. */
function wholePieces(text: string): [number, number][] {
  const found: [number, number][] = [];
  if (text.includes('$') || text.includes('\\(')) {
    for (let m = nextInlineMath(text, 0); m; m = nextInlineMath(text, m.end)) found.push([m.start, m.end]);
  }
  if (text.includes('[[')) {
    for (const link of text.matchAll(NOTE_LINK)) {
      const from = link.index;
      const to = from + link[0].length;
      if (!found.some(([a, b]) => from < b && to > a)) found.push([from, to]);
    }
  }
  return found.sort((a, b) => a[0] - b[0]);
}

/** Where the cells of a row are written, from the line's start, between its "|"s. */
export function cellRanges(line: string): [number, number][] {
  const lead = line.length - line.trimStart().length;
  const start = line[lead] === '|' ? lead + 1 : lead;
  const end = line.trimEnd().length;
  const whole = wholePieces(line);
  const ranges: [number, number][] = [];
  let from = start;
  let k = start;
  while (k < end) {
    const piece = whole.find(([a, b]) => k >= a && k < b);
    if (piece) k = piece[1];
    else if (line[k] === '\\' && line[k + 1] === '|') k += 2;
    else {
      if (line[k] === '|') {
        ranges.push([from, k]);
        from = k + 1;
      }
      k++;
    }
  }
  if (from < end || ranges.length === 0) ranges.push([from, Math.max(from, end)]);
  return ranges;
}

/** What is written in a cell, piece by piece: the characters shown, and how they are written. */
function cellPieces(written: string): { lead: number; pieces: { text: string; written: string }[] } {
  const lead = written.length - written.trimStart().length;
  const words = written.trim();
  const pieces: { text: string; written: string }[] = [];
  let rest = words;
  if (/^\\[:-][:\-\s]*$/.test(words)) {
    pieces.push({ text: '', written: '\\' });
    rest = words.slice(1);
  }
  for (const [n, line] of rest.split(/(<br\s*\/?>)/i).entries()) {
    if (n % 2 === 1) {
      pieces.push({ text: '\n', written: line });
      continue;
    }
    const whole = wholePieces(line);
    for (let k = 0; k < line.length; ) {
      const piece = whole.find(([a]) => a === k);
      if (piece) {
        for (const c of line.slice(piece[0], piece[1])) pieces.push({ text: c, written: c });
        k = piece[1];
      } else if (line[k] === '\\' && line[k + 1] === '|') {
        pieces.push({ text: '|', written: '\\|' });
        k += 2;
      } else {
        pieces.push({ text: line[k], written: line[k] });
        k++;
      }
    }
  }
  return { lead, pieces };
}

/** The words of a cell, from how it is written in its row. */
export function readCell(written: string): string {
  const { pieces } = cellPieces(written);
  return pieces.map((p) => p.text).join('');
}

/** How a cell's words are written in its row. */
export function writeCell(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const whole = wholePieces(line);
      return line.replace(/\|/g, (pipe, at: number) => (whole.some(([a, b]) => at >= a && at < b) ? pipe : '\\|'));
    })
    .join('<br>')
    .trim();
}

/** A place in a cell's words as a place in how the cell is written, and back. */
export function writtenOffset(written: string, offset: number): number {
  const { lead, pieces } = cellPieces(written);
  let at = lead;
  let seen = 0;
  for (const piece of pieces) {
    if (seen >= offset && piece.text !== '') break;
    at += piece.written.length;
    seen += piece.text.length;
  }
  // An empty cell ("| |"): after the space that holds it open.
  return Math.min(at, written.length);
}

export function textOffset(written: string, offset: number): number {
  const { lead, pieces } = cellPieces(written);
  let at = lead;
  let seen = 0;
  for (const piece of pieces) {
    if (at + piece.written.length > offset) break;
    at += piece.written.length;
    seen += piece.text.length;
  }
  return seen;
}

/** One cell of a |---| line: a side, and a width or height ("---------- ") if it has one. */
function readSetting(written: string): { align: CellAlign | null; size: number | null } {
  const m = /^\s*(:?)(-+)(:?)\s*$/.exec(written);
  if (!m) return { align: null, size: null };
  const align = m[1] && m[3] ? 'center' : m[3] ? 'right' : m[1] ? 'left' : null;
  return { align, size: /^:?-+:? $/.test(written) ? written.length - 1 : null };
}

function writeSetting(align: CellAlign | null, size: number | null): string {
  const left = align === 'left' || align === 'center' ? ':' : '';
  const right = align === 'right' || align === 'center' ? ':' : '';
  const dashes = Math.max(1, (size ?? 3) - left.length - right.length);
  return `${left}${'-'.repeat(dashes)}${right}${size === null ? '' : ' '}`;
}

const settings = (line: string) => cellRanges(line).map(([from, to]) => readSetting(line.slice(from, to)));

// --- Reading and writing ------------------------------------------------------------------------

/** What each line of a table is: a row (its number), the columns' settings, or a row's own. */
function lineRoles(lines: readonly string[]): { header: boolean; columnsAt: number; rowOf: number[] } {
  const startsWithDivider = isTableDivider(lines[0] ?? '');
  const header = !startsWithDivider && lines.length > 1 && isTableDivider(lines[1]);
  const columnsAt = startsWithDivider ? 0 : header ? 1 : -1;
  let row = -1;
  const rowOf = lines.map((line) => (isTableDivider(line) ? -1 : ++row));
  return { header, columnsAt, rowOf };
}

/** Which of a table's lines each of its rows is on. */
export function rowLines(lines: readonly string[]): number[] {
  const { rowOf } = lineRoles(lines);
  return rowOf.flatMap((row, k) => (row >= 0 ? [k] : []));
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));

/** Reads a table from its lines (all of them "|" lines). */
export function readTable(lines: readonly string[]): Table {
  const { header, columnsAt, rowOf } = lineRoles(lines);
  const written = lines.map((line, k) => (rowOf[k] >= 0 ? cellRanges(line).map(([from, to]) => readCell(line.slice(from, to))) : null));
  const count = Math.max(1, ...written.map((cells) => cells?.length ?? 0));
  const ofColumns = columnsAt >= 0 ? settings(lines[columnsAt]) : [];
  const columns = Array.from({ length: count }, (_, c): TableColumn => {
    const set = ofColumns[c];
    return { id: newId('c'), align: set?.align ?? null, width: set?.size ? clamp(set.size, WIDTH_MIN, WIDTH_MAX) : null };
  });
  const rows: TableRow[] = [];
  lines.forEach((line, k) => {
    const cells = written[k];
    if (cells) {
      rows.push({
        id: newId('r'),
        height: null,
        cells: columns.map((_, c): TableCell => ({ id: newId('x'), text: cells[c] ?? '', align: null })),
      });
      return;
    }
    // A |---| line further down: the settings of the row above it.
    const row = rows.at(-1);
    if (k === columnsAt || !row) return;
    const own = settings(line);
    if (own[0]?.size) row.height = clamp(own[0].size, HEIGHT_MIN, HEIGHT_MAX);
    row.cells.forEach((cell, c) => (cell.align = own[c]?.align ?? null));
  });
  return { id: newId('t'), header, columns, rows };
}

const joined = (cells: readonly string[]) => `|${cells.map((cell) => (cell ? ` ${cell} ` : ' ')).join('|')}|`;

/** Whether a row's line reads back as these cells. */
const readsBack = (line: string, cells: readonly string[]) => cellRanges(line).length === cells.length && !isTableDivider(line);

function writeRow(row: TableRow): string {
  let cells = row.cells.map((cell) => writeCell(cell.text));
  let line = joined(cells);
  if (readsBack(line, cells)) return line;
  // Only dashes and colons: it would read as a |---| line.
  if (isTableDivider(line)) {
    const first = cells.findIndex((cell) => cell !== '');
    cells = cells.map((cell, c) => (c === first ? `\\${cell}` : cell));
    return joined(cells);
  }
  // A "$" (or "[[") in one cell and its other half in the next would make one formula of both.
  cells = cells.map((cell) => {
    const whole = wholePieces(cell);
    const loose = (at: number) => !whole.some(([a, b]) => at >= a && at < b);
    return cell
      .replace(/\$/g, (sign, at: number) => (loose(at) && cell[at - 1] !== '\\' ? '\\$' : sign))
      .replace(/\\\((?!.*\\\))/g, '(')
      .replace(/\[\[(?!.*\]\])/g, '[');
  });
  line = joined(cells);
  return line;
}

/** Writes a table as the lines of a note. */
export function writeTable(table: Table): string {
  const lines: string[] = [];
  const divider = `|${table.columns.map((column) => writeSetting(column.align, column.width)).join('|')}|`;
  const isSet = table.columns.some((column) => column.align !== null || column.width !== null);
  // Without a header, the line goes first (and is needed only for what it says, or to make a table of one row).
  if (!table.header && (isSet || table.rows.length < 2)) lines.push(divider);
  table.rows.forEach((row, r) => {
    lines.push(writeRow(row));
    if (r === 0 && table.header) lines.push(divider);
    if (row.height === null && row.cells.every((cell) => cell.align === null)) return;
    // Without a header or a line of its own on top, a |---| line under the first row would make it one.
    if (r === 0 && lines.length === 1) lines.unshift(divider);
    lines.push(`|${row.cells.map((cell, c) => writeSetting(cell.align, c === 0 ? row.height : null)).join('|')}|`);
  });
  return lines.join('\n');
}

// --- The same table, read again -----------------------------------------------------------------

/** How many items the two lists start with, and end with, that are the same. */
function sameEnds<T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean): { head: number; tail: number } {
  const most = Math.min(a.length, b.length);
  let head = 0;
  while (head < most && same(a[head], b[head])) head++;
  let tail = 0;
  while (tail < most - head && same(a[a.length - 1 - tail], b[b.length - 1 - tail])) tail++;
  return { head, tail };
}

/**
 * `next`, just read from the text, as a later state of `before`: its rows, columns and cells keep
 * their ids (after an undo, or a change made in the text), and what didn't change is the same object.
 */
export function asLaterState(before: Table, next: Table): Table {
  const wasAt = (k: number, length: number, oldLength: number, ends: { head: number; tail: number }) => {
    if (length === oldLength) return k;
    if (k < ends.head) return k;
    return k >= length - ends.tail ? k - length + oldLength : -1;
  };
  const words = (row: TableRow) => row.cells.map((cell) => cell.text).join('\u0001');
  const columnWords = (table: Table, c: number) => table.rows.map((row) => row.cells[c].text).join('\u0001');
  const numbers = (n: number) => Array.from({ length: n }, (_, k) => k);

  const columnEnds = sameEnds(numbers(before.columns.length), numbers(next.columns.length), (a, b) => columnWords(before, a) === columnWords(next, b));
  const oldColumn = next.columns.map((_, c) => wasAt(c, next.columns.length, before.columns.length, columnEnds));
  const rowEnds = sameEnds(before.rows, next.rows, (a, b) => words(a) === words(b));

  const columns = next.columns.map((column, c) => {
    const old = before.columns[oldColumn[c]];
    if (!old) return column;
    return old.align === column.align && old.width === column.width ? old : { ...column, id: old.id };
  });
  const rows = next.rows.map((row, r) => {
    const old = before.rows[wasAt(r, next.rows.length, before.rows.length, rowEnds)];
    if (!old) return row;
    const cells = row.cells.map((cell, c) => {
      const was = old.cells[oldColumn[c]];
      if (!was) return cell;
      return was.text === cell.text && was.align === cell.align ? was : { ...cell, id: was.id };
    });
    const same = old.height === row.height && old.cells.length === cells.length && cells.every((cell, c) => cell === old.cells[c]);
    return same ? old : { id: old.id, height: row.height, cells };
  });
  const sameList = <T,>(was: T[], now: T[]) => (was.length === now.length && now.every((item, k) => item === was[k]) ? was : now);
  const later = { id: before.id, header: next.header, columns: sameList(before.columns, columns), rows: sameList(before.rows, rows) };
  return before.header === later.header && before.columns === later.columns && before.rows === later.rows ? before : later;
}

// --- Changes ------------------------------------------------------------------------------------

const put = <T,>(list: readonly T[], at: number, item: T): T[] => [...list.slice(0, at), item, ...list.slice(at)];
const without = <T,>(list: readonly T[], at: number, last: number): T[] => list.filter((_, k) => k < at || k > last);
const swap = <T,>(list: readonly T[], at: number, change: (item: T) => T): T[] => list.map((item, k) => (k === at ? change(item) : item));

const emptyCell = (): TableCell => ({ id: newId('x'), text: '', align: null });

/** An empty row in front of row `at` (at the end: after the last one). In front of a header, it is the new header. */
export function insertRow(table: Table, at: number): Table {
  return { ...table, rows: put(table.rows, at, { id: newId('r'), height: null, cells: table.columns.map(emptyCell) }) };
}

/** An empty column in front of column `at` (at the end: after the last one). */
export function insertColumn(table: Table, at: number): Table {
  return {
    ...table,
    columns: put(table.columns, at, { id: newId('c'), align: null, width: null }),
    rows: table.rows.map((row) => ({ ...row, cells: put(row.cells, at, emptyCell()) })),
  };
}

/** Without row `at`, or the rows from it to `last` (the row after a header takes its place); null when no row is left. */
export function deleteRow(table: Table, at: number, last = at): Table | null {
  const rows = without(table.rows, at, last);
  return rows.length === 0 ? null : { ...table, rows };
}

/** Without column `at`, or the columns from it to `last`; null when no column is left. */
export function deleteColumn(table: Table, at: number, last = at): Table | null {
  const columns = without(table.columns, at, last);
  return columns.length === 0 ? null : { ...table, columns, rows: table.rows.map((row) => ({ ...row, cells: without(row.cells, at, last) })) };
}

export function setCellText(table: Table, row: number, column: number, text: string): Table {
  if (table.rows[row]?.cells[column]?.text === text) return table;
  return { ...table, rows: swap(table.rows, row, (r) => ({ ...r, cells: swap(r.cells, column, (cell) => ({ ...cell, text })) })) };
}

/** Where a cell's words are, its own setting or its column's. */
export const alignOf = (table: Table, row: number, column: number): CellAlign =>
  table.rows[row]?.cells[column]?.align ?? table.columns[column]?.align ?? 'left';

/** Puts a cell's words at a side. In the header, the whole column's, whatever its cells had. */
export function alignCell(table: Table, row: number, column: number, align: CellAlign): Table {
  if (table.header && row === 0) {
    return {
      ...table,
      columns: swap(table.columns, column, (c) => ({ ...c, align: align === 'left' ? null : align })),
      rows: table.rows.map((r) => (r.cells[column].align === null ? r : { ...r, cells: swap(r.cells, column, (cell) => ({ ...cell, align: null })) })),
    };
  }
  const own = align === (table.columns[column].align ?? 'left') ? null : align;
  return { ...table, rows: swap(table.rows, row, (r) => ({ ...r, cells: swap(r.cells, column, (cell) => ({ ...cell, align: own })) })) };
}

/** Cells next to each other, by the first and last of their rows and columns. */
export type CellRange = { top: number; left: number; bottom: number; right: number };

export const isOneCell = (range: CellRange) => range.top === range.bottom && range.left === range.right;
export const isInRange = (range: CellRange, row: number, column: number) =>
  row >= range.top && row <= range.bottom && column >= range.left && column <= range.right;

/** The table with each cell of the range changed. */
const changeCells = (table: Table, range: CellRange, change: (cell: TableCell) => TableCell): Table => ({
  ...table,
  rows: table.rows.map((row, r) =>
    r < range.top || r > range.bottom ? row : { ...row, cells: row.cells.map((cell, c) => (isInRange(range, r, c) ? change(cell) : cell)) },
  ),
});

/** The range's cells without their words. */
export const clearCells = (table: Table, range: CellRange): Table => changeCells(table, range, (cell) => (cell.text ? { ...cell, text: '' } : cell));

/** Which side the words of all the range's cells are at; null when they aren't all at the same one. */
export function sideOf(table: Table, range: CellRange): CellAlign | null {
  const side = alignOf(table, range.top, range.left);
  const same = table.rows.every((_, r) => table.columns.every((_, c) => !isInRange(range, r, c) || alignOf(table, r, c) === side));
  return same ? side : null;
}

/**
 * Puts the words of the range's cells at a side, and no others. Only a heading by itself takes its
 * whole column with it (alignCell).
 */
export function alignCells(table: Table, range: CellRange, align: CellAlign): Table {
  if (isOneCell(range)) return alignCell(table, range.top, range.left, align);
  // A heading has no side of its own but its column's: the column gets the new one, and its cells
  // outside the range keep the one they had as their own.
  const heading = table.header && range.top === 0;
  const columns = table.columns.map((column, c) => (heading && c >= range.left && c <= range.right ? { ...column, align: align === 'left' ? null : align } : column));
  return {
    ...table,
    columns,
    rows: table.rows.map((row, r) => {
      const cells = row.cells.map((cell, c) => {
        const side = isInRange(range, r, c) ? align : alignOf(table, r, c);
        const own = side === (columns[c].align ?? 'left') ? null : side;
        return own === cell.align || (table.header && r === 0) ? cell : { ...cell, align: own };
      });
      return cells.every((cell, c) => cell === row.cells[c]) ? row : { ...row, cells };
    }),
  };
}

/** Sets the widths of some columns (characters), by their number. */
export function setColumnWidths(table: Table, widths: ReadonlyMap<number, number>): Table {
  return {
    ...table,
    columns: table.columns.map((column, c) => {
      const width = widths.get(c);
      return width === undefined ? column : { ...column, width: clamp(width, WIDTH_MIN, WIDTH_MAX) };
    }),
  };
}

/** Sets how tall some rows are at least (characters), by their number. */
export function setRowHeights(table: Table, heights: ReadonlyMap<number, number>): Table {
  return {
    ...table,
    rows: table.rows.map((row, r) => {
      const height = heights.get(r);
      return height === undefined ? row : { ...row, height: clamp(height, HEIGHT_MIN, HEIGHT_MAX) };
    }),
  };
}

// --- Sizes --------------------------------------------------------------------------------------

/** One character of a width or height, for text of this size. */
export const unitOf = (fontSize: number) => fontSize / 2;

/** Formatting marks aren't shown, so they take no room. */
const shown = (text: string) =>
  text
    .replace(/\[\[(?:[^[\]\n|]*\|)?([^[\]\n]*)\]\]/g, '$1')
    .replace(/\*\*|__|==|~~|`/g, '')
    .replace(/\{#[^{}|\n]*\}/g, '  ');

/** Roughly how wide words are, as a part of the text's size: a column is made for them before they are drawn. */
export function wordsWidth(text: string): number {
  let width = 0;
  for (const c of text) {
    if (/[\u1100-\u11ff\u2e80-\ud7af\uf900-\ufaff\uff00-\uff60]/.test(c) || c.length > 1) width += 1.05;
    else if (/[\sfijlrtI.,:;'!|()[\]-]/.test(c)) width += 0.36;
    else if (/[MWm@%—]/.test(c)) width += 0.95;
    else if (/[A-Zw&]/.test(c)) width += 0.78;
    else width += 0.58;
  }
  return width;
}

/** A cell's room at each side of its words, and above and below them, as parts of the text's size. */
export const CELL_PAD_X = 0.75;
export const CELL_PAD_Y = 0.45;
const NARROWEST = 4;
/** A column as wide as its words is no wider than this: longer words go on on the next line. */
const WIDEST = 15;

/**
 * How wide each column is drawn (px) for text of `fontSize`. One without a width of its own is as
 * wide as its words. When the table is wider than the page (`available`), those columns get
 * narrower, down to their longest word; past that the table scrolls sideways.
 */
export function columnWidths(table: Table, fontSize: number, available: number): number[] {
  const pad = CELL_PAD_X * 2 + 0.15;
  const sizes = table.columns.map((column, c) => {
    if (column.width !== null) return { width: column.width * unitOf(fontSize), least: column.width * unitOf(fontSize) };
    let line = 0;
    let word = 0;
    table.rows.forEach((row, r) => {
      const { text: words } = row.cells[c];
      // Bold words are wider.
      const heavier = (table.header && r === 0) || words.includes('**') ? 1.1 : 1;
      for (const text of shown(words).split('\n')) {
        line = Math.max(line, wordsWidth(text) * heavier);
        for (const w of text.split(/\s+/)) word = Math.max(word, wordsWidth(w) * heavier);
      }
    });
    const fit = (em: number) => Math.ceil(Math.min(WIDEST, Math.max(NARROWEST, em + pad)) * fontSize);
    return { width: fit(line), least: fit(word) };
  });
  const over = sizes.reduce((sum, s) => sum + s.width, 0) - available;
  const give = sizes.reduce((sum, s) => sum + s.width - s.least, 0);
  if (available <= 0 || over <= 0 || give <= 0) return sizes.map((s) => s.width);
  const part = Math.min(1, over / give);
  return sizes.map((s) => Math.floor(s.width - (s.width - s.least) * part));
}

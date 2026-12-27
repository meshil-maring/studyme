import { parseRichText, toPlainText } from '@/lib/rich-text';
import {
  alignCell,
  alignOf,
  asLaterState,
  cellRanges,
  columnWidths,
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  readCell,
  readTable,
  setCellText,
  setColumnWidths,
  setRowHeights,
  textOffset,
  writeCell,
  writeTable,
  writtenOffset,
  type Table,
  alignCells,
  clearCells,
  sideOf,
} from '@/lib/table';

const NOTE = '| Column 1 | Column 2 |\n|---|---|\n| sadf | asf |\n| dfsaf | fa |';
const read = (text: string) => readTable(text.split('\n'));
const words = (table: Table) => table.rows.map((row) => row.cells.map((cell) => cell.text));
/** What a table holds, without its ids. */
const bare = (table: Table) => ({
  header: table.header,
  columns: table.columns.map(({ align, width }) => ({ align, width })),
  rows: table.rows.map(({ height, cells }) => ({ height, cells: cells.map(({ text, align }) => ({ text, align })) })),
});
const again = (table: Table) => read(writeTable(table));

describe('reading and writing a table', () => {
  it('reads rows, columns and the header, and writes the same lines back', () => {
    const table = read(NOTE);
    expect(table.header).toBe(true);
    expect(words(table)).toEqual([['Column 1', 'Column 2'], ['sadf', 'asf'], ['dfsaf', 'fa']]);
    expect(writeTable(table)).toBe(NOTE);
  });

  it('gives every row, column and cell an id of its own', () => {
    const table = read(NOTE);
    const ids = [table.id, ...table.columns.map((c) => c.id), ...table.rows.flatMap((r) => [r.id, ...r.cells.map((c) => c.id)])];
    expect(new Set(ids).size).toBe(1 + 2 + 3 + 6);
  });

  it('fills short rows, and reads a table an AI app lined up with spaces and dashes', () => {
    const table = read('| Name     | Marks |\n|----------|------:|\n| Asha |');
    expect(words(table)).toEqual([['Name', 'Marks'], ['Asha', '']]);
    // Its long dashes only line it up: they aren't a width.
    expect(table.columns.map(({ align, width }) => [align, width])).toEqual([[null, null], ['right', null]]);
  });

  it.each([
    ['a | b'],
    ['two\nlines'],
    ['ends with a line\n'],
    ['$|x|$ and |y|'],
    ['[[Title|words]] | more'],
    ['back\\slash\\'],
    ['**bold** `a|b`'],
    ['-'],
    [':-:'],
    [''],
    ['$5'],
  ])('keeps a cell’s words: %j', (text) => {
    const table = setCellText(read('| a | b |\n|---|---|\n| | |'), 1, 0, text);
    expect(words(again(table))[1]).toEqual([text, '']);
    expect(again(table).rows).toHaveLength(2);
  });

  it('never makes one formula, or one link, of two cells', () => {
    for (const [a, b] of [['costs $5', '5$ more'], ['[[one', 'two]]'], ['\\(x', 'y\\)']]) {
      const table = setCellText(setCellText(read(NOTE), 1, 0, a), 1, 1, b);
      expect(again(table).rows[1].cells).toHaveLength(2);
      expect(again(table).columns).toHaveLength(2);
    }
  });

  it('saves widths, heights and sides in |---| lines, which older versions read as no row', () => {
    let table = setColumnWidths(read(NOTE), new Map([[0, 20]]));
    table = setRowHeights(alignCell(alignCell(table, 0, 1, 'right'), 1, 1, 'center'), new Map([[1, 8]]));
    expect(writeTable(table)).toBe('| Column 1 | Column 2 |\n|-------------------- |--:|\n| sadf | asf |\n|-------- |:-:|\n| dfsaf | fa |');
    expect(bare(again(table))).toEqual(bare(table));
    for (const line of writeTable(table).split('\n').filter((l) => !/[a-z]/.test(l))) expect(line).toMatch(/^[\s|:-]+$/);
  });

  it('keeps a table without a header without one, whatever is set', () => {
    const plain = read('| a | b |\n| c | d |');
    expect(plain.header).toBe(false);
    expect(writeTable(plain)).toBe('| a | b |\n| c | d |');
    for (const table of [
      setColumnWidths(plain, new Map([[1, 12]])),
      setRowHeights(plain, new Map([[0, 10]])),
      alignCell(plain, 0, 0, 'right'),
      deleteRow(plain, 0)!,
    ]) {
      expect(bare(again(table))).toEqual(bare(table));
    }
  });
});

describe('a place in a cell', () => {
  it('is found in how the cell is written, and back', () => {
    const written = ' a\\|b<br>c ';
    const text = readCell(written);
    expect(text).toBe('a|b\nc');
    for (let k = 0; k <= text.length; k++) expect(textOffset(written, writtenOffset(written, k))).toBe(k);
    expect(writtenOffset(written, 1)).toBe(2);
    expect(writtenOffset(written, 5)).toBe(10);
    expect(writtenOffset(' ', 0)).toBe(1);
  });

  it('is between the "|"s, never at one inside a formula, a link or "\\|"', () => {
    const line = '| $|x|$ | [[A|b]] | a\\|b |';
    expect(cellRanges(line).map(([from, to]) => line.slice(from, to).trim())).toEqual(['$|x|$', '[[A|b]]', 'a\\|b']);
    expect(writeCell(' a ')).toBe('a');
  });
});

describe('changing a table', () => {
  it('adds rows and columns where asked', () => {
    const table = read(NOTE);
    expect(words(insertRow(table, 3))[3]).toEqual(['', '']);
    expect(words(insertRow(table, 1))[1]).toEqual(['', '']);
    expect(words(insertColumn(table, 2))[0]).toEqual(['Column 1', 'Column 2', '']);
    expect(words(insertColumn(table, 0))[1]).toEqual(['', 'sadf', 'asf']);
    // Above the header: the new row is the header.
    expect(writeTable(insertRow(table, 0)).split('\n').slice(0, 3)).toEqual(['| | |', '|---|---|', '| Column 1 | Column 2 |']);
  });

  it('deletes rows and columns, but not the last one', () => {
    const table = read(NOTE);
    expect(words(deleteRow(table, 0)!)).toEqual([['sadf', 'asf'], ['dfsaf', 'fa']]);
    expect(words(deleteColumn(table, 0)!)).toEqual([['Column 2'], ['asf'], ['fa']]);
    expect(deleteColumn(deleteColumn(table, 0)!, 0)).toBeNull();
    expect(deleteRow(read('|---|\n| a |'), 0)).toBeNull();
  });

  it('puts one cell’s words at a side, or in the header the whole column’s', () => {
    const one = alignCell(read(NOTE), 1, 0, 'center');
    expect([0, 1, 2].map((r) => alignOf(one, r, 0))).toEqual(['left', 'center', 'left']);
    const column = alignCell(one, 0, 0, 'right');
    expect([0, 1, 2].map((r) => alignOf(column, r, 0))).toEqual(['right', 'right', 'right']);
    // Back at the left in a column at the right.
    expect(alignOf(again(alignCell(column, 2, 0, 'left')), 2, 0)).toBe('left');
  });

  it('leaves the rows and cells that didn’t change the same objects', () => {
    const table = read(NOTE);
    const next = setCellText(table, 1, 0, 'new');
    expect(next.rows[0]).toBe(table.rows[0]);
    expect(next.rows[2]).toBe(table.rows[2]);
    expect(next.rows[1].cells[1]).toBe(table.rows[1].cells[1]);
    expect(next.rows[1].cells[0].id).toBe(table.rows[1].cells[0].id);
    expect(setCellText(table, 1, 0, 'sadf')).toBe(table);
  });

  it('knows its rows and columns again when it is read again', () => {
    const table = read(NOTE);
    expect(asLaterState(table, read(NOTE))).toBe(table);
    const typed = asLaterState(table, read(NOTE.replace('sadf', 'sad')));
    expect(typed.rows.map((r) => r.id)).toEqual(table.rows.map((r) => r.id));
    expect(typed.rows[2]).toBe(table.rows[2]);
    const row = asLaterState(table, again(insertRow(table, 1)));
    expect([row.rows[0], row.rows[2], row.rows[3]].map((r) => r.id)).toEqual(table.rows.map((r) => r.id));
    const column = asLaterState(table, again(insertColumn(table, 1)));
    expect([column.columns[0].id, column.columns[2].id]).toEqual(table.columns.map((c) => c.id));
  });
});

describe('several cells', () => {
  const range = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });
  const sides = (table: Table) => table.rows.map((_, r) => table.columns.map((__, c) => alignOf(table, r, c)[0]).join('')).join(' ');

  it('are put at a side together, and no others', () => {
    const table = read(NOTE);
    expect(sides(alignCells(table, range(1, 0, 1, 1), 'center'))).toBe('ll cc ll');
    expect(sides(alignCells(table, range(1, 1, 2, 1), 'right'))).toBe('ll lr lr');
    // The heading with one of its cells: the rest of the column stays where it was.
    const top = alignCells(table, range(0, 0, 1, 1), 'center');
    expect(sides(top)).toBe('cc cc ll');
    expect(sides(again(top))).toBe('cc cc ll');
    // And back.
    expect(sides(alignCells(top, range(0, 0, 2, 1), 'left'))).toBe('ll ll ll');
    expect(writeTable(alignCells(top, range(0, 0, 2, 1), 'left'))).toBe(writeTable(table));
  });

  it('are all of the table’s, or whole columns, without a line for each row', () => {
    const table = read(NOTE);
    expect(writeTable(alignCells(table, range(0, 0, 2, 1), 'center'))).toBe(NOTE.replace('|---|---|', '|:-:|:-:|'));
    expect(writeTable(alignCells(table, range(0, 1, 2, 1), 'right'))).toBe(NOTE.replace('|---|---|', '|---|--:|'));
    // Also without a header, where nothing is above the cells to say it.
    const bareTable = read('|---|---|\n| a | b |\n| c | d |');
    expect(sides(again(alignCells(bareTable, range(0, 0, 1, 1), 'right')))).toBe('rr rr');
  });

  it('say which side they are at when it is the same', () => {
    const table = alignCells(read(NOTE), range(1, 0, 1, 1), 'center');
    expect(sideOf(table, range(1, 0, 1, 1))).toBe('center');
    expect(sideOf(table, range(0, 0, 2, 1))).toBeNull();
    expect(sideOf(table, range(2, 0, 2, 1))).toBe('left');
  });

  it('are cleared, and rows or columns deleted, together', () => {
    const table = read(NOTE);
    expect(words(clearCells(table, range(1, 0, 2, 0)))).toEqual([['Column 1', 'Column 2'], ['', 'asf'], ['', 'fa']]);
    expect(clearCells(table, range(1, 0, 2, 0)).rows[0]).toBe(table.rows[0]);
    expect(words(deleteRow(table, 1, 2)!)).toEqual([['Column 1', 'Column 2']]);
    expect(deleteRow(table, 0, 2)).toBeNull();
    expect(deleteColumn(table, 0, 1)).toBeNull();
  });
});

describe('column widths', () => {
  it('are as wide as the words, and a set width is kept at every text size', () => {
    const table = setColumnWidths(read(NOTE), new Map([[0, 20]]));
    const [a, b] = columnWidths(table, 18, 1000);
    expect(a).toBe(180);
    expect(b).toBeGreaterThan(80);
    expect(columnWidths(table, 36, 1000)[0]).toBe(360);
  });

  it('have room for wide letters and bold words, which would break in the middle', () => {
    // How wide these are in the app's font on the web, bold, as parts of the text's size; and the cell's own room.
    for (const [word, real] of [['Word', 2.6], ['Women', 3.65], ['Momentum', 5.54]] as const) {
      const room = 18 * (real + 1.5) + 1;
      expect(columnWidths(read(`| ${word} | b |\n|---|---|\n| a | b |`), 18, 100)[0]).toBeGreaterThanOrEqual(room);
      expect(columnWidths(read(`| a | b |\n|---|---|\n| **${word}** | b |`), 18, 100)[0]).toBeGreaterThanOrEqual(room);
    }
  });

  it('get narrower on a narrow page, down to their longest word', () => {
    const table = read('| Term | Meaning |\n|---|---|\n| Osmosis | Water moving through a membrane by itself |');
    const wide = columnWidths(table, 18, 1000);
    const narrow = columnWidths(table, 18, 260);
    expect(narrow[0] + narrow[1]).toBeLessThanOrEqual(260);
    expect(narrow[1]).toBeLessThan(wide[1]);
    expect(columnWidths(table, 18, 50)).toEqual(columnWidths(table, 18, 60));
  });
});

describe('a table in a note that is read', () => {
  it('has its sides, widths and lines, and no |---| line as a row', () => {
    const [block] = parseRichText('| a | b |\n|---------- |:-:|\n| one<br>**two** | x\\|y |\n|--- |--:|\n| - | \\- |');
    expect(block.look).toEqual({ widths: [10, null], heights: [null, 4, null], aligns: [['left', 'center'], ['left', 'right'], ['left', 'center']] });
    expect(block.rows).toEqual([
      [[{ text: 'one' }, { text: '\n' }, { text: 'two', bold: true }], [{ text: 'x|y' }]],
      [[{ text: '-' }], [{ text: '-' }]],
    ]);
    expect(toPlainText('| a |\n|---|\n| one<br>two |')).toBe('a\none two');
    // Empty cells are nothing to read: a new table is no row of dots in the list of notes.
    expect(toPlainText('| | b | c |\n|---|---|---|\n| | | |\n| x | | y |')).toBe('b · c\n\nx · y');
  });
});

import { cellAt, cellsAt, cellsInNote, cellsToCopy, editNote, noteTables, selectionInNote, typedInCell, withoutTable, withTable, type InTable } from '@/lib/note-tables';
import { toggleLinePrefix, wrapSelection, type Selection } from '@/lib/rich-text';
import { insertRow } from '@/lib/table';

const TABLE = '| Name | Mark |\n|---|---|\n| Asha | 7 |';
const NOTE = `Top\n\n${TABLE}\n\nEnd`;
/** The text with "‸" where the cursor is, or two round what is selected. */
const read = (marked: string): { text: string; selection: Selection } => {
  const start = marked.indexOf('‸');
  const end = marked.lastIndexOf('‸');
  return { text: marked.replaceAll('‸', ''), selection: { start, end: Math.max(start, end - 1) } };
};
const mark = (text: string, { start, end }: Selection) => (start === end ? `${text.slice(0, start)}‸${text.slice(start)}` : `${text.slice(0, start)}‸${text.slice(start, end)}‸${text.slice(end)}`);

describe('a note’s tables', () => {
  it('are found where they are written, also in a box and without a header', () => {
    const text = `${NOTE}\n:::note\n|---|---|\n| a | b |\n:::`;
    const tables = noteTables(text);
    expect(tables.map((t) => text.slice(t.start, t.end))).toEqual([TABLE, '|---|---|\n| a | b |']);
    expect(tables.map((t) => [t.box, t.table.header])).toEqual([[undefined, true], ['note', false]]);
  });

  it('aren’t looked for in code, one "|" line, or a note too long to be shown formatted', () => {
    expect(noteTables('```\n| a |\n| b |\n```')).toEqual([]);
    expect(noteTables('| only one line |')).toEqual([]);
    expect(noteTables(`${NOTE}\n${'x'.repeat(60000)}`)).toEqual([]);
  });

  it('keep their ids while the note changes round them, and when another table comes or goes', () => {
    const [table] = noteTables(NOTE);
    const [moved] = noteTables(`More\n${NOTE}`, [table]);
    expect(moved.start).toBe(table.start + 5);
    expect(moved.table).toBe(table.table);
    const two = noteTables(`| x |\n| y |\n\n${NOTE}`, [table]);
    expect(two.map((t) => t.table.id === table.table.id)).toEqual([false, true]);
  });

  it('are put back changed, and leave the rest of the note alone', () => {
    const [at] = noteTables(NOTE);
    expect(withTable(NOTE, at, insertRow(at.table, 2))).toBe(`Top\n\n${TABLE}\n| | |\n\nEnd`);
  });

  it.each([
    [NOTE, 'Top\n\n‸End'],
    [`Top\n${TABLE}\nEnd`, 'Top\n‸End'],
    [TABLE, '‸'],
    [`Top\n\n${TABLE}`, 'Top\n‸'],
  ])('leave no hole behind when one is deleted (%j)', (text, after) => {
    const edit = withoutTable(text, noteTables(text)[0]);
    expect(mark(edit.text, edit.selection)).toBe(after);
  });
});

describe('a place in a cell', () => {
  it('is a place in the note’s text, there and back', () => {
    const text = 'a\n\n| H |\n|---|\n| x \\| y<br>**z** |';
    const tables = noteTables(text);
    const place = { table: 0, row: 1, column: 0 };
    expect(tables[0].table.rows[1].cells[0].text).toBe('x | y\n**z**');
    for (let at = 0; at <= 'x | y\n**z**'.length; at++) {
      const inNote = selectionInNote(text, tables, place, { start: at, end: at })!;
      expect(cellAt(text, tables, inNote)).toEqual({ place, words: { start: at, end: at } });
    }
    expect(mark(text, selectionInNote(text, tables, place)!)).toBe('a\n\n| H |\n|---|\n| ‸x \\| y<br>**z**‸ |');
  });

  it('isn’t one outside the table, on its |---| line, or over two cells', () => {
    const tables = noteTables(NOTE);
    const at = (marked: string) => cellAt(NOTE, tables, read(marked).selection);
    expect(at(NOTE.replace('End', 'E‸nd'))).toBeNull();
    expect(at(NOTE.replace('|---|', '|-‸--|'))).toBeNull();
    expect(at(NOTE.replace('Asha | 7', 'A‸sha | 7‸'))).toBeNull();
    expect(at(NOTE.replace('Asha', 'As‸ha'))).toEqual({ place: { table: 0, row: 1, column: 0 }, words: { start: 2, end: 2 } });
  });

  it('takes what is typed in it, whatever that is', () => {
    const tables = noteTables(NOTE);
    const next = typedInCell(NOTE, tables, { table: 0, row: 1, column: 1 }, 'a|b\n---');
    expect(next.text).toBe(NOTE.replace('| 7 |', '| a\\|b<br>--- |'));
    expect(next.tables[0].table.rows[1].cells[1].text).toBe('a|b\n---');
    expect(next.tables[0].table.id).toBe(tables[0].table.id);
  });
});

describe('a command in a cell', () => {
  const bold = (text: string, selection: Selection) => wrapSelection(text, selection, '**');
  const run = (marked: string, inTable?: InTable, change = bold) => {
    const { text, selection } = read(marked);
    const edit = editNote(text, selection, change, inTable);
    return edit && mark(edit.text, edit.selection);
  };

  it('changes the cell’s words, line by line', () => {
    expect(run(NOTE.replace('Asha', '‸Asha‸'), 'words')).toBe(NOTE.replace('Asha', '**‸Asha‸**'));
    expect(run('| a |\n| ‸one<br>two‸ |', 'words')).toBe('| a |\n| **‸one**<br>**two‸** |');
  });

  it('puts a block under the table, on a line of its own', () => {
    const box = (text: string, { start }: Selection) => ({ text: `${text.slice(0, start)}BOX${text.slice(start)}`, selection: { start: start + 3, end: start + 3 } });
    expect(run(`${TABLE.replace('Asha', 'A‸sha')}\nEnd`, 'below', box)).toBe(`${TABLE}\nBOX‸\nEnd`);
    expect(run(TABLE.replace('Asha', 'A‸sha'), 'below', box)).toBe(`${TABLE}\nBOX‸`);
  });

  it('moves the cell’s words to a side', () => {
    expect(run(NOTE.replace('Asha', 'A‸sha'), 'center')).toBe(`${NOTE.replace('Asha', 'A‸sha').replace('| 7 |', '| 7 |\n|:-:|---|')}`);
    expect(run(NOTE.replace('Mark', 'M‸ark'), 'right')).toBe(NOTE.replace('Mark', 'M‸ark').replace('|---|---|', '|---|--:|'));
  });

  it('can’t be a heading or a list, and works as always outside tables', () => {
    const heading = (text: string, selection: Selection) => toggleLinePrefix(text, selection, '# ');
    expect(run(NOTE.replace('Asha', 'A‸sha'), undefined, heading)).toBeNull();
    expect(run(NOTE.replace('End', 'E‸nd'), undefined)).toBe(NOTE.replace('End', 'E**‸**nd'));
  });
});

describe('several cells', () => {
  const BIG = 'Top\n\n| Name | Mark | Note |\n|---|---|---|\n| Asha | 7 | |\n| Ravi | 9 | good |\n\nEnd';
  const range = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });
  const select = (text: string, cells: ReturnType<typeof range>) => cellsInNote(text, noteTables(text), { table: 0, range: cells })!;
  const bold = (text: string, selection: Selection) => editNote(text, selection, (t, s) => wrapSelection(t, s, '**'), 'style')!;

  it('are a selection of the note’s text, there and back', () => {
    for (const cells of [range(0, 0, 2, 2), range(1, 0, 1, 2), range(0, 1, 2, 1), range(1, 1, 2, 2), range(0, 0, 0, 1)]) {
      expect(cellsAt(BIG, noteTables(BIG), select(BIG, cells))).toEqual({ table: 0, range: cells });
    }
    // Not one cell, nor text that only goes into the table.
    expect(cellsAt(BIG, noteTables(BIG), select(BIG, range(1, 1, 1, 1)))).toBeNull();
    expect(cellsAt(BIG, noteTables(BIG), { start: 0, end: BIG.indexOf('Asha') })).toBeNull();
    const two = `${TABLE}\n\n${TABLE}`;
    expect(cellsAt(two, noteTables(two), { start: two.indexOf('Asha'), end: two.lastIndexOf('Asha') })).toBeNull();
  });

  it('get a style in each one’s words, and lose it when they all have it', () => {
    const cells = range(1, 0, 2, 2);
    const styled = bold(BIG, select(BIG, cells));
    expect(styled.text).toBe(BIG.replace('Asha', '**Asha**').replace('7', '**7**').replace('Ravi', '**Ravi**').replace('9', '**9**').replace('good', '**good**'));
    // The same cells are still selected.
    expect(cellsAt(styled.text, noteTables(styled.text), styled.selection)).toEqual({ table: 0, range: cells });
    expect(bold(styled.text, styled.selection).text).toBe(BIG);
  });

  it('get a style where only some have it, or only parts of their words, and keep other styles', () => {
    const text = BIG.replace('Asha', '**As**ha').replace('Ravi', '==**Ravi**==').replace('9', '*9*');
    const styled = bold(text, select(text, range(1, 0, 2, 1)));
    expect(styled.text).toBe(BIG.replace('Asha', '**Asha**').replace('7', '**7**').replace('Ravi', '==**Ravi**==').replace('9', '***9***'));
    expect(bold(styled.text, styled.selection).text).toBe(BIG.replace('Ravi', '==Ravi==').replace('9', '*9*'));
  });

  it('are put at a side by the note’s commands, take a link in the first one, and can’t be a heading', () => {
    const cells = select(BIG, range(1, 0, 1, 2));
    const centred = editNote(BIG, cells, (t, s) => ({ text: t, selection: s }), 'center')!;
    expect(centred.text).toBe(BIG.replace('| Asha | 7 | |', '| Asha | 7 | |\n|:-:|:-:|:-:|'));
    const added = editNote(BIG, cells, (t, s) => ({ text: `${t.slice(0, s.start)}!${t.slice(s.end)}`, selection: { start: s.start + 1, end: s.start + 1 } }), 'words')!;
    expect(added.text).toBe(BIG.replace('Asha', 'Asha!'));
    expect(editNote(BIG, cells, (t, s) => toggleLinePrefix(t, s, '# '))).toBeNull();
  });

  it('are copied as words, a tab between columns and a line for each row', () => {
    const text = BIG.replace('Asha', '**Asha**').replace('good', 'one<br>"two"').replace('7', '[[Maths|sums]]');
    const { table } = noteTables(text)[0];
    expect(cellsToCopy(table, range(0, 0, 2, 2))).toBe('Name\tMark\tNote\nAsha\tsums\t\nRavi\t9\t"one\n""two"""');
    expect(cellsToCopy(table, range(2, 2, 2, 2))).toBe('one\n"two"');
  });
});

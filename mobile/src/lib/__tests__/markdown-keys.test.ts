import { backspaceEdit, besideTables, enterEdit, planIndex, snapCursor, tickEdit, type CursorMove, type KeyEdit } from '@/lib/markdown-keys';
import { planMarkdown } from '@/lib/markdown-plan';

/** The text with "‸" where the cursor is. */
const read = (marked: string) => ({ text: marked.replace('‸', ''), pos: marked.indexOf('‸') });
function after(text: string, edit: KeyEdit): string {
  let out = text;
  for (const { from, to, insert } of [...edit.changes].reverse()) out = out.slice(0, from) + insert + out.slice(to);
  return `${out.slice(0, edit.cursor)}‸${out.slice(edit.cursor)}`;
}
const enter = (marked: string) => {
  const { text, pos } = read(marked);
  return after(text, enterEdit(text, pos, pos));
};
/** Null: an ordinary backspace. */
const backspace = (marked: string) => {
  const { text, pos } = read(marked);
  const edit = backspaceEdit(text, planMarkdown(text), pos);
  return edit && after(text, edit);
};
const snap = (marked: string, move?: CursorMove) => {
  const { text, pos } = read(marked);
  return after(text, { changes: [], cursor: snapCursor(planMarkdown(text), pos, move) });
};

describe('Enter', () => {
  it.each([
    ['- one‸', '- one\n- ‸'],
    ['  - [x] one‸', '  - [x] one\n  - [ ] ‸'],
    ['9. nine‸', '9. nine\n10. ‸'],
    ['B. two‸', 'B. two\nC. ‸'],
    ['- one‸ two', '- one\n- ‸ two'],
    ['  words‸', '  words\n  ‸'],
    ['# Title‸', '# Title\n‸'],
    ['| a | b |‸', '| a | b |\n| ‸| |'],
    // A row isn't split, and a header keeps its |---| line.
    ['| a ‸| b |\nx', '| a | b |\n| ‸| |\nx'],
    ['| a‸ | b |\n|---|---|\n| c | d |', '| a | b |\n|---|---|\n| ‸| |\n| c | d |'],
  ])('%j goes on as %j', (from, to) => expect(enter(from)).toBe(to));

  it('ends a list or a table on an empty item or row', () => {
    expect(enter('- one\n- ‸')).toBe('- one\n‸');
    expect(enter('| a |\n| |‸')).toBe('| a |\n‸');
    expect(enter('| a | b |\n| ‸| |')).toBe('| a | b |\n‸');
  });

  it('replaces what is selected', () => {
    expect(after('- abc', enterEdit('- abc', 3, 5))).toBe('- a\n- ‸');
  });
});

describe('Backspace', () => {
  it.each([
    // A list's marker, then its indent.
    ['  - ‸one', '  ‸one'],
    ['  ‸one', '‸one'],
    ['## ‸Head', '‸Head'],
    // The last character between marks takes them with it; the marks alone are stepped over.
    ['a **b‸**', 'a ‸'],
    ['**ab**‸', '**a**‸'],
    ['x **‸**', 'x**‸**'],
    ['{#Causes}‸ War', '‸ War'],
    // What is above the line and hidden goes, rather than the line joining it.
    ['a\n---\n‸b', 'a\n‸b'],
    [':::center\n‸mid\n:::', '‸mid'],
    ['```\n‸x = 1\n```\nz', '‸x = 1\nz'],
  ])('%j becomes %j', (from, to) => expect(backspace(from)).toBe(to));

  it('goes up from a line under a table or box rather than breaking it', () => {
    expect(backspace(':::good A\n- b\n:::\n‸c')).toBe(':::good A\n- b‸\n:::\nc');
    expect(backspace('| a |\n|---|\n|‸ b |')).toBe('| a |‸\n|---|\n| b |');
    expect(backspace('| a | b |\n| c |‸ d |')).toBe('| a | b |\n| c ‸| d |');
    expect(backspace('| a | b |\n| c | ‸|')).toBe('| a | b |\n| c ‸| |');
  });

  it('is an ordinary one everywhere else', () => {
    expect(backspace('ab‸')).toBeNull();
    expect(backspace('a\n‸b')).toBeNull();
    expect(backspace('‸a')).toBeNull();
  });
});

describe('the cursor', () => {
  it('steps over hidden marks the way it was going', () => {
    expect(snap('a *‸*b**', 'on')).toBe('a **‸b**');
    expect(snap('a *‸*b**', 'back')).toBe('a ‸**b**');
    expect(snap('‸- one')).toBe('- ‸one');
    expect(snap('up\n-‸ one', 'back')).toBe('up‸\n- one');
  });

  it('stays in a table row’s cells', () => {
    expect(snap('| a |\n| b |‸')).toBe('| a |\n| b ‸|');
    expect(snap('| a |‸\n| b |', 'on')).toBe('| a |\n|‸ b |');
  });

  it('doesn’t stop on a line that is hidden', () => {
    expect(snap('a\n--‸-\nb', 'down')).toBe('a\n---\n‸b');
    expect(snap('a\n--‸-\nb', 'up')).toBe('a‸\n---\nb');
    expect(snap('a\n‸:::center\nb', 'jump')).toBe('a\n:::center\n‸b');
  });
});

describe('typing next to a table drawn over the text', () => {
  const text = 'up\n| a |\n| b |\ndown';
  const tables = [{ from: 3, to: 14 }];
  const typed = (from: number, to: number, insert = '') => after(text, { changes: [besideTables(text, tables, { from, to, insert })], cursor: 0 }).slice(1);

  it('never joins words to it', () => {
    // Its "\n"s, one at a time; then with the word next to them.
    expect(typed(2, 3)).toBe(text);
    expect(typed(14, 15)).toBe(text);
    expect(typed(1, 3)).toBe('u\n| a |\n| b |\ndown');
    expect(typed(0, 3)).toBe('| a |\n| b |\ndown');
    expect(typed(14, 19)).toBe('up\n| a |\n| b |');
    expect(typed(14, 17)).toBe('up\n| a |\n| b |\nwn');
    expect(typed(3, 3, 'x')).toBe('up\nx\n| a |\n| b |\ndown');
    expect(typed(14, 14, 'x')).toBe('up\n| a |\n| b |\nx\ndown');
  });

  it('doesn’t take a part of it out, but takes out all of it', () => {
    expect(typed(0, 8)).toBe(text);
    expect(typed(10, 17)).toBe(text);
    expect(typed(1, 16)).toBe('uown');
    expect(typed(3, 14)).toBe('up\n\ndown');
  });

  it('is as it was anywhere else', () => {
    const change = { from: 1, to: 2, insert: 'x' };
    expect(besideTables(text, tables, change)).toBe(change);
  });
});

it('ticks a checklist item and takes the tick off', () => {
  const text = 'x\n- [ ] a\n- [x] b';
  const lines = planMarkdown(text);
  expect(tickEdit(text, lines[1])).toEqual({ from: 5, to: 6, insert: 'x' });
  expect(tickEdit(text, lines[2])).toEqual({ from: 13, to: 14, insert: ' ' });
  expect(tickEdit(text, lines[0])).toBeNull();
  expect(planIndex(lines, 9)).toBe(1);
});

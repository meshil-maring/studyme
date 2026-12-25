import {
  indentLines,
  insertDivider,
  listMarker,
  parseRichText,
  setAlignment,
  toggleCheckLine,
  toggleLinePrefix,
  toPlainText,
  wrapSelection,
  type Selection,
} from '@/lib/rich-text';

const at = (offset: number): Selection => ({ start: offset, end: offset });

describe('strikethrough', () => {
  it('reads ~~words~~ as struck through, inside other marks too', () => {
    const [block] = parseRichText('a ~~gone~~ and **~~both~~**');
    expect(block.spans).toEqual([
      { text: 'a ' },
      { text: 'gone', strike: true },
      { text: ' and ' },
      { text: 'both', bold: true, strike: true },
    ]);
  });

  it('is put round the selection and taken off again', () => {
    const on = wrapSelection('cut this', { start: 4, end: 8 }, '~~');
    expect(on).toEqual({ text: 'cut ~~this~~', selection: { start: 6, end: 10 } });
    expect(wrapSelection(on.text, on.selection, '~~').text).toBe('cut this');
  });
});

describe('lettered lists', () => {
  it('reads "A. " and "b. " lines as a list counted from the letter', () => {
    const blocks = parseRichText('A. Causes\nB. Effects\nc. small');
    expect(blocks.map((b) => [b.type, b.letter, b.number])).toEqual([
      ['number', 'A', 1],
      ['number', 'B', 2],
      ['number', 'c', 3],
    ]);
    expect(listMarker(blocks[1])).toBe('B');
    expect(toPlainText('A. Causes')).toBe('A. Causes');
  });

  it('letters the selected lines A, B, C, and takes the letters off again', () => {
    const text = 'one\ntwo\nthree';
    const on = toggleLinePrefix(text, { start: 0, end: text.length }, 'A. ');
    expect(on.text).toBe('A. one\nB. two\nC. three');
    expect(toggleLinePrefix(on.text, { start: 0, end: on.text.length }, 'A. ').text).toBe(text);
  });

  it('swaps letters for bullets', () => {
    expect(toggleLinePrefix('A. one', at(3), '- ').text).toBe('- one');
  });
});

describe('indent', () => {
  it('reads two spaces as one step, keeping what the line is', () => {
    const blocks = parseRichText('- top\n  - inside\n    deeper words\n\t1. tabbed');
    expect(blocks.map((b) => [b.type, b.indent, b.spans.map((s) => s.text).join('')])).toEqual([
      ['bullet', undefined, 'top'],
      ['bullet', 1, 'inside'],
      ['paragraph', 2, 'deeper words'],
      ['number', 1, 'tabbed'],
    ]);
  });

  it('stops at six steps', () => {
    expect(parseRichText(`${' '.repeat(30)}far`)[0].indent).toBe(6);
  });

  it('indents the selected lines one step more or less, with the cursor on the same words', () => {
    const more = indentLines('- a\n- b', { start: 2, end: 6 }, 1);
    expect(more.text).toBe('  - a\n  - b');
    expect(more.selection).toEqual({ start: 4, end: 10 });
    const less = indentLines(more.text, more.selection, -1);
    expect(less.text).toBe('- a\n- b');
    expect(less.selection).toEqual({ start: 2, end: 6 });
  });

  it('leaves empty lines and lines with no indent alone when going back', () => {
    expect(indentLines('a\n\nb', { start: 0, end: 4 }, 1).text).toBe('  a\n\n  b');
    expect(indentLines('a', at(1), -1)).toEqual({ text: 'a', selection: at(1) });
  });

  it('keeps the indent when a line becomes a list item or a heading', () => {
    expect(toggleLinePrefix('  words', at(4), '- ').text).toBe('  - words');
    expect(toggleLinePrefix('  - words', at(4), '- ').text).toBe('  words');
  });

  it('ticks an indented checklist item where it is', () => {
    const blocks = parseRichText('  - [ ] inside');
    expect(blocks[0].check).toEqual({ done: false, index: 0, line: 0 });
    expect(toggleCheckLine('  - [ ] inside', 0)).toBe('  - [x] inside');
  });
});

describe('dividers', () => {
  it('reads ---, *** and ___ on their own lines as dividing lines', () => {
    expect(parseRichText('---\n***\n_ _ _\n--').map((b) => b.type)).toEqual(['rule', 'rule', 'rule', 'paragraph']);
    expect(toPlainText('a\n---\nb')).toBe('a\n\nb');
  });

  it('still reads a table header line as a table', () => {
    expect(parseRichText('| a | b |\n|---|---|\n| 1 | 2 |')[0].type).toBe('table');
  });

  it('goes under the line with the cursor, which moves to a new line after it', () => {
    expect(insertDivider('Hello', at(5))).toEqual({ text: 'Hello\n---\n', selection: at(10) });
    expect(insertDivider('Hello\nWorld', at(2))).toEqual({ text: 'Hello\n---\n\nWorld', selection: at(10) });
  });

  it('takes the place of an empty line', () => {
    expect(insertDivider('A\n\nB', at(2))).toEqual({ text: 'A\n---\n\nB', selection: at(6) });
    expect(insertDivider('', at(0))).toEqual({ text: '---\n', selection: at(4) });
  });
});

describe('alignment', () => {
  it('places the lines of a :::center or :::right block', () => {
    const blocks = parseRichText(':::center\n# Title\nwords\n:::\nafter\n:::right\n- item\n:::');
    expect(blocks.map((b) => [b.type, b.align])).toEqual([
      ['h1', 'center'],
      ['paragraph', 'center'],
      ['paragraph', undefined],
      ['bullet', 'right'],
    ]);
  });

  it('lets a block inside put lines back at the left, and keeps boxes inside working', () => {
    const blocks = parseRichText(':::center\na\n:::left\nb\n:::\n:::note Key\n- c\n:::\n:::');
    expect(blocks.map((b) => [b.type, b.align])).toEqual([
      ['paragraph', 'center'],
      ['paragraph', 'left'],
      ['box', 'center'],
    ]);
    expect(blocks[2].children?.[0].type).toBe('bullet');
  });

  it('reads words after :::center as its first line', () => {
    expect(parseRichText(':::center Hello\n:::')[0]).toMatchObject({ type: 'paragraph', align: 'center' });
  });

  it('keeps checklist items and marks counted in reading order inside a block', () => {
    const blocks = parseRichText('- [ ] one\n:::center\n- [x] two\n:::');
    expect(blocks.map((b) => b.check)).toEqual([
      { done: false, index: 0, line: 0 },
      { done: true, index: 1, line: 2 },
    ]);
  });

  it('puts the selected lines in a block, keeping the selection on the same words', () => {
    const text = 'before\nTitle\nafter';
    const edit = setAlignment(text, { start: 7, end: 12 }, 'center');
    expect(edit.text).toBe('before\n:::center\nTitle\n:::\nafter');
    expect(edit.text.slice(edit.selection.start, edit.selection.end)).toBe('Title');
  });

  it('changes a block that holds just the selected lines, or takes it away for left', () => {
    const centred = 'x\n:::center\nTitle\n:::';
    const right = setAlignment(centred, at(13), 'right');
    expect(right.text).toBe('x\n:::right\nTitle\n:::');
    // The cursor was after "T" of "Title", and still is.
    expect(right.text.slice(right.selection.start - 1, right.selection.start + 1)).toBe('Ti');
    const left = setAlignment(centred, at(13), 'left');
    expect(left.text).toBe('x\nTitle');
    expect(left.selection).toEqual(at(3));
  });

  it('splits a block when only some of its lines are moved', () => {
    const text = ':::center\na\nb\nc\n:::';
    const edit = setAlignment(text, at(12), 'left');
    expect(edit.text).toBe(':::center\na\n:::\nb\n:::center\nc\n:::');
    expect(edit.text[edit.selection.start]).toBe('b');
  });

  it('does nothing for left on lines that are already at the left', () => {
    expect(setAlignment('plain', at(2), 'left')).toEqual({ text: 'plain', selection: at(2) });
  });

  it('aligns lines inside a box without touching the box', () => {
    const text = ':::note Key\nline\n:::';
    expect(setAlignment(text, at(13), 'center').text).toBe(':::note Key\n:::center\nline\n:::\n:::');
  });
});

import {
  inkRichLines,
  RICH_BOLD,
  RICH_FADED,
  RICH_HIGHLIGHT,
  RICH_ITALIC,
  RICH_LINK,
  RICH_STRIKE,
  RICH_UNDERLINE,
} from '@/lib/ink-rich-text';

describe('inkRichLines: a text box written like a note, as the native page draws it', () => {
  it('styles the words, without their marks', () => {
    expect(inkRichLines('Plain **bold** *it* __under__ ~~gone~~ ==key== [[History]]')).toEqual([
      {
        s: [
          ['Plain ', 0],
          ['bold', RICH_BOLD],
          [' ', 0],
          ['it', RICH_ITALIC],
          [' ', 0],
          ['under', RICH_UNDERLINE],
          [' ', 0],
          ['gone', RICH_STRIKE],
          [' ', 0],
          ['key', RICH_HIGHLIGHT],
          [' ', 0],
          ['History', RICH_LINK],
        ],
      },
    ]);
    // Styles inside styles add up; a mark has no words of its own.
    expect(inkRichLines('**bold __and under__**{#Here}')).toEqual([
      { s: [['bold ', RICH_BOLD], ['and under', RICH_BOLD | RICH_UNDERLINE]] },
    ]);
  });

  it('keeps headings, lists, to-dos, indents and dividing lines, line by line', () => {
    expect(inkRichLines('# Causes\n- war\n  - money\n1. first\nB. second\n- [ ] read\n- [x] write\n---\n\nend')).toEqual([
      { h: 1, s: [['Causes', 0]] },
      { m: '•', s: [['war', 0]] },
      { i: 1, m: '•', s: [['money', 0]] },
      { m: '1.', s: [['first', 0]] },
      { m: 'B.', s: [['second', 0]] },
      { m: '[ ]', s: [['read', 0]] },
      { m: '[x]', s: [['write', RICH_FADED | RICH_STRIKE]] },
      { rule: true, s: [] },
      { s: [] },
      { s: [['end', 0]] },
    ]);
  });

  it('places lines across the box, and keeps boxes of points', () => {
    expect(inkRichLines(':::center\n## Title\n:::\nleft')).toEqual([{ a: 'center', h: 2, s: [['Title', 0]] }, { s: [['left', 0]] }]);
    expect(inkRichLines(':::good Advantages\n- cheap\n:::\n:::bad\n- slow\n:::')).toEqual([
      { b: 'good', s: [['Advantages', RICH_BOLD]] },
      { b: 'good', m: '✓', s: [['cheap', 0]] },
      { b: 'bad', m: '✗', s: [['slow', 0]] },
    ]);
  });

  it('leaves out blank lines at the end; nothing to show is no lines at all', () => {
    expect(inkRichLines('one\n\n\n')).toEqual([{ s: [['one', 0]] }]);
    expect(inkRichLines('\n\n')).toEqual([]);
    expect(inkRichLines('{#}')).toEqual([]);
  });
});

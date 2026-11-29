import { highlightLines, highlightRange, removeHighlight } from '@/lib/highlight';
import { toPlainText } from '@/lib/rich-text';

const at = (text: string, word: string) =>
  highlightLines(text)
    .flatMap((line) => line.words)
    .find((w) => w.text === word)!.start;
const mark = (text: string, from: string, to: string) => highlightRange(text, at(text, from), at(text, to));

describe('highlighting words', () => {
  it('highlights from one word to another, in either order', () => {
    expect(mark('The cell makes energy.', 'cell', 'energy.')).toBe('The ==cell makes energy.==');
    expect(mark('The cell makes energy.', 'makes', 'cell')).toBe('The ==cell makes== energy.');
    expect(mark('The cell', 'cell', 'cell')).toBe('The ==cell==');
  });

  it('never lets marks cross bold or other formatting', () => {
    const out = mark('a **bold words** end', 'words', 'end');
    expect(out).toBe('a **bold ==words==** ==end==');
    expect(toPlainText(out)).toBe('a bold words end');
  });

  it('highlights across lines and table cells, keeping prefixes outside the marks', () => {
    expect(mark('## Title\n- one two', 'Title', 'two')).toBe('## ==Title==\n- ==one two==');
    expect(mark('| a | b |\n|---|---|\n| c | d |', 'a', 'd')).toBe('| ==a== | ==b== |\n|---|---|\n| ==c== | ==d== |');
  });

  it('keeps a formula inside the highlight and leaves code and equations out', () => {
    expect(mark('area $\\pi r^2$ here', 'area', 'here')).toBe('==area $\\pi r^2$ here==');
    const lines = highlightLines('```\ncode\n```\n$$\nx\n$$\n:::diagram D\n<svg></svg>\n:::\ntext');
    expect(lines.flatMap((l) => l.words.map((w) => w.text))).toEqual(['text']);
  });

  it('does not change what text with "=" signs says', () => {
    const text = 'if a == b then';
    expect(toPlainText(mark(text, 'if', 'then'))).toBe(toPlainText(text));
  });

  it('removes the highlight holding a word', () => {
    const text = 'The ==cell makes== energy.';
    expect(removeHighlight(text, at(text, 'makes'))).toBe('The cell makes energy.');
    expect(removeHighlight(text, at(text, 'energy.'))).toBe(text);
  });
});

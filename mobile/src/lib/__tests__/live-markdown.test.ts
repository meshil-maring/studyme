import { codeLines, liveInline, liveLine, liveLines } from '@/lib/live-markdown';

const joined = (pieces: { text: string }[]) => pieces.map((p) => p.text).join('');

describe('live markdown', () => {
  it('styles the words between marks and shows the marks faint', () => {
    expect(liveInline('a **b** ==c==')).toEqual([
      { text: 'a ' },
      { text: '**', syntax: true },
      { text: 'b', bold: true },
      { text: '**', syntax: true },
      { text: ' ' },
      { text: '==', syntax: true },
      { text: 'c', highlight: true },
      { text: '==', syntax: true },
    ]);
  });

  it('nests marks and reads strikethrough, underline, code and note links', () => {
    const pieces = liveInline('**~~x~~** __u__ `c` [[Note]]');
    expect(pieces.find((p) => p.text === 'x')).toEqual({ text: 'x', bold: true, strike: true });
    expect(pieces.find((p) => p.text === 'u')).toEqual({ text: 'u', underline: true });
    expect(pieces.find((p) => p.text === 'c')).toEqual({ text: 'c', code: true });
    expect(pieces.find((p) => p.text === 'Note')).toEqual({ text: 'Note', link: true });
  });

  it('makes headings big, with their "# " faint', () => {
    expect(liveLine('## Forces')).toEqual({
      kind: 'h2',
      pieces: [
        { text: '## ', syntax: true },
        { text: 'Forces', bold: true },
      ],
    });
  });

  it('shows list markers, and a ticked item as done', () => {
    expect(liveLine('  - [x] milk').pieces).toEqual([{ text: '  ' }, { text: '- [x] ', marker: true }, { text: 'milk', done: true }]);
    expect(liveLine('B. two').pieces[0]).toEqual({ text: 'B. ', marker: true });
  });

  it('shows lines of block syntax faint', () => {
    for (const line of [':::center', ':::', '---', ':::note Key points']) expect(liveLine(line).kind).toBe('syntax');
  });

  it('reads nothing inside ``` fences', () => {
    const lines = liveLines('```\n**not bold**\n```\n**bold**');
    expect(lines.map((l) => l.kind)).toEqual(['syntax', 'code', 'syntax', 'text']);
    expect(codeLines(['```', 'x', '```', 'y'])).toEqual([false, true, false, false]);
  });

  it('never adds or drops a character', () => {
    const text = '# T **b\n- [ ] a ==h== `c\n  1. *i* ~~s~~ [[L|w]] {#m}\n:::center\nx\n:::\n```\ncode **\n```\n\n**unclosed';
    expect(liveLines(text).map((l) => joined(l.pieces)).join('\n')).toBe(text);
  });
});

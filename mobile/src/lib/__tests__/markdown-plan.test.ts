import { planMarkdown, type PlanLine } from '@/lib/markdown-plan';

const plan = (...lines: string[]) => planMarkdown(lines.join('\n'));
/** The characters of a line that show, with "·" where a label or marker stands in for its words. */
const shown = (text: string, line: PlanLine) => {
  let out = text.slice(line.start, line.start + line.length);
  for (const run of [...line.runs].reverse()) if (run.hide) out = out.slice(0, run.start) + out.slice(run.end);
  return out;
};
const seen = (text: string) => planMarkdown(text).map((line) => shown(text, line));

describe('how the web editor shows a note', () => {
  it('hides the marks of headings, lists and styled words, and keeps every character of the text', () => {
    const text = '# Cells\n- **Mito**chondria\n2. ==ATP==\nB. *in*\n- [x] done\nplain';
    expect(seen(text)).toEqual(['Cells', 'Mitochondria', 'ATP', 'in', 'done', 'plain']);
    const lines = planMarkdown(text);
    expect(lines.map((l) => l.kind)).toEqual(['heading', 'bullet', 'number', 'number', 'check', 'text']);
    expect(lines.map((l) => l.marker)).toEqual([undefined, '•', '2.', 'B.', undefined, undefined]);
    expect(lines[4].done).toBe(true);
    // The lines and their "\n"s are the whole text.
    expect(lines.reduce((sum, l) => sum + l.length + 1, -1)).toBe(text.length);
  });

  it('puts styles inside styles', () => {
    const [line] = plan('**a *b* `c`**');
    expect(line.runs.filter((r) => r.style)).toEqual([
      { start: 2, end: 4, style: { bold: true } },
      { start: 5, end: 6, style: { bold: true, italic: true } },
      { start: 7, end: 8, style: { bold: true } },
      { start: 9, end: 10, style: { bold: true, code: true } },
    ]);
  });

  it('hides an empty pair of marks as the toolbar puts it in', () => {
    expect(plan('a ****')[0].runs).toEqual([
      { start: 2, end: 4, hide: true },
      { start: 4, end: 6, hide: true },
    ]);
  });

  it('shows only the words of a note link, and a place mark as a flag', () => {
    expect(seen('see [[Cells|this note]] or [[Cells]]')).toEqual(['see this note or Cells']);
    expect(plan('{#Causes} War')[0].runs).toEqual([{ start: 0, end: 9, flag: true }]);
  });

  it('reads boxes and alignment, one inside the other', () => {
    const lines = plan(':::good Pros', '- fast', ':::center', 'mid', ':::', ':::', 'after');
    expect(lines.map((l) => [l.kind, l.box, l.align])).toEqual([
      ['title', 'good', 'left'],
      ['bullet', 'good', 'left'],
      ['fence', 'good', 'center'],
      ['text', 'good', 'center'],
      ['fence', 'good', 'left'],
      ['fence', 'good', 'left'],
      ['text', undefined, 'left'],
    ]);
    expect(lines[0].boxTop).toBe(true);
    expect(lines[5].boxBottom).toBe(true);
    expect(plan(':::definition Limits')[0]).toMatchObject({ kind: 'title', label: 'Definition', box: 'note' });
  });

  it('shows code, pictures, diagrams and equations as blocks', () => {
    expect(plan('```js', 'a = **b**', '```').map((l) => [l.kind, l.label])).toEqual([['label', 'Code · js'], ['code', undefined], ['fence', undefined]]);
    expect(plan(':::image 1b2c')[0]).toMatchObject({ kind: 'label', label: 'Picture' });
    expect(plan(':::diagram Cell', '<svg>', '</svg>', ':::', 'x').map((l) => [l.kind, l.inside ?? false])).toEqual([
      ['label', false],
      ['fence', true],
      ['fence', true],
      ['fence', true],
      ['text', false],
    ]);
    expect(seen('$$x^2$$')).toEqual(['x^2']);
    expect(plan('$$', 'x', '$$').map((l) => l.kind)).toEqual(['fence', 'math', 'fence']);
    expect(plan('$$ not closed')[0].kind).toBe('text');
  });

  it('reads a table: its cells, its header and its |---| line', () => {
    const lines = plan('| A | B |', '|---|---|', '| [[x|y]] | 2 |', '|', 'text');
    expect(lines.map((l) => l.kind)).toEqual(['row', 'divider', 'row', 'row', 'text']);
    expect(lines[0].row).toMatchObject({ header: true, first: true, cells: [[1, 4], [5, 8]] });
    expect(lines[2].row).toMatchObject({ header: false, pipes: [0, 10, 14] });
    // One "|" line alone isn't a table.
    expect(plan('| a |')[0].kind).toBe('text');
  });

  it('counts indents, and draws "---" as a line', () => {
    expect(plan('    - deep')[0]).toMatchObject({ kind: 'bullet', indent: 2, prefix: 6 });
    expect(plan('  words')[0]).toMatchObject({ kind: 'text', indent: 1, prefix: 2 });
    expect(plan('---')[0].kind).toBe('rule');
  });
});

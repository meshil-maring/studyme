import { tabBodyFromTextbook, tabTextbookBody } from '@/lib/note-tabs';
import { buildTextbook } from '@/lib/textbook';

const qa = {
  kind: 'qa' as const,
  body: 'Q: Find the mean of 5, 10 and 15.\nA: Mean = 30 / 3 = **10**.\n\nQ: Find the median of 2, 4, 6.\nA: The middle value is 4.\nIt is the 2nd of 3.\n\nQ: No answer yet?\nA: ',
};

describe('a Q&A tab in the textbook reader', () => {
  it('becomes numbered exercises with each answer folded inside', () => {
    const book = buildTextbook(tabTextbookBody(qa));
    const exercises = book.nodes.filter((n) => n.kind === 'env' && n.env === 'exercise');
    expect(exercises).toHaveLength(3);
    const first = exercises[0];
    if (first.kind !== 'env') throw new Error('not an exercise');
    expect(first.number).toBeTruthy();
    expect(first.children.some((c) => c.kind === 'env' && c.env === 'answer')).toBe(true);
    const last = exercises[2];
    if (last.kind !== 'env') throw new Error('not an exercise');
    expect(last.children.some((c) => c.kind === 'env' && c.env === 'answer')).toBe(false);
  });

  it('lists its questions as the contents, Q1, Q2…', () => {
    const book = buildTextbook(tabTextbookBody(qa));
    expect(book.toc.map((e) => `${e.number} ${e.title}`)).toEqual([
      'Q1 Find the mean of 5, 10 and 15.',
      'Q2 Find the median of 2, 4, 6.',
      'Q3 No answer yet?',
    ]);
    expect(book.toc.every((e) => e.question)).toBe(true);
  });

  it('keeps sections as the contents when there are any', () => {
    const book = buildTextbook('## Averages\n\n:::exercise\nFind the mean.\n:::');
    expect(book.toc.map((e) => e.title)).toEqual(['Averages']);
  });

  it('turns back into the same questions and answers, numbers and all', () => {
    const plain = {
      kind: 'qa' as const,
      body: 'Q: 1. Why the median?\nA: Extreme values move it less.\nIt is the middle.\n\nQ: No answer yet?\nA: ',
    };
    expect(tabBodyFromTextbook(plain, tabTextbookBody(plain))).toBe(plain.body);
  });

  it("drops a question's own number, as the exercise has one", () => {
    expect(tabTextbookBody({ kind: 'qa', body: 'Q: 7. Find the mode.\nA: 4' })).toContain(':::exercise\nFind the mode.\n');
  });

  it('typesets maths written as plain text', () => {
    expect(tabTextbookBody(qa)).toContain(String.raw`$$\text{Mean} = \frac{30}{3} = 10$$`);
  });

  it('keeps a highlight made in an answer', () => {
    const text = tabTextbookBody(qa).replace('The middle value', '==The middle value==');
    expect(tabBodyFromTextbook(qa, text)).toContain('A: ==The middle value== is 4.');
  });

  it('saves nothing when the text no longer reads as exercises', () => {
    expect(tabBodyFromTextbook(qa, 'Just a paragraph')).toBeNull();
  });

  it('leaves other tabs as they are', () => {
    const formulas = { kind: 'custom' as const, body: '## Mean\n$$\\bar x = \\frac{\\sum x}{n}$$' };
    expect(tabTextbookBody(formulas)).toBe(formulas.body);
    expect(tabBodyFromTextbook(formulas, 'changed')).toBe('changed');
  });
});

import {
  handwritingParts,
  joinParts,
  lighterPage,
  PART_CHARS,
  PART_HEIGHT,
  PART_PAGES,
  partPages,
  simplifyPoints,
  unreadWords,
} from '@/lib/handwriting-ai';
import { emptyInk, lowestPoint, PAGE_HEIGHT, parseSheets, type Ink, type Stroke } from '@/lib/ink';

const pen = (p: number[]): Stroke => ({ c: '#1f2933', w: 5, p });
/** A page with one short line at height y (and the page as tall as it needs to be). */
const writtenAt = (y: number): Ink => ({ ...emptyInk(), height: Math.max(PAGE_HEIGHT, y + 100), strokes: [pen([100, y, 200, y])] });

describe('simplifyPoints', () => {
  it('keeps only the ends of a straight line, and the corners of a bent one', () => {
    expect(simplifyPoints([0, 0, 10, 0, 20, 0, 30, 0, 40, 0])).toEqual([0, 0, 40, 0]);
    expect(simplifyPoints([0, 0, 10, 0, 20, 0, 20, 10, 20, 20])).toEqual([0, 0, 20, 0, 20, 20]);
  });

  it('smooths out wobbles too small to see, but not the shape of a letter', () => {
    expect(simplifyPoints([0, 0, 10, 0.5, 20, -0.5, 30, 0])).toEqual([0, 0, 30, 0]);
    expect(simplifyPoints([0, 0, 10, 6, 20, 0])).toEqual([0, 0, 10, 6, 20, 0]);
  });

  it('leaves dots and two-point lines as they are', () => {
    expect(simplifyPoints([5, 5])).toEqual([5, 5]);
    expect(simplifyPoints([0, 0, 1, 1])).toEqual([0, 0, 1, 1]);
  });
});

describe('lighterPage', () => {
  it('drops pen pressure and needless points, keeping colour, width, highlighter and paper', () => {
    const ink: Ink = {
      v: 1,
      paper: 'grid',
      height: 2000,
      strokes: [
        { c: '#d64545', w: 3.5, p: [0, 0, 10.4, 0, 20, 0], f: [40, 50, 60] },
        { c: '#f5d90a', w: 22, h: 1, p: [0, 50, 100, 50] },
      ],
    };
    expect(lighterPage(ink)).toEqual({
      v: 1,
      paper: 'grid',
      height: 2000,
      strokes: [
        { c: '#d64545', w: 3.5, p: [0, 0, 20, 0] },
        { c: '#f5d90a', w: 22, h: 1, p: [0, 50, 100, 50] },
      ],
    });
  });
});

describe('handwritingParts', () => {
  it('has nothing to send for a note with nothing written', () => {
    expect(handwritingParts([emptyInk(), emptyInk()])).toEqual([]);
  });

  it('sends a short note in one go', () => {
    const parts = handwritingParts([writtenAt(100), writtenAt(200)]);
    expect(parts.map(({ firstPage, pages }) => ({ firstPage, pages }))).toEqual([{ firstPage: 1, pages: 2 }]);
    expect(parseSheets(parts[0].ink)).toEqual([lighterPage(writtenAt(100)), lighterPage(writtenAt(200))]);
  });

  it(`sends at most ${PART_PAGES} pages at a time, numbered as in the note`, () => {
    const parts = handwritingParts(Array.from({ length: 6 }, (_, i) => writtenAt(100 + i)));
    expect(parts.map(({ firstPage, pages }) => ({ firstPage, pages }))).toEqual([
      { firstPage: 1, pages: 4 },
      { firstPage: 5, pages: 2 },
    ]);
    expect(partPages(parts[0])).toBe('pages 1–4');
    expect(partPages({ ...parts[1], pages: 1 })).toBe('page 5');
  });

  it('starts a new part when the writing gets long, and sends a very long page on its own', () => {
    const long = writtenAt(PART_HEIGHT + 500);
    const parts = handwritingParts([writtenAt(2000), writtenAt(2000), writtenAt(2000), long, writtenAt(100)]);
    expect(parts.map(({ firstPage, pages }) => ({ firstPage, pages }))).toEqual([
      { firstPage: 1, pages: 2 },
      { firstPage: 3, pages: 1 },
      { firstPage: 4, pages: 1 },
      { firstPage: 5, pages: 1 },
    ]);
    expect(lowestPoint(long)).toBeGreaterThan(PART_HEIGHT);
  });

  it('keeps blank pages in their place, but never sends a part with only blank pages', () => {
    const parts = handwritingParts([emptyInk(), writtenAt(100), emptyInk(), emptyInk(), emptyInk(), emptyInk()]);
    expect(parts.map(({ firstPage, pages }) => ({ firstPage, pages }))).toEqual([{ firstPage: 1, pages: 4 }]);
    expect(parseSheets(parts[0].ink).map((page) => page.strokes.length)).toEqual([0, 1, 0, 0]);
  });

  it('keeps each part under the size the server takes', () => {
    // Pages of dense writing: many little "v" shapes, which can't be made lighter.
    const dense = (count: number): Ink => ({
      ...emptyInk(),
      strokes: Array.from({ length: count }, (_, i) => pen([100 + (i % 700), 100 + (i % 1200), 105 + (i % 700), 110 + (i % 1200), 110 + (i % 700), 100 + (i % 1200)])),
    });
    // Each over half of what one request takes, so no two go together; a lighter one can join one.
    const parts = handwritingParts([dense(10_000), dense(10_000), dense(10_000), dense(100)]);
    for (const part of parts) expect(part.ink.length).toBeLessThanOrEqual(PART_CHARS);
    expect(parts[0].ink.length).toBeGreaterThan(PART_CHARS / 2);
    expect(parts.map(({ firstPage, pages }) => ({ firstPage, pages }))).toEqual([
      { firstPage: 1, pages: 1 },
      { firstPage: 2, pages: 1 },
      { firstPage: 3, pages: 2 },
    ]);
  });
});

describe('joinParts', () => {
  it('puts the parts together, without the note’s title at the top', () => {
    expect(joinParts(['## Leaf\n\n- Stomata  \n', '', '  - Veins'], 'Leaf')).toBe('- Stomata\n\n- Veins');
    expect(joinParts(['## Parts\n- Stomata'], 'Leaf')).toBe('## Parts\n- Stomata');
  });

  it('counts the words the AI couldn’t read', () => {
    expect(unreadWords('The [?] makes [?] in light')).toBe(2);
    expect(unreadWords('All clear')).toBe(0);
  });
});

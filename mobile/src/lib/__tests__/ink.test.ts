import {
  clampMove,
  emptyInk,
  moveStrokes,
  pointInPolygon,
  strokeAt,
  strokesBounds,
  strokesInLasso,
  hexToHsl,
  hslToHex,
  parseHexColor,
  inkToSvg,
  isBlankInk,
  lowestPoint,
  MAX_SHEETS,
  PAGE_HEIGHT,
  parseInk,
  parseSheets,
  serializeInk,
  serializeSheets,
  strokeHit,
  strokePath,
  type Ink,
  inkPreviews,
  eraseAt,
  eraseFromStroke,
  straightened,
  itemsBounds,
  moveTexts,
  textAt,
  textBounds,
  textMovedBy,
  textPlacement,
  textsInLasso,
  textWrapWidth,
  TEXT_LINE_HEIGHT,
  TEXT_PAD,
  TEXT_SIZES,
  withTexts,
  xmlText,
  type InkText,
  opacityField,
  penKindField,
  penPath,
  strokeOpacity,
} from '@/lib/ink';

const page = (strokes: Ink['strokes'], extra: Partial<Ink> = {}): Ink => ({ ...emptyInk(), strokes, ...extra });

describe('parseInk', () => {
  it('reads back what was saved', () => {
    const ink = page([{ c: '#1f3f8f', w: 5, p: [10, 20, 30, 40] }, { c: '#f5d90a', w: 28, h: 1, p: [1, 2] }], {
      paper: 'grid',
      height: 2114,
    });
    expect(parseInk(serializeInk(ink))).toEqual(ink);
  });

  it('gives an empty page for text or broken data', () => {
    expect(parseInk('Some typed notes')).toEqual(emptyInk());
    expect(parseInk('')).toEqual(emptyInk());
    expect(parseInk('null')).toEqual(emptyInk());
  });

  it('drops bad lines and fixes bad values', () => {
    const ink = parseInk(
      JSON.stringify({
        paper: 'wallpaper',
        height: 99,
        strokes: [
          { c: 'javascript:alert(1)', w: 5, p: [1, 2, 3, 4] },
          { c: '#000000', w: 5, p: [1, 2, 3] }, // an x without a y
          { c: '#000000', w: -1, p: ['a', 'b'] },
          'nonsense',
        ],
      }),
    );
    expect(ink.paper).toBe('lined');
    expect(ink.height).toBe(PAGE_HEIGHT);
    expect(ink.strokes).toEqual([{ c: '#1f2933', w: 5, p: [1, 2, 3, 4] }]);
  });

  it('knows a page with nothing on it', () => {
    expect(isBlankInk(serializeInk(emptyInk()))).toBe(true);
    expect(isBlankInk(serializeInk(page([{ c: '#000000', w: 5, p: [1, 1] }])))).toBe(false);
  });
});

describe('strokeHit', () => {
  const line = { c: '#000000', w: 4, p: [0, 0, 100, 0] };
  it('touches a line the eraser passes over, not one it misses', () => {
    expect(strokeHit(line, 50, 8, 10)).toBe(true);
    expect(strokeHit(line, 50, 30, 10)).toBe(false);
    expect(strokeHit(line, 120, 0, 10)).toBe(false);
  });
  it('touches a dot', () => {
    expect(strokeHit({ c: '#000000', w: 4, p: [5, 5] }, 8, 8, 5)).toBe(true);
  });
});

describe('drawing', () => {
  it('makes a smooth path through the points', () => {
    expect(strokePath([0, 0])).toBe('M0 0l0.1 0');
    expect(strokePath([0, 0, 10, 10])).toBe('M0 0L10 10');
    expect(strokePath([0, 0, 10, 0, 20, 10])).toBe('M0 0Q10 0 15 5L20 10');
  });

  it('draws highlighter under the ink, on the chosen paper', () => {
    const svg = inkToSvg(
      page([
        { c: '#1f2933', w: 5, p: [0, 0, 10, 10] },
        { c: '#f5d90a', w: 28, h: 1, p: [0, 5, 50, 5] },
      ]),
    );
    expect(svg.indexOf('#f5d90a')).toBeLessThan(svg.indexOf('#1f2933'));
    expect(svg).toContain('stroke-opacity="0.35"');
    expect(svg).toContain(`viewBox="0 0 1000 ${PAGE_HEIGHT}"`);
  });

  it('finds the lowest writing, so a page is never trimmed above it', () => {
    expect(lowestPoint(page([{ c: '#000000', w: 10, p: [0, 100, 0, 1800] }]))).toBe(1805);
  });
});

describe('more than one page', () => {
  const one = page([{ c: '#1f2933', w: 5, p: [1, 2] }]);
  const two = page([{ c: '#d64545', w: 5, p: [3, 4] }], { paper: 'grid' });

  it('saves one page as a plain drawing, so older versions of the app still read it', () => {
    expect(JSON.parse(serializeSheets([one]))).toEqual(one);
    expect(parseSheets(serializeSheets([one]))).toEqual([one]);
  });

  it('saves and reads back several pages in order', () => {
    expect(parseSheets(serializeSheets([one, emptyInk(), two]))).toEqual([one, emptyInk(), two]);
    expect(parseInk(serializeSheets([one, two]))).toEqual(one);
  });

  it('always has at least one page, and no more than the most allowed', () => {
    expect(parseSheets('')).toEqual([emptyInk()]);
    expect(parseSheets(JSON.stringify({ v: 2, sheets: [] }))).toEqual([emptyInk()]);
    expect(parseSheets(JSON.stringify({ v: 2, sheets: Array(30).fill(one) }))).toHaveLength(MAX_SHEETS);
  });

  it('counts writing on any page', () => {
    expect(isBlankInk(serializeSheets([emptyInk(), two]))).toBe(false);
    expect(isBlankInk(serializeSheets([emptyInk(), emptyInk()]))).toBe(true);
  });
});

describe('dotted paper', () => {
  it('is kept when saved and read back, and drawn as dots', () => {
    const ink = emptyInk('dotted');
    expect(parseInk(serializeInk(ink)).paper).toBe('dotted');
    const svg = inkToSvg(ink);
    expect(svg).toContain('M40 40h0');
    expect(svg).toContain('stroke-linecap="round"');
  });
});

describe('custom colours', () => {
  it('reads typed colour codes', () => {
    expect(parseHexColor('#1F3F8F')).toBe('#1f3f8f');
    expect(parseHexColor('abc')).toBe('#aabbcc');
    expect(parseHexColor(' #fff ')).toBe('#ffffff');
    expect(parseHexColor('#12345')).toBeNull();
    expect(parseHexColor('red')).toBeNull();
  });

  it('turns hue, saturation and lightness into a colour code and back', () => {
    expect(hslToHex(0, 100, 50)).toBe('#ff0000');
    expect(hslToHex(120, 100, 25)).toBe('#008000');
    expect(hslToHex(0, 0, 100)).toBe('#ffffff');
    expect(hexToHsl('#ff0000')).toEqual({ h: 0, s: 100, l: 50 });
    expect(hexToHsl('#808080')).toEqual({ h: 0, s: 0, l: 50 });
    for (const hex of ['#1f3f8f', '#d64545', '#2e9d4f', '#f5d90a']) {
      const { h, s, l } = hexToHsl(hex);
      const back = parseInt(hslToHex(h, s, l).slice(1), 16);
      const want = parseInt(hex.slice(1), 16);
      for (const shift of [16, 8, 0]) {
        expect(Math.abs(((back >> shift) & 255) - ((want >> shift) & 255))).toBeLessThanOrEqual(3);
      }
    }
  });
});

describe('selecting', () => {
  const ink = page([
    { c: '#1f2933', w: 5, p: [20, 20, 60, 60] },
    { c: '#f5d90a', w: 28, h: 1, p: [400, 400, 440, 400] },
    { c: '#d64545', w: 5, p: [50, 50, 300, 300, 500, 500] },
  ]);

  it('finds the lines mostly inside a loop', () => {
    const square = [0, 0, 100, 0, 100, 100, 0, 100];
    expect(pointInPolygon(50, 50, square)).toBe(true);
    expect(pointInPolygon(150, 50, square)).toBe(false);
    // The third line starts inside but is mostly outside, so it isn't picked.
    expect(strokesInLasso(ink, square)).toEqual([0]);
    expect(strokesInLasso(ink, [0, 0, 10, 10])).toEqual([]);
  });

  it('finds the line under a tap, ink before highlighter', () => {
    expect(strokeAt(ink, 430, 400, 10)).toBe(1);
    expect(strokeAt(ink, 900, 900, 10)).toBe(-1);
    const crossing = page([
      { c: '#f5d90a', w: 28, h: 1, p: [0, 10, 100, 10] },
      { c: '#1f2933', w: 5, p: [50, 0, 50, 20] },
    ]);
    expect(strokeAt(crossing, 50, 10, 5)).toBe(1);
  });

  it('moves lines, keeping them on the page', () => {
    const bounds = strokesBounds([ink.strokes[0]])!;
    expect(bounds).toEqual({ left: 20, top: 20, right: 60, bottom: 60 });
    expect(clampMove(bounds, -50, 2000, PAGE_HEIGHT)).toEqual([-20, PAGE_HEIGHT - 60]);
    const moved = moveStrokes(ink, [0], 10, -5);
    expect(moved.strokes[0].p).toEqual([30, 15, 70, 55]);
    expect(moved.strokes[1]).toBe(ink.strokes[1]);
  });
});

describe('previews of handwriting shown in a note', () => {
  it('cuts each page off below its writing and leaves out blank pages', () => {
    const drawn = (y: number) => ({ ...emptyInk(), strokes: [{ c: '#1f2933', w: 10, p: [10, y, 50, y] }] });
    const previews = inkPreviews([drawn(20), emptyInk(), drawn(495)]);
    expect(previews.map((p) => p.ratio)).toEqual([1000 / 200, 1000 / 540]);
    expect(previews[0].uri).toMatch(/^data:image\/svg\+xml;base64,/);
  });
});

describe('pen pressure', () => {
  it('keeps a pressure for each point, and drops it when it does not fit the line', () => {
    const body = (f: unknown, h?: 1) => JSON.stringify({ v: 1, strokes: [{ c: '#000000', w: 5, p: [0, 0, 10, 10], f, h }] });
    expect(parseInk(body([30, 140])).strokes[0].f).toEqual([30, 100]);
    expect(parseInk(body([30])).strokes[0].f).toBeUndefined();
    expect(parseInk(body(['a', 3])).strokes[0].f).toBeUndefined();
    // The highlighter is always the same width.
    expect(parseInk(body([30, 40], 1)).strokes[0].f).toBeUndefined();
  });

  it('draws pen lines as filled outlines and highlighter lines as see-through strokes', () => {
    const svg = inkToSvg(
      page([
        { c: '#1f2933', w: 5, p: [10, 10, 60, 60, 120, 80], f: [20, 60, 90] },
        { c: '#f5d90a', w: 20, h: 1, p: [10, 100, 200, 100] },
      ]),
    );
    expect(svg).toMatch(/<path d="M[^"]+Z" fill="#1f2933"\/>/);
    expect(svg).toContain('stroke="#f5d90a" stroke-width="20" stroke-opacity="0.35"');
  });
});

describe('pens and how solid lines are', () => {
  const body = (stroke: Record<string, unknown>) => JSON.stringify({ v: 1, strokes: [{ c: '#000000', w: 5, p: [0, 0, 10, 10], ...stroke }] });

  it('keeps the ballpoint and pencil, and leaves the fountain pen (every older line) without a kind', () => {
    expect(parseInk(body({ k: 'ball' })).strokes[0].k).toBe('ball');
    expect(parseInk(body({ k: 'pencil' })).strokes[0].k).toBe('pencil');
    expect(parseInk(body({ k: 'crayon' })).strokes[0]).not.toHaveProperty('k');
    // The highlighter has no pen kind.
    expect(parseInk(body({ k: 'ball', h: 1 })).strokes[0]).not.toHaveProperty('k');
    expect(penKindField('fountain')).toEqual({});
    expect(penKindField('pencil')).toEqual({ k: 'pencil' });
  });

  it('keeps how solid a line is, within limits, and leaves it out when fully solid', () => {
    expect(parseInk(body({ o: 0.456 })).strokes[0].o).toBe(0.46);
    expect(parseInk(body({ o: 0.01 })).strokes[0].o).toBe(0.1);
    expect(parseInk(body({ o: 1 })).strokes[0]).not.toHaveProperty('o');
    expect(parseInk(body({ o: 'half' })).strokes[0]).not.toHaveProperty('o');
    expect(opacityField(1)).toEqual({});
    expect(opacityField(0.5)).toEqual({ o: 0.5 });
  });

  it('draws the pencil and less solid lines see-through, the highlighter more so', () => {
    expect(strokeOpacity({})).toBe(1);
    expect(strokeOpacity({ k: 'pencil' })).toBeCloseTo(0.82);
    expect(strokeOpacity({ o: 0.5 })).toBe(0.5);
    expect(strokeOpacity({ h: 1, o: 0.5 })).toBeCloseTo(0.175);
    const svg = inkToSvg(
      page([
        { c: '#1f2933', w: 5, p: [10, 10, 60, 60], k: 'pencil' },
        { c: '#d64545', w: 5, p: [10, 10, 60, 60], o: 0.5 },
        { c: '#f5d90a', w: 20, h: 1, p: [10, 100, 200, 100], o: 0.5 },
      ]),
    );
    expect(svg).toMatch(/fill="#1f2933" fill-opacity="0.82"\/>/);
    expect(svg).toMatch(/fill="#d64545" fill-opacity="0.5"\/>/);
    expect(svg).toContain('stroke-opacity="0.175"');
  });

  it('gives each pen its own shape: a ballpoint keeps one width where a fountain pen thins', () => {
    const p = [0, 0, 40, 5, 120, 10, 300, 15, 320, 18];
    const fountain = penPath({ c: '#000000', w: 8, p });
    const ball = penPath({ c: '#000000', w: 8, p, k: 'ball' });
    expect(ball).not.toEqual(fountain);
    expect(penPath({ c: '#000000', w: 8, p, k: 'pencil' })).not.toEqual(fountain);
  });
});

describe('erasing part of a line', () => {
  const line = { c: '#1f2933', w: 4, p: [0, 0, 100, 0, 200, 0], f: [10, 50, 90] };

  it('cuts a line in two where the eraser crosses it', () => {
    const pieces = eraseFromStroke(line, 100, 0, 10)!;
    expect(pieces).toHaveLength(2);
    expect(pieces[0].p).toEqual([0, 0, 88, 0]);
    expect(pieces[1].p).toEqual([112, 0, 200, 0]);
    // Pressure is kept along the line.
    expect(pieces[0].f).toEqual([10, 45]);
    expect(pieces[1].f).toEqual([55, 90]);
  });

  it('leaves lines the eraser misses alone, and rubs out what is all under it', () => {
    expect(eraseFromStroke(line, 100, 50, 10)).toBeNull();
    expect(eraseFromStroke({ c: '#000000', w: 4, p: [5, 5] }, 6, 6, 10)).toEqual([]);
    expect(eraseFromStroke({ c: '#000000', w: 4, p: [0, 0, 4, 0] }, 2, 0, 10)).toEqual([]);
  });

  it('trims the end of a line', () => {
    expect(eraseFromStroke({ c: '#000000', w: 4, p: [0, 0, 100, 0] }, 100, 0, 10)!.map((s) => s.p)).toEqual([[0, 0, 88, 0]]);
  });

  it('rubs out whole lines, or only parts of them, and gives the same page when nothing changed', () => {
    const ink = page([line, { c: '#d64545', w: 4, p: [0, 300, 200, 300] }]);
    expect(eraseAt(ink, 100, 0, 10, true).strokes).toEqual([ink.strokes[1]]);
    const partly = eraseAt(ink, 100, 0, 10, false);
    expect(partly.strokes).toHaveLength(3);
    expect(partly.strokes[2]).toBe(ink.strokes[1]);
    expect(eraseAt(ink, 500, 500, 10, false)).toBe(ink);
  });
});

describe('straightened', () => {
  it('turns a nearly straight line into a straight one', () => {
    expect(straightened([0, 0, 50, 4, 100, -3, 200, 2])).toEqual([0, 0, 200, 2]);
  });

  it('leaves curves and short marks', () => {
    expect(straightened([0, 0, 50, 60, 100, 0])).toBeNull();
    expect(straightened([0, 0, 10, 0])).toBeNull();
  });
});

describe('typed text', () => {
  const typed = (extra: Partial<InkText> = {}): InkText => ({
    x: 120,
    y: 74,
    w: 300,
    s: 42,
    c: '#1f3f8f',
    t: 'Photosynthesis makes glucose',
    l: ['Photosynthesis makes', 'glucose'],
    ...extra,
  });

  it('is read back as it was saved, and left out of pages without any', () => {
    const ink: Ink = { ...page([{ c: '#000000', w: 5, p: [1, 2, 3, 4] }]), texts: [typed()] };
    expect(parseInk(serializeInk(ink))).toEqual(ink);
    expect(serializeInk(emptyInk())).not.toContain('texts');
    expect(parseInk(serializeInk(emptyInk()))).not.toHaveProperty('texts');
    expect(parseSheets(serializeSheets([ink, emptyInk()]))[0].texts).toEqual([typed()]);
  });

  it('drops broken or empty texts and fixes bad values', () => {
    const ink = parseInk(
      JSON.stringify({
        strokes: [],
        texts: [
          { x: 10, y: 20, t: '   ' },
          { x: 'left', y: 20, t: 'no place' },
          { x: 10, y: 20, t: 42 },
          'nonsense',
          { x: -50, y: 99999, w: -1, s: 9000, c: 'red', t: 'Kept\nTwo lines' },
        ],
      }),
    );
    expect(ink.texts).toHaveLength(1);
    const [text] = ink.texts!;
    expect(text).toMatchObject({ x: 0, y: PAGE_HEIGHT, s: 42, c: '#1f2933', t: 'Kept\nTwo lines', l: ['Kept', 'Two lines'] });
    expect(text.w).toBeGreaterThan(0);
  });

  it('counts as something on the page, and as its lowest point', () => {
    const ink: Ink = { ...emptyInk(), texts: [typed({ y: 500, s: 42, l: ['one', 'two'] })] };
    expect(isBlankInk(serializeInk(ink))).toBe(false);
    expect(lowestPoint(ink)).toBe(500 + 2 * 42 * TEXT_LINE_HEIGHT);
    expect(inkPreviews([ink])).toHaveLength(1);
  });

  it('is drawn in the picture, a line at a time, safely', () => {
    const svg = inkToSvg({ ...emptyInk(), texts: [typed({ l: ['Tom & Jerry <3', 'He said "hi"\u0007'] })] });
    expect(svg).toContain('<text x="120" y="116">Tom &amp; Jerry &lt;3</text>');
    expect(svg).toContain(`y="${Math.round((74 + 42 + 42 * TEXT_LINE_HEIGHT) * 10) / 10}">He said &quot;hi&quot;</text>`);
    expect(svg).toContain('fill="#1f3f8f"');
    expect(svg).not.toContain('\u0007');
  });

  it('keeps emoji but leaves out characters a picture cannot have', () => {
    expect(xmlText('ok 👍')).toBe('ok 👍');
    expect(xmlText('a\ud800b\udc00c\u0000d')).toBe('abcd');
  });

  it('is found under a tap, and inside a loop drawn round it', () => {
    const ink: Ink = { ...emptyInk(), texts: [typed(), typed({ x: 600, y: 900 })] };
    expect(textAt(ink, 130, 80, 0)).toBe(0);
    expect(textAt(ink, 650, 910, 0)).toBe(1);
    expect(textAt(ink, 900, 300, 10)).toBe(-1);
    expect(textsInLasso(ink, [50, 50, 500, 50, 500, 300, 50, 300])).toEqual([0]);
  });

  it('moves with the selection, and makes the selection box bigger', () => {
    const ink: Ink = { ...emptyInk(), texts: [typed(), typed({ x: 600 })] };
    expect(moveTexts(ink, [1], 10, -4).texts![1]).toMatchObject({ x: 610, y: 70 });
    expect(moveTexts(ink, [1], 10, -4).texts![0]).toBe(ink.texts![0]);
    const box = itemsBounds([{ c: '#000000', w: 5, p: [0, 600, 40, 650] }], [typed()]);
    expect(box).toEqual({ left: 0, top: 74, right: 420, bottom: 650 });
    expect(textBounds(typed())).toEqual({ left: 120, top: 74, right: 420, bottom: 74 + 2 * 42 * TEXT_LINE_HEIGHT });
  });

  it('starts where the page was tapped, on lined paper sitting on a line', () => {
    // Lined paper's lines are at 112, 168, 224…: a tap between two goes on the lower one.
    // Lined paper: just right of the margin line, wherever the tap was, in the middle of the row tapped.
    expect(textPlacement(emptyInk('lined'), 600, 150, 42)).toEqual({ x: 96 + 12, y: 112 });
    expect(textPlacement(emptyInk('lined'), 20, 170, 42)).toEqual({ x: 96 + 12, y: 168 });
    // Above the first ruled line: the first row.
    expect(textPlacement(emptyInk('lined'), 200, 10, 42)).toEqual({ x: 96 + 12, y: 112 });
    // Bigger text is centred on the row, reaching past its lines.
    expect(textPlacement(emptyInk('lined'), 200, 250, 76).y).toBe(Math.round(224 + (56 - 76 * TEXT_LINE_HEIGHT) / 2));
    expect(textPlacement(emptyInk('plain'), 200, 300, 42)).toEqual({ x: 200, y: 272 });
    // Never against the edges.
    expect(textPlacement(emptyInk('plain'), 0, 300, 42).x).toBe(TEXT_PAD);
    expect(textPlacement(emptyInk('plain'), 990, 300, 42).x).toBe(1000 - TEXT_PAD - 160);
    expect(textPlacement(emptyInk('plain'), 200, 99999, 42).y).toBe(Math.round(PAGE_HEIGHT - 42 * TEXT_LINE_HEIGHT));
    expect(textWrapWidth(200)).toBe(1000 - TEXT_PAD - 200);
  });

  it('is dragged anywhere on the page, keeping room to type before the right edge', () => {
    expect(textMovedBy({ x: 200, y: 300, s: 42 }, 50.4, -20.6, PAGE_HEIGHT)).toEqual({ x: 250, y: 279 });
    // Not off the left or the top, and the box keeps its narrowest width before the right edge.
    expect(textMovedBy({ x: 200, y: 300, s: 42 }, -900, -900, PAGE_HEIGHT)).toEqual({ x: 0, y: 0 });
    expect(textMovedBy({ x: 200, y: 300, s: 42 }, 900, 0, PAGE_HEIGHT).x).toBe(1000 - TEXT_PAD - 160);
    // Its first line stays on the page.
    expect(textMovedBy({ x: 200, y: 300, s: 42 }, 0, 99999, PAGE_HEIGHT).y).toBe(Math.round(PAGE_HEIGHT - 42 * TEXT_LINE_HEIGHT));
  });

  it('medium text lines up with lined paper', () => {
    expect(TEXT_SIZES[1] * TEXT_LINE_HEIGHT).toBe(56);
  });

  it('is left out of the page when the last one goes', () => {
    const ink: Ink = { ...emptyInk(), texts: [typed()] };
    expect(withTexts(ink, [])).not.toHaveProperty('texts');
    expect(withTexts(emptyInk(), [typed()]).texts).toEqual([typed()]);
  });
});

describe('lines and shapes made on the native page (Android)', () => {
  const shape = { k: 'rectangle', g: 'g1', p: 0, b: [10, 10, 90, 60], r: 0.25, f: '#4d2563eb' };
  const body = (stroke: Record<string, unknown>) =>
    JSON.stringify({ v: 1, strokes: [{ c: '#000000', w: 5, p: [10, 10, 90, 10, 90, 60, 10, 60], ...stroke }] });

  it('keeps when each point was drawn, one time a point, and drops times that do not fit the line', () => {
    expect(parseInk(body({ t: [0, 16.4, 33, 50] })).strokes[0].t).toEqual([0, 16, 33, 50]);
    expect(parseInk(body({ t: [0, 16] })).strokes[0]).not.toHaveProperty('t');
    expect(parseInk(body({ t: [0, 'a', 2, 3] })).strokes[0]).not.toHaveProperty('t');
    expect(parseInk(body({ t: [0, 16, 33, 50], h: 1 })).strokes[0]).not.toHaveProperty('t');
  });

  it('keeps a shape, its fill and corners, and drops a shape it cannot read', () => {
    expect(parseInk(body({ sh: shape })).strokes[0].sh).toEqual(shape);
    expect(parseInk(body({ sh: { ...shape, f: 'blue', r: 4 } })).strokes[0].sh).toEqual({ k: 'rectangle', g: 'g1', p: 0, b: [10, 10, 90, 60], r: 1 });
    expect(parseInk(body({ sh: { ...shape, b: [1, 2, 3] } })).strokes[0]).not.toHaveProperty('sh');
    expect(parseInk(body({ sh: { ...shape, k: '' } })).strokes[0]).not.toHaveProperty('sh');
    // The highlighter makes no shapes.
    expect(parseInk(body({ sh: shape, h: 1 })).strokes[0]).not.toHaveProperty('sh');
  });

  it('keeps that a typed text is formatted', () => {
    const text = { x: 10, y: 20, w: 0, s: 24, c: '#1f2933', t: '**Cells**', l: ['Cells'], m: 1 };
    expect(parseInk(JSON.stringify({ v: 1, strokes: [], texts: [text] })).texts?.[0]).toMatchObject({ t: '**Cells**', m: 1 });
  });

  it('draws a filled shape’s inside under its line, as see-through as its fill', () => {
    const svg = inkToSvg(page([{ c: '#000000', w: 5, p: [10, 10, 90, 10, 90, 60, 10, 60], sh: shape as never }]));
    expect(svg).toContain('<path d="M10 10L90 10L90 60L10 60Z" fill="#2563eb" fill-opacity="0.302"/>');
    expect(inkToSvg(page([{ c: '#000000', w: 5, p: [10, 10, 90, 10, 90, 60], sh: { ...shape, f: undefined } as never }]))).not.toContain(
      'fill="#2563eb"',
    );
  });

  it('moves a shape’s box with it, and erasing part of a shape leaves plain lines', () => {
    const line = { c: '#000000', w: 4, p: [0, 0, 100, 0, 200, 0], t: [0, 10, 20], sh: { ...shape, b: [0, 0, 200, 0] as [number, number, number, number] } };
    expect(moveStrokes(page([line]), [0], 5, 7).strokes[0].sh?.b).toEqual([5, 7, 205, 7]);
    for (const piece of eraseFromStroke(line, 100, 0, 10)!) {
      expect(piece).not.toHaveProperty('t');
      expect(piece).not.toHaveProperty('sh');
    }
  });
});

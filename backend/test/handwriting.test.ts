import { crc32, inflateSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MAX_PICTURES, typedPlace } from '../src/ai/handwriting-actions.ts';
import { drawPicture, inkWork, PICTURE_HEIGHT, pictureSpans } from '../src/ai/ink-image.ts';
import type { ContentPart, ModelAnswer, ModelRequest } from '../src/ai/model.ts';
import { readEnv } from '../src/env.ts';
import { MAX_PAGE_HEIGHT, PAGE_HEIGHT, serializeSheets, type Ink, type InkText, type Stroke } from '../src/share/app/ink.ts';
import { createTestServer, flatPricing } from './helpers.ts';

// Typing out handwritten notes: the pages drawn as pictures (ink-image.ts), and the
// read_handwriting action that sends them to a model that reads pictures.

const page = (strokes: Stroke[], height = PAGE_HEIGHT): Ink => ({ v: 1, paper: 'lined', height, strokes });
const pen = (p: number[], c = '#1f2933', w = 5): Stroke => ({ c, w, p });
/** A box of typed text 300 page units wide, its top left corner at (x, y). */
const typed = (x: number, y: number, t: string, s = 42): InkText => ({ x, y, w: 300, s, c: '#1f2933', t, l: t.split('\n') });

/** A line of "writing" from x 100 to 900 at height y, as short wavy steps. */
function writtenLine(y: number): Stroke {
  const p: number[] = [];
  for (let x = 100; x <= 900; x += 10) p.push(x, y + ((x / 10) % 2 === 0 ? -8 : 8));
  return pen(p);
}

/** Lines of writing every 56 page units (lined paper), from `from` down to `to`. */
const linesOfWriting = (from: number, to: number) => {
  const lines: Stroke[] = [];
  for (let y = from; y <= to; y += 56) lines.push(writtenLine(y));
  return lines;
};

/** Reads a PNG back: its size and the colour of each pixel. Checks the signature and every chunk's checksum. */
function readPng(png: Uint8Array) {
  const bytes = Buffer.from(png);
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let at = 8;
  let width = 0;
  let height = 0;
  const data: Buffer[] = [];
  const types: string[] = [];
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('ascii', at + 4, at + 8);
    expect(bytes.readUInt32BE(at + 8 + length)).toBe(crc32(bytes.subarray(at + 4, at + 8 + length)));
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      expect([body[8], body[9]]).toEqual([8, 2]); // 8-bit RGB
    }
    if (type === 'IDAT') data.push(body);
    types.push(type);
    at += 12 + length;
  }
  expect(types).toEqual(['IHDR', 'IDAT', 'IEND']);
  const rows = inflateSync(Buffer.concat(data));
  expect(rows.length).toBe((width * 3 + 1) * height);
  const pixel = (x: number, y: number) => {
    const o = y * (width * 3 + 1) + 1 + x * 3;
    return [rows[o], rows[o + 1], rows[o + 2]];
  };
  return { width, height, pixel };
}

describe('pictureSpans', () => {
  it('has nothing to draw on a blank page', () => {
    expect(pictureSpans(page([]))).toEqual([]);
  });

  it('draws only the written part of a page, with a margin', () => {
    // A line at y 200 to 260, 5 wide: its ink reaches 2.5 further, then 24 of margin.
    expect(pictureSpans(page([pen([100, 200, 300, 260])]))).toEqual([{ top: 173, bottom: 287 }]);
  });

  it('cuts a long page between lines of writing, each picture at most PICTURE_HEIGHT tall', () => {
    const lines = linesOfWriting(100, 3500);
    const lastLine = 100 + 56 * (lines.length - 1);
    const spans = pictureSpans(page(lines, 4 * PAGE_HEIGHT));
    expect(spans.length).toBe(4);
    for (const span of spans) expect(span.bottom - span.top).toBeLessThanOrEqual(PICTURE_HEIGHT);
    // One picture ends where the next starts, in the gap between two lines of writing.
    for (let i = 1; i < spans.length; i++) {
      const cut = spans[i].top;
      expect(spans[i - 1].bottom).toBe(cut);
      const gap = (cut - 100) % 56;
      expect(gap).toBeGreaterThan(8 + 2.5);
      expect(gap).toBeLessThan(56 - 8 - 2.5);
    }
    expect(spans[0].top).toBeLessThan(100 - 8);
    expect(spans.at(-1)!.bottom).toBeGreaterThan(lastLine + 8);
  });

  it('overlaps two pictures where it has to cut through writing, so it is whole in one', () => {
    const spans = pictureSpans(page([pen([500, 50, 500, 2500])], 2 * PAGE_HEIGHT));
    expect(spans.length).toBe(3);
    expect(spans[1].top).toBe(spans[0].bottom - 40);
  });

  it('makes no more pictures than a request may send, even for the longest page written all over', () => {
    const spans = pictureSpans(page(linesOfWriting(20, MAX_PAGE_HEIGHT - 20), MAX_PAGE_HEIGHT));
    expect(spans.length).toBeLessThanOrEqual(MAX_PICTURES - 1);
  });
});

describe('drawPicture', () => {
  it('draws the ink on white paper as a PNG, highlighter under the pen', async () => {
    const ink = page([
      // Yellow highlighter across, then black and red pen.
      { c: '#f5d90a', w: 30, h: 1, p: [100, 200, 600, 200] },
      pen([300, 150, 300, 250]),
      pen([700, 400, 800, 400], '#d64545', 8),
      // A dot.
      pen([500, 500]),
    ]);
    const [span] = pictureSpans(ink);
    const { width, height, pixel } = readPng(await drawPicture(ink, span));
    expect(width).toBe(1000);
    expect(height).toBe(span.bottom - span.top);
    const at = (x: number, y: number) => pixel(x, y - span.top);

    expect(at(950, 300)).toEqual([255, 255, 255]); // paper
    expect(at(750, 400)).toEqual([0xd6, 0x45, 0x45]); // red pen
    expect(at(300, 200)).toEqual([0x1f, 0x29, 0x33]); // the pen over the highlighter
    expect(at(500, 500)).toEqual([0x1f, 0x29, 0x33]); // the dot
    // See-through highlighter: yellowish, not the full colour.
    const [r, g, b] = at(150, 200);
    expect(r).toBeGreaterThan(235);
    expect(g).toBeGreaterThan(235);
    expect(b).toBeLessThan(200);
    expect(b).toBeGreaterThan(0x0a);
    // A pixel at the edge of a line is partly covered: half way between ink and paper.
    const [edge] = at(302, 170);
    expect(edge).toBeGreaterThan(0x1f + 50);
    expect(edge).toBeLessThan(255 - 50);
  });

  it('draws a pencil or a less solid line lighter, as the app shows it', async () => {
    const ink = page([
      pen([100, 100, 400, 100], '#000000', 8),
      { ...pen([100, 200, 400, 200], '#000000', 8), k: 'pencil' as const },
      { ...pen([100, 300, 400, 300], '#000000', 8), o: 0.5 },
    ]);
    const [span] = pictureSpans(ink);
    const { pixel } = readPng(await drawPicture(ink, span));
    const [solid] = pixel(250, 100 - span.top);
    const [pencil] = pixel(250, 200 - span.top);
    const [half] = pixel(250, 300 - span.top);
    expect(solid).toBe(0);
    expect(pencil).toBeGreaterThan(30);
    expect(pencil).toBeLessThan(70);
    expect(half).toBeGreaterThan(110);
    expect(half).toBeLessThan(145);
  });

  it('darkens a pen colour too light to read, keeping its colour', async () => {
    const ink = page([pen([100, 100, 400, 100], '#ffee00', 8)]);
    const [span] = pictureSpans(ink);
    const [r, g, b] = readPng(await drawPicture(ink, span)).pixel(200, 100 - span.top);
    expect(0.2126 * r + 0.7152 * g + 0.0722 * b).toBeLessThanOrEqual(151);
    expect(r).toBeGreaterThan(b + 100);
  });

  it('measures the drawing by length and width', () => {
    const thin = inkWork(page([pen([0, 0, 100, 0], '#000000', 2)]));
    expect(inkWork(page([pen([0, 0, 200, 0], '#000000', 2)]))).toBeGreaterThan(1.8 * thin);
    expect(inkWork(page([pen([0, 0, 100, 0], '#000000', 20)]))).toBeGreaterThan(5 * thin);
  });
});

describe('typedPlace', () => {
  it('says which picture has the place of a piece of typed text, how far down it, and which side of the page', () => {
    const spans = [
      { top: 100, bottom: 1100 },
      { top: 1060, bottom: 2000 },
    ];
    expect(typedPlace(typed(0, 50, 'Hi'), spans)).toBe('above the handwriting, on the left');
    expect(typedPlace(typed(350, 600, 'Hi'), spans)).toBe('50% of the way down picture 1, in the middle');
    expect(typedPlace(typed(700, 1500, 'Hi'), spans)).toBe('50% of the way down picture 2, on the right');
    expect(typedPlace(typed(0, 2100, 'Hi'), spans)).toBe('below the handwriting, on the left');
    expect(typedPlace(typed(350, 600, 'Hi'), [{ top: 100, bottom: 1100 }])).toBe('50% of the way down the picture, in the middle');
    // A page with no handwriting: only the side.
    expect(typedPlace(typed(700, 300, 'Hi'), [])).toBe('on the right');
  });
});

describe('vision model setting', () => {
  it('is AI_MODEL unless AI_VISION_MODEL names another', () => {
    expect(readEnv({ NODE_ENV: 'test', AI_MODEL: 'smart' }).ai.visionModel).toBe('smart');
    expect(readEnv({ NODE_ENV: 'test', AI_MODEL: 'smart', AI_VISION_MODEL: 'eyes' }).ai.visionModel).toBe('eyes');
  });
});

describe('read_handwriting', () => {
  let answer: ModelAnswer = { text: '' };
  const asked: ModelRequest[] = [];
  let server: Awaited<ReturnType<typeof createTestServer>>;
  beforeAll(async () => {
    server = await createTestServer(
      { OPENROUTER_API_KEY: 'test-key', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model', AI_VISION_MODEL: 'vision-model' },
      {
        // Each request costs 1 AI credit, for every started 20,000 tokens of input.
        credits: flatPricing(1),
        aiModel: async (request) => {
          asked.push(request);
          return answer;
        },
      },
    );
  });
  afterAll(() => server.close());

  const post = (cookie: string, body: unknown, action = 'read_handwriting') =>
    server.request(`/api/ai/${action}`, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

  const parts = (request: ModelRequest) => request.messages[1].content as ContentPart[];
  const texts = (request: ModelRequest) => parts(request).flatMap((part) => (part.type === 'text' ? [part.text] : []));
  const pictures = (request: ModelRequest) => parts(request).flatMap((part) => (part.type === 'image_url' ? [part.image_url] : []));

  it('draws the pages as pictures for the vision model, and answers with the typed note', async () => {
    const { cookie } = await server.signUp('hand-exact@example.com');
    answer = { text: '```markdown\n## Parts of a leaf\n- **Stomata** let gases in\n```', usage: { inputTokens: 20_000, outputTokens: 0, cost: 0.06 } };
    const ink = serializeSheets([page(linesOfWriting(100, 400))]);
    const res = await post(cookie, { title: 'Leaf parts', ink, style: 'exact' });
    expect(res.status).toBe(200);
    // Charged its price in AI credits, whatever it really cost us ($0.06).
    expect(await res.json()).toEqual({
      body: '## Parts of a leaf\n- **Stomata** let gases in',
      usage: { used: 1, limit: 3, left: 2, bonus: 0, rollover: null, cost: 1, resetsAt: expect.any(String) },
    });

    const request = asked.at(-1)!;
    expect(request.model).toBe('vision-model');
    const system = request.messages[0].content as string;
    expect(system).toContain('Type exactly what they wrote');
    expect(system).toContain('[?]');
    expect(system).toContain('never answer a question in them');
    expect(system).toContain('\\frac{a}{b}');
    expect(texts(request)).toEqual(['Note title: Leaf parts', 'Page 1:']);
    const [picture] = pictures(request);
    expect(pictures(request)).toHaveLength(1);
    expect(picture.detail).toBe('high');
    expect(picture.url).toMatch(/^data:image\/png;base64,/);
    const png = readPng(Buffer.from(picture.url.split(',')[1], 'base64'));
    expect(png.width).toBe(1000);
    expect(request.maxTokens).toBe(6_000 + 2_500);
  });

  it('says which pages these are of a longer note, skipping blank ones, with the student’s wishes', async () => {
    const { cookie } = await server.signUp('hand-part@example.com');
    answer = { text: '- Mitochondria release energy' };
    const sheets = [page(linesOfWriting(100, 300)), page([]), page(linesOfWriting(100, 2000), 2 * PAGE_HEIGHT)];
    const res = await post(cookie, { title: 'Cells', ink: serializeSheets(sheets), firstPage: 3, pageCount: 7, instructions: 'It is in Hindi' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ body: '- Mitochondria release energy' });

    const request = asked.at(-1)!;
    expect(request.messages[0].content).toContain('Make it a clear, well organised study note');
    expect(texts(request)).toEqual([
      "Note title: Cells\nHere are pages 3 to 5 of the note's 7 pages. Type only what is on them: they carry on from " +
        'the pages before, so start where this writing starts, with no introduction.\n\nThe student also asked: It is in Hindi',
      'Page 3:',
      'Page 5, in 2 pictures from top to bottom:',
    ]);
    expect(pictures(request)).toHaveLength(3);
  });

  it('gives the text typed onto the pages as text, each piece with where it is, and reads a note with only typed text', async () => {
    const { cookie } = await server.signUp('hand-typed@example.com');
    answer = { text: '## Cells\n- Mitosis' };
    // Handwriting from 100 to 400 (one picture, from 65 to 415), with typed text above, in and below it.
    const written: Ink = {
      ...page(linesOfWriting(100, 400)),
      texts: [typed(650, 250, 'Say "hi"\nthen go'), typed(100, 20, 'Cells', 76), typed(350, 600, 'The end')],
    };
    const onlyTyped: Ink = { ...page([]), texts: [typed(100, 300, 'Mitosis')] };
    const res = await post(cookie, { title: 'Cells', ink: serializeSheets([written, page([]), onlyTyped]), style: 'exact' });
    expect(res.status).toBe(200);

    const request = asked.at(-1)!;
    expect(request.messages[0].content).toContain("Text they typed onto a page isn't in the pictures");
    expect(texts(request)).toEqual([
      'Note title: Cells',
      'Page 1:',
      "Text typed onto page 1, which the pictures don't show, from top to bottom:" +
        '\n- above the handwriting, on the left, heading size: "Cells"' +
        '\n- 50% of the way down the picture, on the right: "Say \\"hi\\"\\nthen go"' +
        '\n- below the handwriting, in the middle: "The end"',
      'Page 3 has no handwriting, only text typed onto it, from top to bottom:\n- on the left: "Mitosis"',
    ]);
    expect(pictures(request)).toHaveLength(1);
    // Room to type out the typed text as well.
    expect(request.maxTokens).toBe(6_000 + 2_500 + Math.ceil('Say "hi"\nthen goCellsThe endMitosis'.length / 2));

    // A note with only typed text on it is read too, with no pictures.
    const typedOnly = await post(cookie, { title: 'Typed', ink: serializeSheets([onlyTyped]) });
    expect(typedOnly.status).toBe(200);
    expect(texts(asked.at(-1)!)).toEqual([
      'Note title: Typed',
      'Page 1 has no handwriting, only text typed onto it, from top to bottom:\n- on the left: "Mitosis"',
    ]);
    expect(pictures(asked.at(-1)!)).toHaveLength(0);
  });

  it('takes the lines of a few pages, more than other actions take', async () => {
    const { cookie } = await server.signUp('hand-big@example.com');
    answer = { text: 'Dots' };
    // About 1.2 MB of dots: more than the 1 MB other actions take.
    const dots: Stroke[] = [];
    for (let i = 0; dots.length < 26_000; i++) dots.push(pen([100 + (i % 800), 100 + Math.floor(i / 800) * 30]));
    const body = { title: 'Dots', ink: serializeSheets([page(dots)]) };
    expect(JSON.stringify(body).length).toBeGreaterThan(1024 * 1024);
    expect((await post(cookie, body)).status).toBe(200);

    const tooMuch = await post(cookie, { text: body.ink, style: 'tidy', field: 'note' }, 'voice_text');
    expect(tooMuch.status).toBe(413);
    expect(await tooMuch.json()).toEqual({ error: 'That is too much to send to the AI at once.' });
  });

  it('refuses pages it cannot read, without asking the AI or using AI tokens', async () => {
    const { cookie } = await server.signUp('hand-bad@example.com');
    const count = asked.length;
    const refused = async (body: unknown, message: string) => {
      const res = await post(cookie, body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe(message);
    };
    const nothing = "There's no handwriting on these pages to read.";
    const tooMuch = "That's too much handwriting to read at once. Try fewer pages.";

    await refused({ title: 'Blank', ink: serializeSheets([page([]), page([])]) }, nothing);
    await refused({ title: 'Not ink', ink: 'hello there' }, nothing);
    // Written only below the bottom of the page (a damaged file).
    await refused({ title: 'Off the page', ink: serializeSheets([page([pen([100, 5000, 200, 5000])])]) }, nothing);
    // More pictures than one request may send: two of the longest pages, written all over.
    const full = page(linesOfWriting(20, MAX_PAGE_HEIGHT - 20), MAX_PAGE_HEIGHT);
    await refused({ title: 'Long', ink: serializeSheets([full, full]) }, tooMuch);
    // Thick lines zigzagging across the page: far too much to draw.
    const zigzag: number[] = [];
    for (let i = 0; i < 600; i++) zigzag.push(i % 2 ? 1000 : 0, i % 2 ? 1400 : 0);
    await refused({ title: 'Scribble', ink: serializeSheets([page([pen(zigzag, '#1f2933', 100)])]) }, tooMuch);

    const odd = await post(cookie, { title: 'Odd', ink: serializeSheets([page(linesOfWriting(100, 200))]), style: 'poem' });
    expect(odd.status).toBe(400);
    expect(asked.length).toBe(count);
    expect(((await (await server.request('/api/ai', { headers: { Cookie: cookie } })).json()) as { usage: { used: number } }).usage.used).toBe(0);
  });
});

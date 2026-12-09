import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { AiError } from '../src/ai/model.ts';
import { readEnv } from '../src/env.ts';
import { formulaIssues, pageChecks, type CheckedPage } from '../src/handwriting/checks.ts';
import { commonsSearch, diagramMarkup, fitsSearch, htmlText, isWikimediaPage, parseDrawing, type WebImage } from '../src/handwriting/diagrams.ts';
import { estimateCredits, firstCredits, workFor } from '../src/handwriting/estimate.ts';
import { parseExtras } from '../src/handwriting/extras.ts';
import { checkImportFile, ImportFileError, importType, loadPdf, pdfPage } from '../src/handwriting/files.ts';
import { cutOut, findPageBox, otsuThreshold, preparePhoto, READ_SIDE } from '../src/handwriting/images.ts';
import { importOptions, type PageDiagram, type PageReading } from '../src/handwriting/modes.ts';
import { keepMarks, organizeBatches, organizeMessages, parseOrganized } from '../src/handwriting/organize.ts';
import { parseReading, readingMessages } from '../src/handwriting/reading.ts';
import { cleanModelText, guessesIn, mendLatexEscapes, numbersIn, readAnswerJson, readSections, unreadableCount } from '../src/handwriting/text.ts';
import { z } from 'zod';

import { IMPORT_PRICING } from './helpers.ts';

// The pieces of importing handwritten notes that need no server: checking files, getting photos
// ready, reading the AI's answers, the checks, the extras and the drawings.

const OPTIONS = importOptions.parse({});
const MB = 1024 * 1024;
const LIMITS = { maxImageBytes: 10 * MB, maxPdfBytes: 25 * MB };

/** A photo of a light sheet with lines of dark writing on a dark desk. */
async function deskPhoto(width: number, height: number, sheet: { left: number; top: number; width: number; height: number }) {
  const pixels = Buffer.alloc(width * height * 3, 45);
  for (let y = sheet.top; y < sheet.top + sheet.height; y++) {
    for (let x = sheet.left; x < sheet.left + sheet.width; x++) {
      const writing = (y - sheet.top) % 40 < 4 && x > sheet.left + sheet.width * 0.1 && x < sheet.left + sheet.width * 0.9 && y > sheet.top + 30;
      pixels.fill(writing ? 30 : 235, (y * width + x) * 3, (y * width + x) * 3 + 3);
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
}

async function pdfWithPages(count: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < count; i++) doc.addPage([300, 400]).drawText(`Page ${i + 1}`, { x: 40, y: 340, size: 24 });
  return doc.save();
}

describe('checking imported files by their contents', () => {
  it('takes photos (JPEG, PNG, WebP) and PDFs, with their size or pages', async () => {
    const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();
    const png = await sharp(jpeg).png().toBuffer();
    const webp = await sharp(jpeg).webp().toBuffer();
    expect(await checkImportFile(jpeg, LIMITS)).toMatchObject({ kind: 'image', mimeType: 'image/jpeg', width: 64, height: 48 });
    expect(await checkImportFile(png, LIMITS)).toMatchObject({ kind: 'image', mimeType: 'image/png' });
    expect(await checkImportFile(webp, LIMITS)).toMatchObject({ kind: 'image', mimeType: 'image/webp' });
    expect(await checkImportFile(await pdfWithPages(3), LIMITS)).toMatchObject({ kind: 'pdf', mimeType: 'application/pdf', pageCount: 3 });
  });

  it('refuses anything else, whatever it is called, and files over the limits', async () => {
    const refused = async (bytes: Uint8Array, limits = LIMITS) => {
      const error = await checkImportFile(bytes, limits).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ImportFileError);
      return error as ImportFileError;
    };
    expect((await refused(new TextEncoder().encode('just some text, not a picture'))).status).toBe(415);
    expect((await refused(new Uint8Array(0))).status).toBe(400);
    // A PNG signature with nothing real after it.
    const fake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
    expect((await refused(fake)).status).toBe(415);
    expect((await refused(new TextEncoder().encode('%PDF-1.7\nnot really a pdf'))).message).toMatch(/damaged/);
    const jpeg = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).jpeg().toBuffer();
    expect((await refused(jpeg, { maxImageBytes: 10, maxPdfBytes: MB })).status).toBe(413);
    expect((await refused(await pdfWithPages(1), { maxImageBytes: MB, maxPdfBytes: 10 })).status).toBe(413);
  });

  it('only accepts the declared types an import takes', () => {
    expect(importType('image/JPG')).toBe('image/jpeg');
    expect(importType('application/pdf; charset=binary')).toBe('application/pdf');
    expect(importType('image/heic')).toBeNull();
    expect(importType('application/zip')).toBeNull();
  });

  it('takes single pages out of a PDF', async () => {
    const doc = await loadPdf(await pdfWithPages(4));
    const third = await PDFDocument.load(await pdfPage(doc, 3));
    expect(third.getPageCount()).toBe(1);
    await expect(pdfPage(doc, 5)).rejects.toBeInstanceOf(ImportFileError);
  });
});

describe('getting a photo ready to read', () => {
  it('finds the sheet of paper on a darker desk', () => {
    const width = 100;
    const height = 120;
    const pixels = new Uint8Array(width * height).fill(40);
    for (let y = 20; y < 110; y++) for (let x = 15; x < 85; x++) pixels[y * width + x] = (y % 9 === 0 && x > 25 && x < 75) ? 50 : 230;
    const box = findPageBox(pixels, width, height)!;
    expect(box).not.toBeNull();
    // The sheet, with a small margin.
    expect(box.left).toBeGreaterThanOrEqual(10);
    expect(box.left).toBeLessThanOrEqual(15);
    expect(box.top).toBeGreaterThanOrEqual(15);
    expect(box.top).toBeLessThanOrEqual(20);
    expect(box.left + box.width).toBeGreaterThanOrEqual(85);
    expect(box.top + box.height).toBeGreaterThanOrEqual(110);
  });

  it('leaves scans and pages that fill the photo alone', () => {
    const scan = new Uint8Array(100 * 100).fill(240);
    for (let i = 0; i < 100 * 100; i += 7) scan[i] = 30; // writing all over
    expect(findPageBox(scan, 100, 100)).toBeNull();
    // A dark page (a blackboard): nothing light enough to be a sheet.
    const board = new Uint8Array(100 * 100).fill(30);
    for (let i = 0; i < 100 * 100; i += 31) board[i] = 220;
    expect(findPageBox(board, 100, 100)).toBeNull();
    expect(otsuThreshold(new Uint8Array([10, 10, 200, 200]))).toBeGreaterThanOrEqual(10);
  });

  it('turns photos upright, cuts them to the sheet and makes them small enough to send', async () => {
    const photo = await deskPhoto(600, 800, { left: 100, top: 120, width: 400, height: 560 });
    const ready = await preparePhoto(photo);
    expect(ready.cropped).toBe(true);
    expect(ready.width).toBeLessThan(500);
    expect(ready.height).toBeLessThan(650);
    expect((await sharp(ready.bytes).metadata()).format).toBe('jpeg');

    // Taken sideways: the camera's orientation tag says to turn it.
    const sideways = await sharp(await deskPhoto(300, 200, { left: 0, top: 0, width: 300, height: 200 }))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const upright = await preparePhoto(sideways);
    expect([upright.width, upright.height]).toEqual([200, 300]);

    const huge = await sharp({ create: { width: 4200, height: 3000, channels: 3, background: '#f5f5f5' } }).jpeg().toBuffer();
    const small = await preparePhoto(huge);
    expect(Math.max(small.width, small.height)).toBe(READ_SIDE);
  });

  it('cuts a drawing out of a page, with a margin, and not when the box is unusable', async () => {
    const page = await sharp({ create: { width: 1000, height: 1000, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();
    const crop = await cutOut(page, [200, 300, 600, 700], { width: 1000, height: 1000 });
    const meta = await sharp(crop!).metadata();
    expect(meta.width).toBe(480); // 400 + 40 each side
    expect(meta.height).toBe(480);
    expect(await cutOut(page, [10, 10, 20, 20], { width: 1000, height: 1000 })).toBeNull();
    expect(await cutOut(page, [0, 0, 1000, 1000], { width: 1000, height: 1000 })).toBeNull();
  });
});

describe("reading the AI's answers", () => {
  it('splits an answer into its sections, even when the model dresses the lines up', () => {
    const sections = readSections('Sure!\n**===META===**\n{"a":1}\n=== TEXT ===\nline one\nline two\n===END===\nignored');
    expect(sections.get('META')).toBe('{"a":1}');
    expect(sections.get('TEXT')).toBe('line one\nline two');
    expect(sections.has('END')).toBe(false);
  });

  it("mends LaTeX the model didn't escape in JSON, and leaves real escapes alone", () => {
    const parsed = JSON.parse(mendLatexEscapes('{"a":"$\\frac{1}{2}$ and $\\theta$ and $\\alpha$","b":"one\\ntwo","c":"\\\\sqrt{x}","d":"\\u00e9"}'));
    expect(parsed).toEqual({ a: '$\\frac{1}{2}$ and $\\theta$ and $\\alpha$', b: 'one\ntwo', c: '\\sqrt{x}', d: 'é' });
    expect(readAnswerJson('```json\n{"x": "\\times"}\n```', z.object({ x: z.string() }))).toEqual({ x: '\\times' });
    expect(() => readAnswerJson('no json here', z.object({ x: z.string() }))).toThrow(AiError);
  });

  it('keeps only the words: no images, links to pictures or drawings the AI made up', () => {
    const text = cleanModelText(
      '```markdown\n## Cells\n:::image abc\n![x](https://example.com/x.png)\n:::diagram A\n<svg><script>1</script></svg>\n:::\nText\n```',
      1000,
    );
    expect(text).toBe('## Cells\n\nText');
    // Real code keeps its fence.
    expect(cleanModelText('```python\nprint(1)\n```', 100)).toBe('```python\nprint(1)\n```');
  });

  it('finds guesses (even with a "]" inside), unreadable parts and numbers', () => {
    expect(guessesIn('a [[?mitosis]] b [[?\\sqrt[3]{x}]] c')).toEqual(['mitosis', '\\sqrt[3]{x}']);
    expect(unreadableCount('[?] and [?]')).toBe(2);
    expect([...numbersIn('1. First\n2. Then 3,5 and 12')].sort()).toEqual(['12', '3.5']);
  });

  it('reads a page: its text, drawings numbered for the page, and what to check', () => {
    const answer =
      '===META===\n{"language":"en","quality":"poor","blank":false,"cut_off":true,' +
      '"diagrams":[{"n":1,"description":"A plant cell","labels":["nucleus"],"search":"plant cell diagram","box":[100,200,500,600]},' +
      '{"n":2,"description":"A graph","labels":[],"search":"","box":[900,900,100,100]}],"notes":["Bottom smudged"]}\n' +
      '===TEXT===\n## Cells\nThe [[?nucleus]] holds DNA.\n[[DIAGRAM 1]]\nThe end [?].\n===END===';
    const reading = parseReading(answer, 3);
    expect(reading.text).toContain('[[DIAGRAM 3.1]]');
    // Described but not marked: kept at the end of the page.
    expect(reading.text.trim().endsWith('[[DIAGRAM 3.2]]')).toBe(true);
    expect(reading.diagrams.map((d) => [d.id, d.box])).toEqual([
      ['3.1', [100, 200, 500, 600]],
      ['3.2', null], // a box the wrong way round is dropped
    ]);
    expect(reading).toMatchObject({ language: 'en', quality: 'poor', cutOff: true, notes: ['Bottom smudged'], blank: false });
  });

  it('copes with a missing description, and asks again when the text is missing', () => {
    expect(parseReading('===TEXT===\nJust words\n===END===', 1)).toMatchObject({ text: 'Just words', quality: 'fair', diagrams: [] });
    expect(parseReading('===META===\n{"blank":true}\n===TEXT===\n\n===END===', 1)).toMatchObject({ blank: true, text: '' });
    expect(() => parseReading('Here is the page: words', 1)).toThrow(AiError);
    expect(() => parseReading('===META===\n{}\n===TEXT===\n\n===END===', 1)).toThrow(/read nothing/);
  });

  it('sends a photo as a picture and a PDF page as a file', () => {
    const photo = readingMessages({ kind: 'image', jpeg: new Uint8Array([1, 2]) }, { page: 1, pages: 2 }, OPTIONS);
    const pdf = readingMessages({ kind: 'pdf', pdf: new Uint8Array([3]) }, { page: 2, pages: 2 }, { ...OPTIONS, formulas: false });
    const partsOf = (messages: typeof photo) => (messages[1].content as { type: string }[]).map((p) => p.type);
    expect(partsOf(photo)).toEqual(['text', 'image_url']);
    expect(partsOf(pdf)).toEqual(['text', 'file']);
    expect(pdf[0].content).toContain('plain text');
    expect(photo[0].content).toContain('LaTeX');
  });
});

describe('organising the pages', () => {
  it('puts a few pages in each request', () => {
    // At most 4 pages, and about 16,000 characters: a long page starts a batch of its own.
    const pages = Array.from({ length: 9 }, (_, i) => ({ number: i + 1, text: 'x'.repeat(i === 6 ? 16_000 : 100) }));
    expect(organizeBatches(pages).map((b) => b.map((p) => p.number))).toEqual([[1, 2, 3, 4], [5, 6], [7], [8, 9]]);
  });

  it("writes the student's questions once, as they numbered them, never as a heading and again below it", () => {
    for (const mode of ['structured', 'clean', 'exam'] as const) {
      const [system] = organizeMessages(mode, OPTIONS, [{ number: 1, text: 'Q15. How would you copy a list? Ans: b = a.copy()' }], {
        title: 'Lists',
        pageCount: 1,
        before: '',
      });
      expect(system.content).toContain('A question is never both a heading and a line under it');
    }
    const [structured] = organizeMessages('structured', OPTIONS, [{ number: 1, text: 'Q1. Why?' }], { title: '', pageCount: 1, before: '' });
    expect(structured.content).toContain('"**Q15. How would you …?**"');
    expect(structured.content).not.toContain('"**Q:** …"');
  });

  it("reads each page's part of the answer", () => {
    const pages = parseOrganized('===PAGE 1===\n## A\nOne\n===PAGE 2===\nTwo\n===END===', [1, 2, 3]);
    expect([...pages.entries()]).toEqual([
      [1, '## A\nOne'],
      [2, 'Two'],
    ]);
  });

  it('marks again the guesses the AI wrote out, and keeps drawings it left out', () => {
    const reading = 'The [[?mitochondria]] makes ATP. [[?It]] [[?is]] small.\n\n[[DIAGRAM 1.1]]';
    const organized = '## Energy\nThe **mitochondria** makes ATP. It is small.';
    const kept = keepMarks(reading, organized);
    expect(kept).toContain('**[[?mitochondria]]**');
    expect(kept).toContain('It is small'); // too short to find safely: the checks report it
    expect(kept.endsWith('[[DIAGRAM 1.1]]')).toBe(true);
  });
});

describe('checking the note against the pages', () => {
  const reading = (text: string, more: Partial<PageReading> = {}): PageReading => ({
    text,
    language: 'en',
    quality: 'good',
    blank: false,
    cutOff: false,
    notes: [],
    diagrams: [],
    cropped: false,
    ...more,
  });
  const page = (more: Partial<CheckedPage>): CheckedPage => ({ number: 2, status: 'done', error: null, reading: reading(''), organized: null, ...more });

  it('reports lost guesses, dropped unreadable parts, missing content and new numbers', () => {
    const words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango';
    const items = pageChecks(
      page({ reading: reading(`${words} [[?uniform]] costs 15 pounds [?]`), organized: 'alpha bravo. It costs 16 pounds.' }),
      'structured',
    );
    const kinds = items.map((i) => i.kind);
    expect(kinds).toContain('missing');
    expect(items.find((i) => i.text === 'uniform')?.message).toMatch(/isn't marked/);
    expect(items.some((i) => /couldn't read/.test(i.message))).toBe(true);
    expect(items.some((i) => /may be missing/.test(i.message))).toBe(true);
    expect(items.find((i) => i.kind === 'changed')?.text).toBe('16');
  });

  it('reports pages that could not be read, poor writing and cut-off pages', () => {
    expect(pageChecks(page({ status: 'failed', reading: null }), 'exact')[0]).toMatchObject({ kind: 'missing', page: 2 });
    const items = pageChecks(page({ reading: reading('Some text', { quality: 'poor', cutOff: true, notes: ['Corner torn'] }) }), 'exact');
    expect(items.map((i) => i.kind)).toEqual(['quality', 'missing', 'uncertain']);
  });

  it('flags formulas with guesses in them, and broken ones', () => {
    const items = formulaIssues('$v = u + [[?a]]t$ and $$\\frac{1}{2$$ and $x^{2}$ and a lone $ sign', 1);
    expect(items.map((i) => i.message)).toEqual([
      expect.stringMatching(/wasn't sure/),
      expect.stringMatching(/incomplete/),
      expect.stringMatching(/isn't closed/),
    ]);
    expect(formulaIssues('$E = mc^2$ and $\\ce{H2O}$', 1)).toEqual([]);
  });
});

describe('the extras: title, summary and tabs', () => {
  const answer = (value: unknown) => JSON.stringify(value);

  it('makes the tabs the note needs, and leaves out anything uncertain', () => {
    const extras = parseExtras(
      answer({
        title: '## Photosynthesis',
        summary: 'Plants make **glucose**.',
        keyPoints: ['- Light is needed', 'Chlorophyll is green', 'Glucose is made', 'The [[?stroma]] holds enzymes'],
        qa: [
          { question: 'What do plants make?', answer: 'Glucose.' },
          { question: 'What is needed?', answer: 'Light.' },
          { question: 'Where?', answer: 'In the [?].' },
        ],
        quiz: [
          { type: 'mcq', question: 'What is made?', options: ['Glucose', 'Salt', 'Iron', 'Sand'], answer: 0, explanation: 'From the note.' },
          { type: 'true_false', question: 'Plants need light.', answer: true },
          { type: 'fill_blank', question: 'Plants make ____.', answer: 'glucose' },
          { type: 'mcq', question: 'Broken', options: ['A', 'A'], answer: 3 },
        ],
      }),
      OPTIONS,
      'structured',
      () => 0.5,
    );
    expect(extras.title).toBe('Photosynthesis');
    expect(extras.summary).toBe('Plants make **glucose**.');
    expect(extras.tabs.map((t) => t.kind)).toEqual(['key_points', 'qa', 'quiz']);
    const [keyPoints, qa, quiz] = extras.tabs;
    expect(keyPoints.body).toBe('- Light is needed\n- Chlorophyll is green\n- Glucose is made');
    expect(qa.body).not.toContain('[?]');
    expect(qa.body.split('Q: ')).toHaveLength(3);
    // The broken question is dropped; the app reads the rest (lib/tab-quiz.ts).
    expect(JSON.parse(quiz.body)).toMatchObject({ quizzes: true, memories: true, questions: [{ type: 'mcq' }, { type: 'true_false' }, { type: 'fill_blank' }] });
  });

  it('adds a Q&A tab with two or more questions, and no tab with too little', () => {
    const extras = parseExtras(
      answer({
        title: 'T',
        summary: '',
        keyPoints: ['One only'],
        qa: [
          { question: 'Q1?', answer: 'A1' },
          { question: 'Q2?', answer: 'A2' },
        ],
        quiz: [{ type: 'true_false', question: 'Only one', answer: false }],
      }),
      OPTIONS,
      'clean',
    );
    expect(extras.tabs.map((t) => t.kind)).toEqual(['qa']);
    expect(extras.tabs[0].body).toBe('Q: Q1?\nA: A1\n\nQ: Q2?\nA: A2');
  });

  it("makes nothing that wasn't asked for, and mends LaTeX in the answer", () => {
    const extras = parseExtras(
      '{"title":"Motion","summary":"Speed is $\\frac{d}{t}$.","keyPoints":["a","b","c"],"qa":[],"quiz":[]}',
      { ...OPTIONS, summary: false, keyPoints: false },
      'exam',
    );
    // The exam mode always has its revision summary.
    expect(extras.summary).toBe('Speed is $\\frac{d}{t}$.');
    expect(extras.tabs).toEqual([]);
  });
});

describe('drawings', () => {
  const diagram: PageDiagram = { id: '2.1', page: 2, description: 'A plant cell', labels: ['nucleus'], search: 'plant cell diagram', box: null, crop: null };
  const image = (title: string, description = ''): WebImage => ({
    title,
    description,
    imageUrl: 'https://upload.wikimedia.org/x.png',
    pageUrl: 'https://commons.wikimedia.org/wiki/File:X.png',
    author: 'A',
    license: 'CC BY-SA 4.0',
  });

  it('finds pictures on Wikimedia Commons, best first, with their credit', async () => {
    const asked: string[] = [];
    const search = commonsSearch('test-agent', async (url, init) => {
      asked.push(String(url));
      expect((init?.headers as Record<string, string>)['User-Agent']).toBe('test-agent');
      return Response.json({
        query: {
          pages: [
            { title: 'File:Second.svg', index: 2, imageinfo: [{ thumburl: 'https://upload.wikimedia.org/b.png', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Second.svg', mime: 'image/svg+xml', extmetadata: {} }] },
            {
              title: 'File:Plant cell.png',
              index: 1,
              imageinfo: [
                {
                  thumburl: 'https://upload.wikimedia.org/a.png',
                  descriptionurl: 'https://commons.wikimedia.org/wiki/File:Plant_cell.png',
                  mime: 'image/png',
                  extmetadata: { Artist: { value: '<a href="x">Jane &amp; Co</a>' }, LicenseShortName: { value: 'CC BY 4.0' } },
                },
              ],
            },
            { title: 'File:Video.webm', index: 3, imageinfo: [{ thumburl: 'https://upload.wikimedia.org/c.jpg', descriptionurl: 'https://x', mime: 'video/webm' }] },
            // Its page isn't on Wikimedia, so it can't be credited with a link there.
            { title: 'File:Elsewhere.png', index: 4, imageinfo: [{ thumburl: 'https://upload.wikimedia.org/d.png', descriptionurl: 'https://example.com/File:Elsewhere.png', mime: 'image/png' }] },
          ],
        },
      });
    });
    const found = await search('plant cell diagram');
    expect(asked[0]).toContain('commons.wikimedia.org/w/api.php');
    expect(found.map((f) => [f.title, f.author, f.license])).toEqual([
      ['Plant cell', 'Jane & Co', 'CC BY 4.0'],
      ['Second', '', ''],
    ]);
    expect(await commonsSearch('x', async () => new Response('nope', { status: 500 }))('a')).toEqual([]);
    expect(htmlText('<b>A</b>&nbsp;&lt;B&gt;')).toBe('A <B>');
    expect(isWikimediaPage('https://commons.wikimedia.org/wiki/File:X.png')).toBe(true);
    expect(isWikimediaPage('http://commons.wikimedia.org/wiki/File:X.png')).toBe(false);
    expect(isWikimediaPage('https://wikimedia.org.example.com/x')).toBe(false);
    expect(isWikimediaPage('javascript:alert(1)')).toBe(false);
  });

  it('only uses a picture that is about the same thing', () => {
    expect(fitsSearch('plant cell diagram', image('Plant cell structure'))).toBe(true);
    expect(fitsSearch('plant cell diagram', image('Animal cell'))).toBe(false);
    expect(fitsSearch('labelled diagram', image('Anything'))).toBe(false);
  });

  it("puts the student's drawing and the clean one where the drawing was, saying which is which", () => {
    const crop = { fileId: 'c1', key: 'u/x/c1', mimeType: 'image/jpeg', name: 'c', caption: '', altText: '', sourceUrl: null };
    const web = { ...crop, fileId: 'w1' };
    expect(diagramMarkup(diagram, { crop, web, svg: null })).toBe(':::image c1\n:::image w1');
    expect(diagramMarkup(diagram, { crop: null, web: null, svg: '<svg></svg>' })).toBe(
      ':::diagram Redrawn by AI from the drawing on page 2: check it against the page\n<svg></svg>\n:::',
    );
    expect(diagramMarkup(diagram, { crop: null, web: null, svg: null })).toBe('*[Drawing on page 2: A plant cell]*');
  });

  it('takes the SVG out of a drawing, without scripts', () => {
    const svg = parseDrawing(':::diagram Cell\n<svg viewBox="0 0 10 10"><script>alert(1)</script><circle onclick="x()" r="4"/></svg>\n:::');
    expect(svg).toBe('<svg viewBox="0 0 10 10"><circle r="4"/></svg>');
    expect(() => parseDrawing('I cannot draw that.')).toThrow(AiError);
  });
});

describe('what an import costs', () => {
  // Reading a page costs 2 AI credits, organising a batch of pages 3, the extras 4, a drawing 5.
  const config = { ...readEnv({ NODE_ENV: 'test', AI_MODEL: 'smart-model', AI_VISION_MODEL: 'vision-model' }).ai, credits: IMPORT_PRICING };
  const NONE = { ...OPTIONS, summary: false, keyPoints: false, qa: false, quiz: false, diagrams: false };

  it("is each request's price, as a range: pages read, batches organised, the extras and the drawings", () => {
    // Typed out exactly: one reading a page.
    expect(estimateCredits(workFor(5, 'exact', NONE), config)).toEqual({ low: 10, high: 10 });
    // Organised in batches of 4 pages (2 batches), or each page alone when they are dense (5).
    expect(estimateCredits(workFor(5, 'structured', NONE), config)).toEqual({ low: 10 + 2 * 3, high: 10 + 5 * 3 });
    // An exam note with everything: the extras once, and up to 4 drawings.
    expect(estimateCredits(workFor(5, 'exam', OPTIONS), config)).toEqual({ low: 10 + 6 + 4, high: 10 + 15 + 4 + 4 * 5 });
    // The extras of 30 pages take 56,000 tokens in: their price three times.
    expect(estimateCredits(workFor(30, 'exam', OPTIONS), config)).toEqual({ low: 60 + 8 * 3 + 3 * 4, high: 60 + 30 * 3 + 3 * 4 + 4 * 5 });
  });

  it("needs the first request's price to start: reading a page, else organising, else the extras", () => {
    const work = workFor(3, 'structured', OPTIONS);
    expect(firstCredits(work, config)).toBe(2);
    expect(firstCredits({ ...work, read: 0 }, config)).toBe(3);
    expect(firstCredits({ read: 0, organize: 0, extras: true, diagrams: false }, config)).toBe(4);
    expect(firstCredits({ read: 0, organize: 0, extras: false, diagrams: false }, config)).toBe(0);
  });
});

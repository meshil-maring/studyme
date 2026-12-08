import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AiError, type ModelAnswer, type ModelRequest } from '../src/ai/model.ts';
import { aiRequests, aiUsage, files, handwritingImports } from '../src/db/schema.ts';
import type { ImageFetcher } from '../src/files/fetch-image.ts';
import type { DiagramSearch, WebImage } from '../src/handwriting/diagrams.ts';
import { removeExpiredImports, type ImportView } from '../src/handwriting/jobs.ts';
import { createImportWorker } from '../src/handwriting/worker.ts';
import { createTestServer } from './helpers.ts';

// Importing handwritten notes through the API, with a fake AI, a fake Wikimedia Commons and a fake
// downloader: files checked by their contents, pages read in the background, AI tokens charged once,
// other students kept out, and stopping, retrying, saving and throwing away.

type Server = Awaited<ReturnType<typeof createTestServer>>;
type Kind = 'read' | 'organize' | 'extras' | 'draw';

const MB = 1024 * 1024;

/** What the fake AI was asked, and how it answers. */
const calls: { kind: Kind; page: number | null; request: ModelRequest }[] = [];
const fake = {
  read: (page: number): string | Error => reading(page),
  organize: (pages: { number: number; text: string }[]): string | Error =>
    pages.map((p) => `===PAGE ${p.number}===\n### Organised page ${p.number}\n${p.text}`).join('\n') + '\n===END===',
  extras: (): string | Error =>
    JSON.stringify({
      title: 'Cells and energy',
      summary: 'Cells are the unit of life.',
      keyPoints: ['Cells are the unit of life', 'Energy is conserved', 'Plants have walls'],
      qa: [
        { question: 'What are cells?', answer: 'The unit of life.' },
        { question: 'What is conserved?', answer: 'Energy.' },
      ],
      quiz: [
        { type: 'true_false', question: 'Energy is conserved.', answer: true },
        { type: 'fill_blank', question: 'Cells are the unit of ____.', answer: 'life' },
        { type: 'mcq', question: 'What do plant cells have?', options: ['Walls', 'Wheels', 'Wings', 'Gills'], answer: 0 },
      ],
    }),
  draw: (): string | Error => ':::diagram Cell\n<svg viewBox="0 0 10 10"><circle r="4"/></svg>\n:::',
  usage: { inputTokens: 1000, outputTokens: 500, cost: 0.001 }, // 1 AI token a request
  /** While set, requests wait for it (or for being stopped). */
  hold: null as Promise<void> | null,
};

/** The fake AI's reading of a page: its first page has a drawing; every page a guess and a formula. */
function reading(page: number): string {
  const diagrams = page === 1 ? [{ n: 1, description: 'A plant cell', labels: ['wall', 'nucleus'], search: 'plant cell diagram', box: [100, 100, 600, 600] }] : [];
  return (
    `===META===\n${JSON.stringify({ language: 'en', quality: 'good', blank: false, cut_off: false, diagrams, notes: [] })}\n` +
    `===TEXT===\n## Page ${page}\nCells are the [[?basic]] unit of life.\nEnergy: $E = [[?m]]c^2$\n` +
    (page === 1 ? '[[DIAGRAM 1]]\n' : '') +
    '===END==='
  );
}

function kindOf(request: ModelRequest): Kind {
  const system = String(request.messages[0].content);
  if (system.includes('importing their handwritten notes')) return 'read';
  if (system.includes('turn them into a digital study note')) return 'organize';
  if (system.includes('make study extras')) return 'extras';
  return 'draw';
}

const textOf = (request: ModelRequest) =>
  request.messages
    .map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n')))
    .join('\n');

async function fakeModel(request: ModelRequest): Promise<ModelAnswer> {
  const kind = kindOf(request);
  const user = textOf({ ...request, messages: request.messages.slice(1) });
  const page = kind === 'read' ? Number(/Page (\d+) of/.exec(user)?.[1] ?? 1) : null;
  calls.push({ kind, page, request });
  if (fake.hold) {
    await Promise.race([
      fake.hold,
      new Promise((_, reject) => request.signal?.addEventListener('abort', () => reject(new AiError('Stopped.', 400)))),
    ]);
  }
  const answer =
    kind === 'read'
      ? fake.read(page!)
      : kind === 'organize'
        ? fake.organize([...user.matchAll(/===PAGE (\d+)===\n([\s\S]*?)(?=\n===)/g)].map((m) => ({ number: Number(m[1]), text: m[2] })))
        : kind === 'extras'
          ? fake.extras()
          : fake.draw();
  if (answer instanceof Error) throw answer;
  return { text: answer, usage: fake.usage, model: request.model };
}

const commons: WebImage = {
  title: 'Plant cell structure',
  description: 'A labelled plant cell',
  imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/plant.png',
  pageUrl: 'https://commons.wikimedia.org/wiki/File:Plant_cell.png',
  author: 'Jane Doe',
  license: 'CC BY-SA 4.0',
};
let searchResults: WebImage[] = [commons];
const searches: string[] = [];
const search: DiagramSearch = async (query) => {
  searches.push(query);
  return searchResults;
};
const downloads: string[] = [];
const fetchImage: ImageFetcher = async (url) => {
  downloads.push(url);
  return { bytes: await sharp({ create: { width: 40, height: 30, channels: 3, background: '#88cc88' } }).png().toBuffer(), contentType: 'image/png', fileName: 'plant.png' };
};

let server: Server;
let photo: Buffer;
let pdf: Uint8Array;

beforeAll(async () => {
  server = await createTestServer(
    {
      AI_API_KEY: 'test-key',
      AI_MODEL: 'smart-model',
      AI_VISION_MODEL: 'vision-model',
      AI_VISION_FALLBACK_MODEL: 'fallback-model',
      AI_DAILY_TOKENS: '60',
      HANDWRITING_MAX_PAGES: '5',
      HANDWRITING_IMPORTS_PER_HOUR: '100',
      MAX_IMAGE_MB: '2',
      MAX_FILE_MB: '3',
    },
    { aiModel: fakeModel, searchDiagrams: search, fetchImage },
  );
  // A sheet of paper with lines of writing, on a desk.
  const width = 600;
  const height = 800;
  const pixels = Buffer.alloc(width * height * 3, 50);
  for (let y = 100; y < 700; y++) for (let x = 80; x < 520; x++) pixels.fill(y % 40 < 4 && x > 120 && x < 480 ? 30 : 235, (y * width + x) * 3, (y * width + x) * 3 + 3);
  photo = await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg().toBuffer();
  const doc = await PDFDocument.create();
  for (const n of [1, 2]) doc.addPage([300, 400]).drawText(`PDF page ${n}`, { x: 40, y: 340, size: 20 });
  pdf = await doc.save();
});
afterAll(() => server.close());

beforeEach(() => {
  calls.length = 0;
  searches.length = 0;
  downloads.length = 0;
  searchResults = [commons];
  fake.read = reading;
  fake.hold = null;
  fake.usage = { inputTokens: 1000, outputTokens: 500, cost: 0.001 };
});

// --- helpers ---------------------------------------------------------------------------------------

const post = (cookie: string, path: string, body: unknown = {}) =>
  server.request(`/api/handwriting${path}`, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });
const get = (cookie: string, path: string) => server.request(`/api/handwriting${path}`, { headers: { Cookie: cookie } });
const pathOf = (url: string) => {
  const u = new URL(url);
  return u.pathname + u.search;
};

async function newImport(cookie: string, body: Record<string, unknown> = {}) {
  const id = randomUUID();
  const res = await post(cookie, '/imports', { id, ...body });
  expect(res.status).toBe(200);
  return id;
}

/** Adds a file to an import, uploads it to its link and asks the server to check it. */
async function addFile(cookie: string, importId: string, bytes: Uint8Array, mimeType: string, name = 'page.jpg') {
  const id = randomUUID();
  const res = await post(cookie, `/imports/${importId}/files`, { id, name, size: bytes.length, mimeType });
  expect(res.status).toBe(200);
  const { upload } = (await res.json()) as { upload: { key: string; url: string } };
  const put = await server.request(pathOf(upload.url), { method: 'PUT', body: new Uint8Array(bytes), headers: { 'Content-Type': mimeType } });
  expect(put.status).toBe(200);
  return { id, key: upload.key, complete: await post(cookie, `/imports/${importId}/files/${id}/complete`) };
}

/** An import with a photo and a two-page PDF, uploaded and checked. */
async function readyToStart(cookie: string) {
  const importId = await newImport(cookie, { folderId: 'folder-1' });
  const image = await addFile(cookie, importId, photo, 'image/jpeg', 'IMG_2024.jpg');
  const doc = await addFile(cookie, importId, pdf, 'application/pdf', 'lecture.pdf');
  expect(image.complete.status).toBe(200);
  expect(doc.complete.status).toBe(200);
  return { importId, photoId: image.id, photoKey: image.key, pdfId: doc.id, pdfKey: doc.key };
}

const NO_EXTRAS = { summary: false, keyPoints: false, qa: false, quiz: false, diagrams: false };

async function start(cookie: string, importId: string, pages: { fileId: string; pdfPage?: number }[], more: Record<string, unknown> = {}) {
  return post(cookie, `/imports/${importId}/start`, { pages, mode: 'structured', ...more });
}

async function view(cookie: string, importId: string): Promise<ImportView> {
  const res = await get(cookie, `/imports/${importId}`);
  expect(res.status).toBe(200);
  return (await res.json()) as ImportView;
}

async function usedTokens(userId: string): Promise<number> {
  const rows = await server.db.select({ count: aiUsage.count }).from(aiUsage).where(eq(aiUsage.userId, userId));
  return rows.reduce((n, r) => n + r.count, 0);
}

const setUsed = (userId: string, count: number) =>
  server.db
    .insert(aiUsage)
    .values({ userId, day: new Date().toISOString().slice(0, 10), count })
    .onConflictDoUpdate({ target: [aiUsage.userId, aiUsage.day], set: { count } });

const callsOf = (kind: Kind) => calls.filter((c) => c.kind === kind);
const partTypes = (request: ModelRequest) => (request.messages[1].content as { type: string }[]).map((p) => p.type);

// --- tests -----------------------------------------------------------------------------------------

describe('importing handwritten notes', () => {
  it('needs a signed-in user', async () => {
    expect((await server.request('/api/handwriting')).status).toBe(401);
    expect((await server.request('/api/handwriting/imports', { method: 'POST', body: JSON.stringify({ id: randomUUID() }) })).status).toBe(401);
  });

  it('says it is set up, with its limits and the AI tokens left', async () => {
    const { cookie } = await server.signUp('hw-status@example.com');
    const body = (await (await get(cookie, '')).json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      enabled: true,
      modes: ['exact', 'structured', 'clean', 'exam'],
      limits: { maxPages: 5, maxFiles: 20, maxImageBytes: 2 * MB, maxPdfBytes: 3 * MB, webDiagrams: true },
      usage: { used: 0, limit: 60, left: 60 },
    });
    const estimate = (await (await post(cookie, '/estimate', { pages: 3, mode: 'exam' })).json()) as { estimate: { low: number; high: number } };
    expect(estimate.estimate.low).toBeGreaterThanOrEqual(3);
    expect(estimate.estimate.high).toBeGreaterThanOrEqual(estimate.estimate.low);
  });

  it('checks each file by what it really is', async () => {
    const { cookie } = await server.signUp('hw-files@example.com');
    const importId = await newImport(cookie);
    const { complete } = await addFile(cookie, importId, pdf, 'application/pdf', '../../etc/lecture notes.pdf');
    const { file } = (await complete.json()) as { file: ImportView['files'][number] };
    expect(file).toMatchObject({ kind: 'pdf', pageCount: 2, status: 'ready', name: 'lecture notes.pdf' });

    // Text that says it is a photo: refused, and taken out of storage.
    const fakePhoto = await addFile(cookie, importId, new TextEncoder().encode('not a picture at all'), 'image/jpeg', 'x.jpg');
    expect(fakePhoto.complete.status).toBe(415);
    expect(await server.storage.size(fakePhoto.key)).toBeNull();
    expect(await server.db.select().from(files).where(eq(files.key, fakePhoto.key))).toEqual([]);
    const after = await view(cookie, importId);
    expect(after.files.find((f) => f.id === fakePhoto.id)).toMatchObject({ status: 'rejected', key: null });

    // Types an import doesn't take, and files over the limits, are refused before any upload.
    const zip = await post(cookie, `/imports/${importId}/files`, { id: randomUUID(), name: 'a.zip', size: 10, mimeType: 'application/zip' });
    expect(zip.status).toBe(415);
    const big = await post(cookie, `/imports/${importId}/files`, { id: randomUUID(), name: 'a.jpg', size: 3 * MB, mimeType: 'image/jpeg' });
    expect(big.status).toBe(413);
    // Not uploaded yet.
    const early = await post(cookie, `/imports/${importId}/files`, { id: randomUUID(), name: 'b.png', size: 100, mimeType: 'image/png' });
    const { file: pending } = (await early.json()) as { file: { id: string } };
    expect((await post(cookie, `/imports/${importId}/files/${pending.id}/complete`)).status).toBe(409);
  });

  it('reads photos and PDF pages into a note: organised, checked, with tabs and drawings', async () => {
    const { cookie, user } = await server.signUp('hw-flow@example.com');
    const { importId, photoId, pdfId } = await readyToStart(cookie);

    // The PDF's second page first, then the photo, then the PDF's first page.
    const res = await start(cookie, importId, [{ fileId: pdfId, pdfPage: 2 }, { fileId: photoId }, { fileId: pdfId, pdfPage: 1 }], { mode: 'exam' });
    expect(res.status).toBe(202);
    expect(((await res.json()) as ImportView).status).toBe('queued');
    await server.imports.drain();

    const done = await view(cookie, importId);
    expect(done).toMatchObject({ status: 'ready', stage: null, mode: 'exam', pageCount: 3, pagesDone: 3, folderId: 'folder-1', error: null });
    // The list of imports to pick up again says where each one goes.
    const listed = ((await (await get(cookie, '/imports')).json()) as { imports: unknown[] }).imports;
    expect(listed).toEqual([expect.objectContaining({ id: importId, status: 'ready', folderId: 'folder-1', pageCount: 3, pagesDone: 3 })]);
    const result = done.result!;
    expect(result.title).toBe('Cells and energy');
    expect(result.pages.map((p) => [p.number, p.fileId, p.pdfPage])).toEqual([
      [1, pdfId, 2],
      [2, photoId, null],
      [3, pdfId, 1],
    ]);
    // Organised, with the marks kept for the student to check.
    expect(result.pages[1].text).toContain('### Organised page 2');
    expect(result.pages[1].text).toContain('[[?basic]]');
    expect(result.pages[0].text).toContain('[[DIAGRAM 1.1]]');
    expect(result.summary).toBe('Cells are the unit of life.');
    expect(result.tabs.map((t) => t.kind)).toEqual(['key_points', 'qa', 'quiz']);
    // Formulas with a guess in them are listed to check.
    expect(result.checks.filter((c) => c.kind === 'formula').map((c) => c.page)).toEqual([1, 2, 3]);
    expect(result.originals.map((f) => f.fileId).sort()).toEqual([photoId, pdfId].sort());

    // A PDF page goes to the AI as a PDF; a photo as a picture.
    const reads = callsOf('read');
    expect(reads.map((c) => c.page).sort()).toEqual([1, 2, 3]);
    expect(reads.every((c) => c.request.model === 'vision-model')).toBe(true);
    expect(partTypes(reads.find((c) => c.page === 1)!.request)).toEqual(['text', 'file']);
    expect(partTypes(reads.find((c) => c.page === 2)!.request)).toEqual(['text', 'image_url']);
    // Three pages organised in one request; the extras in one more.
    expect(callsOf('organize')).toHaveLength(1);
    expect(callsOf('organize')[0].request.model).toBe('smart-model');
    expect(callsOf('extras')).toHaveLength(1);
    expect(callsOf('extras')[0].request.json).toBe(true);

    // The drawing (page 1, a PDF page: nothing to cut out) gets a reference picture, credited.
    expect(searches).toEqual(['plant cell diagram']);
    expect(downloads).toEqual([commons.imageUrl]);
    expect(callsOf('draw')).toHaveLength(0);
    const [diagram] = result.diagrams;
    expect(diagram).toMatchObject({ id: '1.1', page: 1, source: 'web', credit: { provider: 'Wikimedia Commons', author: 'Jane Doe', license: 'CC BY-SA 4.0', url: commons.pageUrl } });
    expect(diagram.files).toHaveLength(1);
    expect(diagram.files[0].caption).toBe('Reference picture: Plant cell structure. Provided by Wikimedia Commons (Jane Doe, CC BY-SA 4.0).');
    expect(diagram.markup).toBe(`:::image ${diagram.files[0].fileId}`);
    const [stored] = await server.db.select().from(files).where(eq(files.key, diagram.files[0].key));
    expect(stored).toMatchObject({ userId: user.id, mimeType: 'image/png', sourceUrl: commons.pageUrl });
    expect(stored.expiresAt).not.toBeNull();
    expect(result.checks.some((c) => c.kind === 'diagram' && /reference picture/.test(c.message))).toBe(true);

    // Paid like the assistant: one AI token a request here, logged.
    expect(done.tokensUsed).toBe(5);
    expect(await usedTokens(user.id)).toBe(5);
    const logged = await server.db.select().from(aiRequests).where(eq(aiRequests.userId, user.id));
    expect(logged.map((r) => r.action).sort()).toEqual([
      'handwriting-import:extras',
      'handwriting-import:organize',
      'handwriting-import:read',
      'handwriting-import:read',
      'handwriting-import:read',
    ]);

    // Starting it again does nothing: it is read and paid for once.
    const again = await start(cookie, importId, [{ fileId: photoId }]);
    expect(again.status).toBe(200);
    await server.imports.drain();
    expect(calls).toHaveLength(5);
    expect(await usedTokens(user.id)).toBe(5);
  });

  it('cuts drawings out of photos, and has the AI redraw them when no picture fits', async () => {
    const { cookie } = await server.signUp('hw-draw@example.com');
    const { importId, photoId } = await readyToStart(cookie);
    searchResults = [{ ...commons, title: 'Steam engine', description: '' }]; // about something else
    expect((await start(cookie, importId, [{ fileId: photoId }], { mode: 'exact', options: { ...NO_EXTRAS, diagrams: true } })).status).toBe(202);
    await server.imports.drain();

    const { result } = await view(cookie, importId);
    const [diagram] = result!.diagrams;
    expect(diagram.source).toBe('svg');
    expect(downloads).toEqual([]);
    // The student's own drawing, cut out of the photo, then the redrawing, labelled as such.
    const crop = diagram.files[0];
    expect(crop.caption).toBe('Your drawing (page 1)');
    expect(diagram.markup).toBe(`:::image ${crop.fileId}\n:::diagram Redrawn by AI from the drawing on page 1: check it against the page\n<svg viewBox="0 0 10 10"><circle r="4"/></svg>\n:::`);
    expect((await sharp((await server.storage.read(crop.key))!).metadata()).format).toBe('jpeg');
    // The AI saw the drawing to redraw it.
    const [draw] = callsOf('draw');
    expect(draw.request.model).toBe('vision-model');
    expect(partTypes(draw.request)).toEqual(['text', 'image_url']);
    // Exact transcription: nothing organised.
    expect(callsOf('organize')).toHaveLength(0);
    expect(result!.pages[0].text).toContain('## Page 1');
  });

  it('keeps other students out of imports and their files', async () => {
    const owner = await server.signUp('hw-owner@example.com');
    const other = await server.signUp('hw-other@example.com');
    const { importId, photoId, photoKey } = await readyToStart(owner.cookie);

    expect((await get(other.cookie, `/imports/${importId}`)).status).toBe(404);
    expect((await post(other.cookie, `/imports/${importId}/files`, { id: randomUUID(), name: 'x.jpg', size: 10, mimeType: 'image/jpeg' })).status).toBe(404);
    for (const action of ['start', 'cancel', 'retry', 'saved', 'discard', `files/${photoId}/complete`, `files/${photoId}/remove`]) {
      const res = await post(other.cookie, `/imports/${importId}/${action}`, { pages: [{ fileId: photoId }], noteId: 'n' });
      expect(res.status, action).toBe(404);
    }
    // The same import id can't be taken over.
    expect((await post(other.cookie, '/imports', { id: importId })).status).toBe(409);
    expect(((await (await get(other.cookie, '/imports')).json()) as { imports: unknown[] }).imports).toEqual([]);
    // Nor its files.
    const urls = await server.request('/api/files/download-urls', { method: 'POST', headers: { Cookie: other.cookie }, body: JSON.stringify({ keys: [photoKey] }) });
    expect(((await urls.json()) as { urls: Record<string, string> }).urls).toEqual({});
    // Its owner still has it all.
    expect((await view(owner.cookie, importId)).files).toHaveLength(2);
    const mine = await server.request('/api/files/download-urls', { method: 'POST', headers: { Cookie: owner.cookie }, body: JSON.stringify({ keys: [photoKey] }) });
    expect(Object.keys(((await mine.json()) as { urls: Record<string, string> }).urls)).toEqual([photoKey]);
  });

  it('checks the AI tokens left before starting, and carries on where it stopped without charging twice', async () => {
    const { cookie, user } = await server.signUp('hw-tokens@example.com');
    const { importId, photoId, pdfId } = await readyToStart(cookie);
    const pages = [{ fileId: photoId }, { fileId: pdfId, pdfPage: 1 }, { fileId: pdfId, pdfPage: 2 }];

    await setUsed(user.id, 58);
    const refused = await start(cookie, importId, pages, { mode: 'exact', options: NO_EXTRAS });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: expect.stringMatching(/about 3 AI tokens and you have 2 left/), estimate: { low: 3 } });
    expect(calls).toHaveLength(0);

    // Organising needs about 3 more: 6 left is enough to start…
    await setUsed(user.id, 54);
    const estimate = (await (await post(cookie, '/estimate', { pages: 3, mode: 'structured', options: NO_EXTRAS })).json()) as { estimate: { low: number } };
    expect(estimate.estimate.low).toBe(6);
    // …but the pages turn out denser than usual (2 AI tokens each), so they use it all.
    fake.usage = { inputTokens: 4000, outputTokens: 1000, cost: 0.002 };
    expect((await start(cookie, importId, pages, { options: NO_EXTRAS })).status).toBe(202);
    await server.imports.drain();
    const stopped = await view(cookie, importId);
    expect(stopped).toMatchObject({ status: 'failed', errorCode: 'out_of_tokens', pagesDone: 3 });
    expect(stopped.error).toMatch(/used all your AI tokens/);
    // Never past the daily limit.
    expect(await usedTokens(user.id)).toBe(60);

    // The next day: only what was left is done, and paid for.
    await setUsed(user.id, 0);
    expect((await post(cookie, `/imports/${importId}/retry`)).status).toBe(202);
    await server.imports.drain();
    expect((await view(cookie, importId)).status).toBe('ready');
    expect(callsOf('read')).toHaveLength(3);
    expect(callsOf('organize')).toHaveLength(1);
    expect(await usedTokens(user.id)).toBe(2);
    // A retry of an import that is done does nothing.
    expect((await post(cookie, `/imports/${importId}/retry`)).status).toBe(409);
  });

  it('tells the student about a page that could not be read, and keeps the rest', async () => {
    const { cookie, user } = await server.signUp('hw-badpage@example.com');
    const { importId, photoId, pdfId } = await readyToStart(cookie);
    fake.read = (page) => (page === 2 ? 'Sorry, I cannot help with that.' : reading(page));
    expect((await start(cookie, importId, [{ fileId: photoId }, { fileId: pdfId, pdfPage: 1 }], { mode: 'exact', options: NO_EXTRAS })).status).toBe(202);
    await server.imports.drain();

    const { status, result, pages } = await view(cookie, importId);
    expect(status).toBe('ready');
    expect(pages.map((p) => p.status)).toEqual(['done', 'failed']);
    expect(result!.pages[1].text).toBe('');
    expect(result!.checks).toContainEqual(expect.objectContaining({ kind: 'missing', page: 2, message: expect.stringMatching(/could not be read/) }));
    // Asked twice; the unusable answers cost nothing.
    expect(callsOf('read').filter((c) => c.page === 2)).toHaveLength(2);
    expect(await usedTokens(user.id)).toBe(1);
  });

  it('stops when the AI is down, and gives the AI tokens back', async () => {
    const { cookie, user } = await server.signUp('hw-down@example.com');
    const { importId, photoId } = await readyToStart(cookie);
    fake.read = () => new AiError('The AI assistant is not available right now. Please try again later.', 503);
    expect((await start(cookie, importId, [{ fileId: photoId }])).status).toBe(202);
    await server.imports.drain();
    expect(await view(cookie, importId)).toMatchObject({ status: 'failed', errorCode: 'ai_unavailable', error: expect.stringMatching(/not available/) });
    expect(await usedTokens(user.id)).toBe(0);
    // It was tried on the fallback model too.
    expect(callsOf('read').map((c) => c.request.model)).toEqual(['vision-model', 'fallback-model']);
  });

  it('reads a page on the fallback model when the vision model fails', async () => {
    const { cookie } = await server.signUp('hw-fallback@example.com');
    const { importId, pdfId } = await readyToStart(cookie);
    fake.read = (page) => (calls.at(-1)?.request.model === 'vision-model' ? new AiError('The AI service had a problem.', 502) : reading(page));
    expect((await start(cookie, importId, [{ fileId: pdfId, pdfPage: 1 }], { mode: 'exact', options: NO_EXTRAS })).status).toBe(202);
    await server.imports.drain();
    expect((await view(cookie, importId)).status).toBe('ready');
    expect(callsOf('read').map((c) => c.request.model)).toEqual(['vision-model', 'fallback-model']);
  });

  it('can be cancelled while it is being read, and retried later', async () => {
    const { cookie, user } = await server.signUp('hw-cancel@example.com');
    const { importId, photoId } = await readyToStart(cookie);
    let release = () => {};
    fake.hold = new Promise((resolve) => (release = resolve));
    expect((await start(cookie, importId, [{ fileId: photoId }], { mode: 'exact', options: NO_EXTRAS })).status).toBe(202);
    server.imports.kick();
    for (let i = 0; i < 200 && calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(calls).toHaveLength(1);

    const cancelled = await post(cookie, `/imports/${importId}/cancel`);
    expect(cancelled.status).toBe(200);
    await server.imports.drain();
    expect(calls[0].request.signal?.aborted).toBe(true);
    expect(await view(cookie, importId)).toMatchObject({ status: 'cancelled', pagesDone: 0 });
    expect(await usedTokens(user.id)).toBe(0);

    fake.hold = null;
    release();
    expect((await post(cookie, `/imports/${importId}/retry`)).status).toBe(202);
    await server.imports.drain();
    expect((await view(cookie, importId)).status).toBe('ready');
  });

  it('saves: keeps the files the note uses for good, and removes the rest', async () => {
    const { cookie } = await server.signUp('hw-save@example.com');
    const { importId, photoId, photoKey, pdfId, pdfKey } = await readyToStart(cookie);
    expect((await post(cookie, `/imports/${importId}/saved`, { noteId: 'note-1' })).status).toBe(409); // not read yet
    expect((await start(cookie, importId, [{ fileId: photoId }, { fileId: pdfId, pdfPage: 1 }], { options: { ...NO_EXTRAS, diagrams: true } })).status).toBe(202);
    await server.imports.drain();
    const { result } = await view(cookie, importId);
    // The photo's drawing, cut out, and its reference picture.
    const drawn = result!.diagrams.flatMap((d) => d.files);
    expect(drawn.map((f) => f.caption)).toEqual(['Your drawing (page 1)', expect.stringMatching(/^Reference picture/)]);

    const saved = await post(cookie, `/imports/${importId}/saved`, { noteId: 'note-1', keepFiles: [photoId, ...drawn.map((f) => f.fileId), randomUUID()] });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ status: 'saved', noteId: 'note-1' });
    for (const key of [photoKey, ...drawn.map((f) => f.key)]) {
      const [row] = await server.db.select().from(files).where(eq(files.key, key));
      expect(row.expiresAt).toBeNull();
    }
    // The PDF isn't in the note: removed.
    expect(await server.db.select().from(files).where(eq(files.key, pdfKey))).toEqual([]);
    expect(await server.storage.size(pdfKey)).toBeNull();
    // Saving twice is fine, and a saved import isn't offered to pick up again.
    expect((await post(cookie, `/imports/${importId}/saved`, { noteId: 'note-1' })).status).toBe(200);
    expect(((await (await get(cookie, '/imports')).json()) as { imports: unknown[] }).imports).toEqual([]);
    // Throwing the import away now leaves the note's files alone.
    expect((await post(cookie, `/imports/${importId}/discard`)).status).toBe(200);
    expect(await server.storage.size(photoKey)).not.toBeNull();
  });

  it('throws an unsaved import away with its files', async () => {
    const { cookie } = await server.signUp('hw-discard@example.com');
    const { importId, photoKey, pdfKey } = await readyToStart(cookie);
    expect((await post(cookie, `/imports/${importId}/discard`)).status).toBe(200);
    expect((await get(cookie, `/imports/${importId}`)).status).toBe(404);
    for (const key of [photoKey, pdfKey]) {
      expect(await server.storage.size(key)).toBeNull();
      expect(await server.db.select().from(files).where(eq(files.key, key))).toEqual([]);
    }
  });

  it('takes a file out of an import before it starts', async () => {
    const { cookie } = await server.signUp('hw-remove@example.com');
    const { importId, photoId, photoKey, pdfId } = await readyToStart(cookie);
    expect((await post(cookie, `/imports/${importId}/files/${photoId}/remove`)).status).toBe(200);
    expect(await server.storage.size(photoKey)).toBeNull();
    expect((await view(cookie, importId)).files.map((f) => f.id)).toEqual([pdfId]);
    // A page from a file that isn't in the import any more can't be imported.
    expect((await start(cookie, importId, [{ fileId: photoId }])).status).toBe(400);
    expect((await start(cookie, importId, [{ fileId: pdfId, pdfPage: 3 }])).status).toBe(400);
    expect((await start(cookie, importId, [{ fileId: pdfId, pdfPage: 1 }, { fileId: pdfId, pdfPage: 1 }])).status).toBe(400);
  });

  it('removes imports kept past their time', async () => {
    const { cookie } = await server.signUp('hw-expired@example.com');
    const importId = await newImport(cookie);
    await server.db.update(handwritingImports).set({ expiresAt: new Date(Date.now() - 1000).toISOString() }).where(eq(handwritingImports.id, importId));
    expect(await removeExpiredImports(server.db)).toBeGreaterThanOrEqual(1);
    expect((await get(cookie, `/imports/${importId}`)).status).toBe(404);
  });

  // Last: it stops this server's worker.
  it('picks up an import its server stopped reading', async () => {
    const { cookie } = await server.signUp('hw-recover@example.com');
    const { importId, photoId } = await readyToStart(cookie);
    fake.hold = new Promise(() => {}); // the AI never answers: the server goes away mid-way
    expect((await start(cookie, importId, [{ fileId: photoId }], { mode: 'exact', options: NO_EXTRAS })).status).toBe(202);
    for (let i = 0; i < 200 && calls.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    server.imports.stop();
    await server.imports.drain();
    // Its heartbeat stopped minutes ago.
    await server.db
      .update(handwritingImports)
      .set({ heartbeatAt: new Date(Date.now() - 10 * 60_000).toISOString() })
      .where(and(eq(handwritingImports.id, importId), eq(handwritingImports.status, 'processing')));

    // Another server (a new worker on the same database) picks it up and finishes it.
    fake.hold = null;
    const another = createImportWorker({ db: server.db, storage: server.storage, model: fakeModel, env: server.env, search: null, fetchImage });
    expect(await another.recover()).toBe(1);
    await another.drain();
    expect((await view(cookie, importId)).status).toBe('ready');
    const [row] = await server.db.select({ attempts: handwritingImports.attempts }).from(handwritingImports).where(eq(handwritingImports.id, importId));
    expect(row.attempts).toBe(2);
    another.stop();
  });
});

describe('import limits', () => {
  let limited: Server;
  let main: Server;
  beforeAll(async () => {
    limited = await createTestServer(
      {
        AI_API_KEY: 'test-key',
        HANDWRITING_IMPORTS_PER_HOUR: '2',
        HANDWRITING_MAX_FILES: '2',
        HANDWRITING_MAX_PAGES: '2',
        HANDWRITING_ACTIVE_IMPORTS: '1',
        FILE_QUOTA_MB: '1',
        MAX_IMAGE_MB: '2',
      },
      { aiModel: fakeModel },
    );
    // The helpers above talk to `server`.
    main = server;
    server = limited;
  });
  afterAll(async () => {
    server = main;
    await limited.close();
  });

  it('limits imports an hour, files, pages, imports at once and storage', async () => {
    const { cookie } = await server.signUp('hw-limits@example.com');
    const first = await readyToStart(cookie);
    expect((await post(cookie, `/imports/${first.importId}/files`, { id: randomUUID(), name: 'x.jpg', size: 10, mimeType: 'image/jpeg' })).status).toBe(413);
    const tooMany = await start(cookie, first.importId, [{ fileId: first.photoId }, { fileId: first.pdfId, pdfPage: 1 }, { fileId: first.pdfId, pdfPage: 2 }]);
    expect(tooMany.status).toBe(413);

    fake.hold = new Promise(() => {}); // the first stays being read
    expect((await start(cookie, first.importId, [{ fileId: first.photoId }], { mode: 'exact', options: NO_EXTRAS })).status).toBe(202);
    const second = await newImport(cookie);
    const image = await addFile(cookie, second, photo, 'image/jpeg');
    expect((await start(cookie, second, [{ fileId: image.id }])).status).toBe(429);
    expect((await post(cookie, '/imports', { id: randomUUID() })).status).toBe(429);
    const big = await post(cookie, `/imports/${second}/files`, { id: randomUUID(), name: 'big.jpg', size: 1.5 * MB, mimeType: 'image/jpeg' });
    expect(big.status).toBe(413);
    expect(await big.json()).toMatchObject({ error: expect.stringMatching(/storage is full/) });

    expect((await post(cookie, `/imports/${first.importId}/cancel`)).status).toBe(200);
    await server.imports.drain();
  });

  it('is off when the AI is not set up', async () => {
    const off = await createTestServer();
    const { cookie } = await off.signUp('hw-off@example.com');
    const status = await off.request('/api/handwriting', { headers: { Cookie: cookie } });
    expect(await status.json()).toMatchObject({ enabled: false });
    const id = randomUUID();
    expect((await off.request('/api/handwriting/imports', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify({ id }) })).status).toBe(200);
    const res = await off.request(`/api/handwriting/imports/${id}/start`, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify({ pages: [{ fileId: randomUUID() }] }) });
    expect(res.status).toBe(503);
    await off.close();
  });
});

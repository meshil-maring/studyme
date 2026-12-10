import { randomUUID } from 'node:crypto';

import { and, eq, sql } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Ceiling } from '../src/ai/ceiling.ts';
import { AiError, type ModelAnswer, type ModelRequest } from '../src/ai/model.ts';
import { dayOf } from '../src/ai/usage.ts';
import { aiRequests, aiUsage, files, handwritingImports } from '../src/db/schema.ts';
import type { ImageFetcher } from '../src/files/fetch-image.ts';
import type { DiagramSearch, WebImage } from '../src/handwriting/diagrams.ts';
import { removeExpiredImports, type ImportView } from '../src/handwriting/jobs.ts';
import { createImportWorker } from '../src/handwriting/worker.ts';
import { LAUNCH_PLANS } from '../src/plans/catalog.ts';
import { addSubscription, publishPlanVersion } from '../src/plans/service.ts';
import { createTestServer, IMPORT_PRICING } from './helpers.ts';

// Importing handwritten notes through the API, with a fake AI, a fake Wikimedia Commons and a fake
// downloader: files checked by their contents, pages read in the background, AI credits charged once,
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
  usage: { inputTokens: 1000, outputTokens: 500, cost: 0.001 }, // what a request really cost us: $0.001 = 1,000 micro-dollars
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

/** The AI ceiling, reached or not as a test says (its own rules are tested in ai-ceiling.test.ts). */
const RESUMES = new Date('2027-01-01T00:00:00+05:30');
const PAUSED = 'Reading handwriting is paused for the rest of the month.';
let ceilingReached = false;
const ceiling: Ceiling = {
  state: async () => ({ month: '2026-12', spentMicroUsd: 0, limitMicroUsd: 1, percent: 0, reached: ceilingReached, resumesAt: RESUMES }),
  rule: async () => (ceilingReached ? { kind: 'paused', message: PAUSED, resumesAt: RESUMES } : { kind: 'normal' }),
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
      // Haiku's prices, for what requests really cost us; the student pays IMPORT_PRICING.
      AI_MODEL_PRICES: 'smart-model=0.1/0.5,vision-model=0.1/0.5,fallback-model=0.1/0.5',
      HANDWRITING_MAX_PAGES: '5',
      HANDWRITING_IMPORTS_PER_HOUR: '100',
      MAX_IMAGE_MB: '2',
      MAX_FILE_MB: '3',
    },
    { aiModel: fakeModel, searchDiagrams: search, fetchImage, credits: IMPORT_PRICING, ceiling },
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
  ceilingReached = false;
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

/** A new student on Pro (100 AI credits a day), so whole imports fit. */
async function signUp(email: string) {
  const signedUp = await server.signUp(email);
  await addSubscription(server.db, { userId: signedUp.user.id, plan: 'pro', source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
  return signedUp;
}

/** The AI credits the student has used, every day together (requests still running included). */
async function creditsUsed(userId: string): Promise<number> {
  const rows = await server.db.select({ credits: aiUsage.credits }).from(aiUsage).where(eq(aiUsage.userId, userId));
  return rows.reduce((n, r) => n + r.credits, 0);
}

/** What the student's answered requests really cost us, in micro-dollars. */
async function realCost(userId: string): Promise<number> {
  const rows = await server.db.select({ microUsd: aiUsage.microUsd }).from(aiUsage).where(eq(aiUsage.userId, userId));
  return rows.reduce((n, r) => n + r.microUsd, 0);
}

/** Sets the AI credits the student has used today. */
const setUsed = (userId: string, credits: number) =>
  server.db
    .insert(aiUsage)
    .values({ userId, day: dayOf(), credits })
    .onConflictDoUpdate({ target: [aiUsage.userId, aiUsage.day], set: { credits } });

const callsOf = (kind: Kind) => calls.filter((c) => c.kind === kind);
const partTypes = (request: ModelRequest) => (request.messages[1].content as { type: string }[]).map((p) => p.type);

// --- tests -----------------------------------------------------------------------------------------

describe('importing handwritten notes', () => {
  it('needs a signed-in user', async () => {
    expect((await server.request('/api/handwriting')).status).toBe(401);
    expect((await server.request('/api/handwriting/imports', { method: 'POST', body: JSON.stringify({ id: randomUUID() }) })).status).toBe(401);
  });

  it('says it is set up, with its limits and the AI credits left', async () => {
    const { cookie } = await signUp('hw-status@example.com');
    const body = (await (await get(cookie, '')).json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      enabled: true,
      modes: ['exact', 'structured', 'clean', 'exam'],
      limits: { maxPages: 5, maxFiles: 20, maxImageBytes: 2 * MB, maxPdfBytes: 3 * MB, webDiagrams: true },
      usage: { used: 0, limit: 100, left: 100, rollover: null },
    });
    // 3 pages read (2 each), organised in one batch or one each (3 each), the extras (4) and up to 4 drawings (5 each).
    const estimate = (await (await post(cookie, '/estimate', { pages: 3, mode: 'exam' })).json()) as { estimate: { low: number; high: number } };
    expect(estimate.estimate).toEqual({ low: 6 + 3 + 4, high: 6 + 9 + 4 + 20 });
  });

  it('checks each file by what it really is', async () => {
    const { cookie } = await signUp('hw-files@example.com');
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
    const { cookie, user } = await signUp('hw-flow@example.com');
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
    // On Pro, which has Memories, the quiz goes into Memories too.
    expect(JSON.parse(result.tabs.find((t) => t.kind === 'quiz')!.body)).toMatchObject({ quizzes: true, memories: true });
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

    // Paid like the assistant: each request's price (3 pages read, one batch organised, the extras),
    // with what each really cost us ($0.001) logged.
    expect(done.tokensUsed).toBe(3 * 2 + 3 + 4);
    expect(await creditsUsed(user.id)).toBe(13);
    expect(await realCost(user.id)).toBe(5000);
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
    expect(await creditsUsed(user.id)).toBe(13);
  });

  it("keeps the quiz out of Memories on a plan without Memories (Starter's)", async () => {
    const { cookie, user } = await server.signUp('hw-starter@example.com');
    await addSubscription(server.db, { userId: user.id, plan: 'starter', source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
    const { importId, photoId } = await readyToStart(cookie);
    // One page with only a quiz: within Starter's 10 AI credits a day.
    expect((await start(cookie, importId, [{ fileId: photoId }], { options: { ...NO_EXTRAS, quiz: true } })).status).toBe(202);
    await server.imports.drain();
    const done = await view(cookie, importId);
    expect(done.status).toBe('ready');
    const quiz = JSON.parse(done.result!.tabs.find((t) => t.kind === 'quiz')!.body) as { quizzes: boolean; memories: boolean; questions: unknown[] };
    expect(quiz).toMatchObject({ quizzes: true, memories: false });
    expect(quiz.questions.length).toBeGreaterThan(0);
  });

  it('cuts drawings out of photos, and has the AI redraw them when no picture fits', async () => {
    const { cookie } = await signUp('hw-draw@example.com');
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
    const owner = await signUp('hw-owner@example.com');
    const other = await signUp('hw-other@example.com');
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

  it('checks the AI credits left before starting, and carries on where it stopped without charging twice', async () => {
    const { cookie, user } = await signUp('hw-tokens@example.com');
    const { importId, photoId, pdfId } = await readyToStart(cookie);
    const pages = [{ fileId: photoId }, { fileId: pdfId, pdfPage: 1 }, { fileId: pdfId, pdfPage: 2 }];

    // Typing out 3 pages costs 6 credits: it can't start with 5 left.
    await setUsed(user.id, 95);
    const refused = await start(cookie, importId, pages, { mode: 'exact', options: NO_EXTRAS });
    expect(refused.status).toBe(429);
    const why = (await refused.json()) as { error: string; resetsAt: string };
    expect(why).toMatchObject({ code: 'out_of_credits', left: 5, needed: 6, estimate: { low: 6, high: 6 } });
    expect(why.error).toMatch(
      /^This needs about 6 AI credits and you have 5 left today\. Import fewer pages, or try again after midnight India time, when your credits reset \(in (\d+ h )?\d+ min\)\.$/,
    );
    expect(new Date(why.resetsAt).getTime()).toBeGreaterThan(Date.now());
    expect(calls).toHaveLength(0);

    // With 9 left, reading and organising them fits…
    await setUsed(user.id, 91);
    const estimate = (await (await post(cookie, '/estimate', { pages: 3, mode: 'structured', options: NO_EXTRAS })).json()) as { estimate: unknown };
    expect(estimate.estimate).toEqual({ low: 9, high: 15 });
    // …but while the pages are being read, the student spends 2 elsewhere, so organising them no longer fits.
    let release = () => {};
    fake.hold = new Promise((resolve) => (release = resolve));
    expect((await start(cookie, importId, pages, { options: NO_EXTRAS })).status).toBe(202);
    server.imports.kick();
    for (let i = 0; i < 200 && callsOf('read').length < 3; i++) await new Promise((r) => setTimeout(r, 10));
    expect(callsOf('read')).toHaveLength(3);
    await server.db
      .update(aiUsage)
      .set({ credits: sql`${aiUsage.credits} + 2` })
      .where(and(eq(aiUsage.userId, user.id), eq(aiUsage.day, dayOf())));
    fake.hold = null;
    release();
    await server.imports.drain();
    const stopped = await view(cookie, importId);
    expect(stopped).toMatchObject({ status: 'failed', errorCode: 'out_of_tokens', pagesDone: 3, tokensUsed: 6 });
    expect(stopped.error).toMatch(/aren't enough AI credits left today/);
    expect(callsOf('organize')).toHaveLength(0);
    // Each page's price, taken once.
    expect(await creditsUsed(user.id)).toBe(91 + 2 + 6);

    // The next day: only what was left is done, and paid for.
    await setUsed(user.id, 0);
    expect((await post(cookie, `/imports/${importId}/retry`)).status).toBe(202);
    await server.imports.drain();
    expect(await view(cookie, importId)).toMatchObject({ status: 'ready', tokensUsed: 9 });
    expect(callsOf('read')).toHaveLength(3);
    expect(callsOf('organize')).toHaveLength(1);
    expect(await creditsUsed(user.id)).toBe(3);
    // A retry of an import that is done does nothing.
    expect((await post(cookie, `/imports/${importId}/retry`)).status).toBe(409);
  });

  it('stops at the AI ceiling, keeping the pages read, and carries on once it lifts without charging twice', async () => {
    const { cookie, user } = await signUp('hw-ceiling@example.com');
    const { importId, photoId } = await readyToStart(cookie);
    // The month's AI budget runs out while the page is being read: organising it is paused.
    fake.read = (page) => {
      ceilingReached = true;
      return reading(page);
    };
    expect((await start(cookie, importId, [{ fileId: photoId }], { options: NO_EXTRAS })).status).toBe(202);
    await server.imports.drain();
    const stopped = await view(cookie, importId);
    expect(stopped).toMatchObject({ status: 'failed', errorCode: 'ai_paused', pagesDone: 1, tokensUsed: 2 });
    expect(stopped.error).toBe(`${PAUSED} What was read so far is kept: carry on then, without paying for it again.`);
    expect(callsOf('organize')).toHaveLength(0);
    expect(await creditsUsed(user.id)).toBe(2);

    // Until it lifts, the import can't be carried on, and no new one can be made.
    const refused = await post(cookie, `/imports/${importId}/retry`);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: PAUSED, code: 'ai_paused', resumesAt: RESUMES.toISOString() });
    expect((await post(cookie, '/imports', { id: randomUUID() })).status).toBe(503);

    // Next month: only what was left is done, and paid for.
    ceilingReached = false;
    fake.read = reading;
    expect((await post(cookie, `/imports/${importId}/retry`)).status).toBe(202);
    await server.imports.drain();
    expect(await view(cookie, importId)).toMatchObject({ status: 'ready', tokensUsed: 5 });
    expect(callsOf('read')).toHaveLength(1);
    expect(callsOf('organize')).toHaveLength(1);
    expect(await creditsUsed(user.id)).toBe(5);
  });

  it('finishes without its summary when the AI ceiling is reached after organising', async () => {
    const { cookie } = await signUp('hw-ceiling-extras@example.com');
    const { importId, photoId } = await readyToStart(cookie);
    const organize = fake.organize;
    fake.organize = (pages) => {
      ceilingReached = true;
      return organize(pages);
    };
    try {
      expect((await start(cookie, importId, [{ fileId: photoId }], { options: { ...NO_EXTRAS, summary: true } })).status).toBe(202);
      await server.imports.drain();
    } finally {
      fake.organize = organize;
    }
    const done = await view(cookie, importId);
    expect(done.status).toBe('ready');
    expect(done.result!.extrasNote).toBe('The AI paused for the rest of the month before the summary, key points and questions could be made.');
    expect(callsOf('extras')).toHaveLength(0);
  });

  it('tells the student about a page that could not be read, and keeps the rest', async () => {
    const { cookie, user } = await signUp('hw-badpage@example.com');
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
    expect(await creditsUsed(user.id)).toBe(2);
    expect(await realCost(user.id)).toBe(1000);
  });

  it('stops when the AI is down, and gives the AI credits back', async () => {
    const { cookie, user } = await signUp('hw-down@example.com');
    const { importId, photoId } = await readyToStart(cookie);
    fake.read = () => new AiError('The AI assistant is not available right now. Please try again later.', 503);
    expect((await start(cookie, importId, [{ fileId: photoId }])).status).toBe(202);
    await server.imports.drain();
    expect(await view(cookie, importId)).toMatchObject({ status: 'failed', errorCode: 'ai_unavailable', error: expect.stringMatching(/not available/) });
    expect(await creditsUsed(user.id)).toBe(0);
    // It was tried on the fallback model too.
    expect(callsOf('read').map((c) => c.request.model)).toEqual(['vision-model', 'fallback-model']);
  });

  it('reads a page on the fallback model when the vision model fails', async () => {
    const { cookie } = await signUp('hw-fallback@example.com');
    const { importId, pdfId } = await readyToStart(cookie);
    fake.read = (page) => (calls.at(-1)?.request.model === 'vision-model' ? new AiError('The AI service had a problem.', 502) : reading(page));
    expect((await start(cookie, importId, [{ fileId: pdfId, pdfPage: 1 }], { mode: 'exact', options: NO_EXTRAS })).status).toBe(202);
    await server.imports.drain();
    expect((await view(cookie, importId)).status).toBe('ready');
    expect(callsOf('read').map((c) => c.request.model)).toEqual(['vision-model', 'fallback-model']);
  });

  /** A cut-off answer: the provider charges for it, though it can't be used. */
  const cutOff = () =>
    new AiError("The AI's answer was cut off before the end.", 502, false, { usage: { inputTokens: 900, outputTokens: 4000, cost: 0.002 } });
  /** A student's logged page reads, oldest first. */
  const readsOf = (userId: string) =>
    server.db
      .select({ model: aiRequests.model, status: aiRequests.status, inputTokens: aiRequests.inputTokens, cost: aiRequests.cost })
      .from(aiRequests)
      .where(and(eq(aiRequests.userId, userId), eq(aiRequests.action, 'handwriting-import:read')))
      .orderBy(aiRequests.id);

  it("logs what the vision model's cut-off answer cost before the fallback model read the page", async () => {
    const { cookie, user } = await signUp('hw-fallback-paid@example.com');
    const { importId, pdfId } = await readyToStart(cookie);
    fake.read = (page) => (calls.at(-1)?.request.model === 'vision-model' ? cutOff() : reading(page));
    expect((await start(cookie, importId, [{ fileId: pdfId, pdfPage: 1 }], { mode: 'exact', options: NO_EXTRAS })).status).toBe(202);
    await server.imports.drain();
    expect((await view(cookie, importId)).status).toBe('ready');
    expect(await readsOf(user.id)).toEqual([
      { model: 'vision-model', status: 'error', inputTokens: 900, cost: 0.002 },
      { model: 'fallback-model', status: 'ok', inputTokens: 1000, cost: 0.001 },
    ]);
    // The student paid for the page once (2 credits), whichever model read it.
    expect(await creditsUsed(user.id)).toBe(2);
  });

  it('logs what both models charged when neither could read the page, and charges the student nothing', async () => {
    const { cookie, user } = await signUp('hw-both-paid@example.com');
    const { importId, pdfId } = await readyToStart(cookie);
    fake.read = () => cutOff();
    expect((await start(cookie, importId, [{ fileId: pdfId, pdfPage: 1 }], { mode: 'exact', options: NO_EXTRAS })).status).toBe(202);
    await server.imports.drain();
    const reads = await readsOf(user.id);
    expect(new Set(reads.map((r) => r.model))).toEqual(new Set(['vision-model', 'fallback-model']));
    expect(reads.every((r) => r.status === 'error' && r.inputTokens === 900 && r.cost === 0.002)).toBe(true);
    expect(await creditsUsed(user.id)).toBe(0);
  });

  it('can be cancelled while it is being read, and retried later', async () => {
    const { cookie, user } = await signUp('hw-cancel@example.com');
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
    expect(await creditsUsed(user.id)).toBe(0);

    fake.hold = null;
    release();
    expect((await post(cookie, `/imports/${importId}/retry`)).status).toBe(202);
    await server.imports.drain();
    expect((await view(cookie, importId)).status).toBe('ready');
  });

  it('saves: keeps the files the note uses for good, and removes the rest', async () => {
    const { cookie } = await signUp('hw-save@example.com');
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
    const { cookie } = await signUp('hw-discard@example.com');
    const { importId, photoKey, pdfKey } = await readyToStart(cookie);
    expect((await post(cookie, `/imports/${importId}/discard`)).status).toBe(200);
    expect((await get(cookie, `/imports/${importId}`)).status).toBe(404);
    for (const key of [photoKey, pdfKey]) {
      expect(await server.storage.size(key)).toBeNull();
      expect(await server.db.select().from(files).where(eq(files.key, key))).toEqual([]);
    }
  });

  it('takes a file out of an import before it starts', async () => {
    const { cookie } = await signUp('hw-remove@example.com');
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
    const { cookie } = await signUp('hw-expired@example.com');
    const importId = await newImport(cookie);
    await server.db.update(handwritingImports).set({ expiresAt: new Date(Date.now() - 1000).toISOString() }).where(eq(handwritingImports.id, importId));
    expect(await removeExpiredImports(server.db)).toBeGreaterThanOrEqual(1);
    expect((await get(cookie, `/imports/${importId}`)).status).toBe(404);
  });

  // Last: it stops this server's worker.
  it('picks up an import its server stopped reading', async () => {
    const { cookie } = await signUp('hw-recover@example.com');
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
        MAX_IMAGE_MB: '2',
      },
      { aiModel: fakeModel },
    );
    // A 1 MB Free plan, so a small file fills it.
    await publishPlanVersion(limited.db, 'free', { ...LAUNCH_PLANS.free, storageMb: 1 }, { by: 'test' });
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
    expect(await big.json()).toMatchObject({ error: expect.stringMatching(/of your Free plan's 1 MB of file storage is left/), code: 'storage_full', limitBytes: MB });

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

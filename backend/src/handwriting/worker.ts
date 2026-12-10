import { and, eq, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { PDFDocument } from 'pdf-lib';

import { AiPaused, type Ceiling } from '../ai/ceiling.ts';
import { AiError, type AiModel } from '../ai/model.ts';
import type { Db } from '../db/client.ts';
import { handwritingImportPages, handwritingImports } from '../db/schema.ts';
import type { Env } from '../env.ts';
import type { ImageFetcher } from '../files/fetch-image.ts';
import type { FileStorage } from '../files/storage.ts';
import { ask, OutOfTokens, type Ask } from './ai.ts';
import { pageChecks } from './checks.ts';
import {
  cropFile,
  diagramMarkup,
  DRAW_MAX_TOKENS,
  drawingMessages,
  findWebPicture,
  MAX_DIAGRAMS,
  parseDrawing,
  storeImportFile,
  WEB_PROVIDER,
  type DiagramSearch,
} from './diagrams.ts';
import { hasFeature } from '../plans/features.ts';
import { planOf } from '../plans/service.ts';
import { EXTRAS_MAX_TOKENS, extrasMessages, outOfMemories, parseExtras, wantsExtras } from './extras.ts';
import { loadPdf, pdfPage } from './files.ts';
import { cutOut, preparePhoto } from './images.ts';
import { partsOf, readingOf, type ImportFileRow, type ImportPageRow, type ImportRow } from './jobs.ts';
import { importOptions, readResult, type ImportMode, type ImportOptions, type ImportResult, type PageReading, type ResultFile, type ReviewItem } from './modes.ts';
import { keepMarks, organizeBatches, organizeMaxTokens, organizeMessages, parseOrganized } from './organize.ts';
import { parseReading, READ_MAX_TOKENS, readingMessages, type PageInput } from './reading.ts';

// Reads imports in the background, inside the server: the request that starts one only queues it
// (handwriting_imports.status = 'queued'), so the API never waits for the AI. Each import goes
// through the stages the app shows: preparing → reading (page by page, a few at a time) →
// organizing → checking → finishing (summary, tabs, drawings) → ready.
//
// Everything done is saved as it is done, so an import that stops (cancelled, out of AI credits, the
// AI down or paused at the AI ceiling, the server restarted) carries on from there when it is retried or picked up again, and
// no page is paid for twice. While one runs it updates heartbeat_at; one whose heartbeat stops
// (its server went away) is queued again by recover().

/** How often a running import says it is still alive, and how long before it counts as stopped. */
const HEARTBEAT_MS = 15_000;
export const STALE_MS = 2 * 60_000;
/** Pages of one import read at the same time. */
const PAGE_PARALLEL = 3;
/** Tries per page or step when the AI's answer came out garbled or the AI had a hiccup. */
const TRIES = 2;
/** Times an import may be picked up before it is given up on (one that keeps stopping the server). */
const MAX_ATTEMPTS = 5;

const OUT_OF_TOKENS =
  "There aren't enough AI credits left today for the next step. What was read so far is kept: try again after midnight India time, when your credits reset, to finish without paying for it again.";

export type WorkerDeps = {
  db: Db;
  storage: FileStorage;
  model: AiModel;
  env: Env;
  /** Finds reference pictures for drawings; null when HANDWRITING_WEB_DIAGRAMS is off. */
  search: DiagramSearch | null;
  fetchImage: ImageFetcher;
  /** The AI ceiling (src/ai/ceiling.ts): once it is reached, imports stop until the month ends. */
  ceiling?: Ceiling;
};

export type ImportWorker = {
  /** Starts queued imports, up to HANDWRITING_CONCURRENCY at a time. */
  kick(): void;
  /** Stops the AI requests of an import being read here (it has been cancelled). */
  cancel(importId: string): void;
  /** Resolves once nothing is queued or being read (for tests, and shutting down). */
  drain(): Promise<void>;
  /** Queues again imports whose server stopped while reading them, then starts them. Returns how many. */
  recover(staleMs?: number): Promise<number>;
  stop(): void;
};

/** The import was cancelled (or discarded) while it was being read. */
class Cancelled extends Error {}

/** Why an import stopped, for the student, and a code for the app to offer the right next step. */
class Stopped extends Error {
  constructor(
    message: string,
    readonly code: 'out_of_tokens' | 'ai_paused' | 'ai_unavailable' | 'unreadable' | 'internal',
  ) {
    super(message);
  }
}

const now = () => new Date().toISOString();

/** Errors that stop the whole import, not just one page. */
const isFatal = (error: unknown, signal: AbortSignal) =>
  signal.aborted ||
  error instanceof Cancelled ||
  error instanceof OutOfTokens ||
  error instanceof AiPaused ||
  error instanceof Stopped ||
  (error instanceof AiError && error.status === 503);

type Job = {
  row: ImportRow;
  mode: ImportMode;
  options: ImportOptions;
  signal: AbortSignal;
  files: Map<string, ImportFileRow>;
  pdfs: Map<string, Promise<PDFDocument>>;
};

export function createImportWorker(deps: WorkerDeps): ImportWorker {
  const { db, storage, model, env } = deps;
  const ai = env.ai;
  const active = new Map<string, { run: Promise<void>; controller: AbortController }>();
  let stopped = false;
  let pumping: Promise<void> | null = null;
  let again = false;

  // --- the queue -------------------------------------------------------------------------------

  /** Takes the oldest queued import, so two servers never read the same one. */
  async function claim(): Promise<string | null> {
    const result = await db.execute<{ id: string }>(sql`
      UPDATE handwriting_imports
         SET status = 'processing', attempts = attempts + 1, heartbeat_at = now(),
             started_at = coalesce(started_at, now()), updated_at = now()
       WHERE id = (SELECT id FROM handwriting_imports WHERE status = 'queued'
                    ORDER BY updated_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id`);
    return result.rows[0]?.id ?? null;
  }

  function pump(): Promise<void> {
    if (pumping) {
      again = true;
      return pumping;
    }
    pumping = (async () => {
      try {
        do {
          again = false;
          while (!stopped && active.size < env.handwriting.concurrency) {
            const id = await claim().catch((error: unknown) => {
              console.error('Could not take a handwriting import from the queue:', error);
              return null;
            });
            if (!id) break;
            const controller = new AbortController();
            const run = processImport(id, controller.signal)
              .catch((error: unknown) => console.error('Handwriting import stopped unexpectedly:', error))
              .finally(() => {
                active.delete(id);
                void pump();
              });
            active.set(id, { run, controller });
          }
        } while (again && !stopped);
      } finally {
        pumping = null;
      }
    })();
    return pumping;
  }

  // --- one import --------------------------------------------------------------------------------

  async function processImport(id: string, signal: AbortSignal): Promise<void> {
    const beat = setInterval(() => {
      void db
        .update(handwritingImports)
        .set({ heartbeatAt: now() })
        .where(and(eq(handwritingImports.id, id), eq(handwritingImports.status, 'processing')))
        .catch(() => undefined);
    }, HEARTBEAT_MS);
    beat.unref?.();
    try {
      await run(id, signal);
    } catch (error) {
      if (error instanceof Cancelled || signal.aborted) return;
      let stop: Stopped;
      if (error instanceof Stopped) stop = error;
      else if (error instanceof OutOfTokens) stop = new Stopped(OUT_OF_TOKENS, 'out_of_tokens');
      else if (error instanceof AiPaused) stop = new Stopped(`${error.message} What was read so far is kept: carry on then, without paying for it again.`, 'ai_paused');
      else if (error instanceof AiError) stop = new Stopped(error.message, 'ai_unavailable');
      else {
        console.error('Handwriting import failed:', error);
        stop = new Stopped('Something went wrong while reading your pages. Try again.', 'internal');
      }
      await db
        .update(handwritingImports)
        .set({ status: 'failed', stage: null, error: stop.message, errorCode: stop.code, heartbeatAt: null, finishedAt: now(), updatedAt: now() })
        .where(and(eq(handwritingImports.id, id), eq(handwritingImports.status, 'processing')))
        .catch((e: unknown) => console.error('Could not mark a handwriting import as failed:', e));
    } finally {
      clearInterval(beat);
    }
  }

  /** Moves the import to a stage; Cancelled when it is no longer being read. */
  async function stage(id: string, name: string) {
    const rows = await db
      .update(handwritingImports)
      .set({ stage: name, heartbeatAt: now(), updatedAt: now() })
      .where(and(eq(handwritingImports.id, id), eq(handwritingImports.status, 'processing')))
      .returning({ id: handwritingImports.id });
    if (rows.length === 0) throw new Cancelled();
  }

  async function stillRunning(job: Job) {
    if (job.signal.aborted) throw new Cancelled();
    const [row] = await db.select({ status: handwritingImports.status }).from(handwritingImports).where(eq(handwritingImports.id, job.row.id));
    if (row?.status !== 'processing') throw new Cancelled();
  }

  /** Adds a request's price (AI credits) and what it really cost us (micro-dollars) to its import. */
  const addCost = (id: string, cost: number, credits: number) =>
    db
      .update(handwritingImports)
      .set({ costMicroUsd: sql`${handwritingImports.costMicroUsd} + ${cost}`, credits: sql`${handwritingImports.credits} + ${credits}` })
      .where(eq(handwritingImports.id, id));

  const saveResult = (id: string, result: ImportResult) =>
    db.update(handwritingImports).set({ result, updatedAt: now() }).where(eq(handwritingImports.id, id));

  const updatePage = (page: ImportPageRow, set: PgUpdateSetSource<typeof handwritingImportPages>) =>
    db
      .update(handwritingImportPages)
      .set({ ...set, updatedAt: now() })
      .where(and(eq(handwritingImportPages.importId, page.importId), eq(handwritingImportPages.position, page.position)));

  /** One AI request for this import, tried again once if the answer came out garbled or the AI had a hiccup. */
  async function askAi<T>(job: Job, request: Omit<Ask<T>, 'userId'>): Promise<{ value: T; cost: number; credits: number }> {
    let last: unknown;
    for (let i = 0; i < TRIES; i++) {
      await stillRunning(job);
      try {
        const answer = await ask(
          { db, model, config: ai, ceiling: deps.ceiling },
          { ...request, userId: job.row.userId, request: { ...request.request, signal: job.signal } },
        );
        await addCost(job.row.id, answer.cost, answer.credits);
        return answer;
      } catch (error) {
        if (job.signal.aborted) throw new Cancelled();
        last = error;
        if (!(error instanceof AiError) || !error.retryable) throw error;
      }
    }
    throw last;
  }

  async function run(id: string, signal: AbortSignal) {
    const [row] = await db.select().from(handwritingImports).where(eq(handwritingImports.id, id));
    if (!row || row.status !== 'processing') throw new Cancelled();
    if (row.attempts > MAX_ATTEMPTS) {
      throw new Stopped('This import kept stopping before it finished. Try importing fewer pages at a time.', 'internal');
    }
    const parts = await partsOf(db, id);
    const job: Job = {
      row,
      mode: row.mode as ImportMode,
      options: importOptions.parse(row.options ?? {}),
      signal,
      files: new Map(parts.files.map((f) => [f.id, f])),
      pdfs: new Map(),
    };

    // Pages are made ready one at a time, as each is read, so a long import never holds them all.
    await stage(id, 'preparing');
    await stage(id, 'reading');
    await readPages(job, parts.pages.filter((p) => p.status !== 'done'));
    let pages = (await partsOf(db, id)).pages;
    if (!pages.some((p) => p.status === 'done')) {
      const reason = pages.find((p) => p.error)?.error;
      throw new Stopped(`None of the pages could be read.${reason ? ` ${reason}` : ''}`, 'unreadable');
    }

    if (job.mode !== 'exact') {
      await stage(id, 'organizing');
      await organizePages(job, pages);
      pages = (await partsOf(db, id)).pages;
    }

    await stage(id, 'checking');
    const checks = pages.flatMap((p) =>
      pageChecks({ number: p.position + 1, status: p.status, error: p.error, reading: readingOf(p), organized: p.organized }, job.mode),
    );

    await stage(id, 'finishing');
    let result = readResult(row.result);
    if (!result.extrasDone) result = await makeExtras(job, pages, result);
    if (!result.diagramsDone) result = await makeDiagrams(job, pages, result);
    result = { ...result, language: mainLanguage(pages), checks: [...checks, ...resultChecks(result)] };

    const done = await db
      .update(handwritingImports)
      .set({ status: 'ready', stage: null, result, heartbeatAt: null, finishedAt: now(), updatedAt: now() })
      .where(and(eq(handwritingImports.id, id), eq(handwritingImports.status, 'processing')))
      .returning({ id: handwritingImports.id });
    if (done.length === 0) throw new Cancelled();
  }

  // --- reading -------------------------------------------------------------------------------------

  async function readPages(job: Job, pending: ImportPageRow[]) {
    const queue = [...pending];
    let fatal: unknown = null;
    /** Pages being read right now (each has its price taken, given back if it fails). */
    let reading = 0;
    const lanes = Array.from({ length: Math.min(PAGE_PARALLEL, queue.length) }, async () => {
      while (fatal === null && queue.length > 0) {
        const page = queue.shift()!;
        reading++;
        let error: unknown = null;
        try {
          await readPage(job, page);
        } catch (thrown) {
          error = thrown ?? new Error('Unknown error');
        } finally {
          reading--;
        }
        if (error === null) continue;
        // No room for this page's price while other pages are being read: this lane stops and the
        // page waits, in case one of them fails and gives its credits back. The import only stops
        // when nothing else is being read.
        if (error instanceof OutOfTokens && reading > 0) {
          queue.unshift(page);
          break;
        }
        if (isFatal(error, job.signal)) {
          fatal ??= error;
          break;
        }
        if (!(error instanceof AiError)) console.error('Could not read a handwritten page:', error);
        await updatePage(page, {
          status: 'failed',
          error: error instanceof AiError ? `This page could not be read: ${error.message}` : 'This page could not be read.',
          attempts: sql`${handwritingImportPages.attempts} + 1`,
        });
      }
    });
    await Promise.all(lanes);
    if (fatal !== null) throw fatal;
  }

  async function pageInput(job: Job, page: ImportPageRow): Promise<{ input: PageInput; size: { width: number; height: number } | null; cropped: boolean }> {
    const file = job.files.get(page.fileId);
    if (!file?.fileKey) throw new AiError('Its file is no longer stored.');
    const key = file.fileKey;
    if (file.kind === 'pdf') {
      let doc = job.pdfs.get(file.id);
      if (!doc) {
        doc = storage.read(key).then((bytes) => {
          if (!bytes) throw new AiError('Its file is no longer stored.');
          return loadPdf(bytes);
        });
        job.pdfs.set(file.id, doc);
      }
      return { input: { kind: 'pdf', pdf: await pdfPage(await doc, page.pdfPage ?? 1) }, size: null, cropped: false };
    }
    const bytes = await storage.read(key);
    if (!bytes) throw new AiError('Its file is no longer stored.');
    const photo = await preparePhoto(bytes);
    return { input: { kind: 'image', jpeg: photo.bytes }, size: { width: photo.width, height: photo.height }, cropped: photo.cropped };
  }

  async function readPage(job: Job, page: ImportPageRow) {
    await stillRunning(job);
    const number = page.position + 1;
    const { input, size, cropped } = await pageInput(job, page);
    const { value, cost } = await askAi(job, {
      action: 'handwriting-import:read',
      request: { model: ai.visionModel, messages: readingMessages(input, { page: number, pages: job.row.pageCount }, job.options), maxTokens: READ_MAX_TOKENS },
      parse: (text) => parseReading(text, number),
    });
    const reading: PageReading = { ...value, cropped };
    // Each drawing cut out of the photo, to keep the student's own drawing in the note.
    if (input.kind === 'image' && size) {
      for (const diagram of reading.diagrams) {
        if (!diagram.box) continue;
        try {
          const crop = await cutOut(input.jpeg, diagram.box, size);
          if (crop) {
            diagram.crop = await storeImportFile(
              { db, storage },
              job.row.userId,
              crop,
              'image/jpeg',
              { expiresAt: job.row.expiresAt },
            );
          }
        } catch (error) {
          console.error('Could not cut a drawing out of a page:', error);
        }
      }
    }
    await updatePage(page, {
      status: 'done',
      reading,
      error: null,
      attempts: sql`${handwritingImportPages.attempts} + 1`,
      costMicroUsd: sql`${handwritingImportPages.costMicroUsd} + ${cost}`,
    });
    await db
      .update(handwritingImports)
      .set({
        pagesDone: sql`(SELECT count(*) FROM handwriting_import_pages WHERE import_id = ${job.row.id} AND status = 'done')`,
        updatedAt: now(),
      })
      .where(eq(handwritingImports.id, job.row.id));
  }

  // --- organising ----------------------------------------------------------------------------------

  async function organizePages(job: Job, pages: ImportPageRow[]) {
    const mode = job.mode as Exclude<ImportMode, 'exact'>;
    const todo = pages
      .filter((p) => p.status === 'done' && p.organized === null)
      .map((p) => ({ row: p, number: p.position + 1, text: readingOf(p)?.text ?? '' }));
    if (todo.length === 0) return;
    // What the note says just before the first page to organise, so it carries on from there.
    const previous = pages.filter((p) => p.position < todo[0].row.position && p.status === 'done').pop();
    let before = (previous?.organized ?? (previous ? readingOf(previous)?.text : '') ?? '').slice(-600);

    for (const batch of organizeBatches(todo)) {
      const written = batch.filter((p) => p.text.trim() !== '');
      let organized = new Map<number, string>();
      let failure: string | null = null;
      if (written.length > 0) {
        try {
          const numbers = written.map((p) => p.number);
          const { value } = await askAi(job, {
            action: 'handwriting-import:organize',
            request: {
              model: ai.model,
              messages: organizeMessages(mode, job.options, written, { title: job.row.title, pageCount: job.row.pageCount, before }),
              maxTokens: organizeMaxTokens(written.length),
            },
            parse: (text) => {
              const map = parseOrganized(text, numbers);
              if (map.size === 0) throw new AiError("The AI's answer came out garbled.", 502, true);
              return map;
            },
          });
          organized = value;
        } catch (error) {
          if (isFatal(error, job.signal)) throw error;
          if (!(error instanceof AiError)) console.error('Could not organise handwritten pages:', error);
          failure = 'This page is shown as it was read: it could not be organised.';
        }
      }
      for (const page of batch) {
        const text = organized.get(page.number);
        if (text?.trim()) {
          await updatePage(page.row, { organized: keepMarks(page.text, text), error: null });
          before = text.slice(-600);
        } else {
          // Kept as read: a blank page, or one the AI couldn't organise (the checks say so).
          await updatePage(page.row, { organized: page.text, error: page.text.trim() ? (failure ?? 'This page is shown as it was read: it was left out when the note was organised.') : null });
          if (page.text.trim()) before = page.text.slice(-600);
        }
      }
    }
  }

  // --- finishing -----------------------------------------------------------------------------------

  const noteText = (pages: ImportPageRow[]) =>
    pages
      .map((p) => p.organized ?? readingOf(p)?.text ?? '')
      .filter((t) => t.trim())
      .join('\n\n');

  async function makeExtras(job: Job, pages: ImportPageRow[], result: ImportResult): Promise<ImportResult> {
    const note = noteText(pages);
    let next: ImportResult = { ...result, extrasDone: true, extrasNote: '' };
    if (wantsExtras(job.options, job.mode) && note.trim()) {
      try {
        const { value } = await askAi(job, {
          action: 'handwriting-import:extras',
          request: { model: ai.model, messages: extrasMessages(job.mode, job.options, note, job.row.title), maxTokens: EXTRAS_MAX_TOKENS, json: true },
          parse: (text) => parseExtras(text, job.options, job.mode),
        });
        // Its quiz goes into Memories only on a plan with Memories (src/plans/features.ts).
        const memories = hasFeature((await planOf(db, job.row.userId)).plan, 'memories');
        next = { ...next, title: value.title, summary: value.summary, tabs: memories ? value.tabs : outOfMemories(value.tabs) };
      } catch (error) {
        if (error instanceof Cancelled || job.signal.aborted) throw new Cancelled();
        if (!(error instanceof AiError) && !(error instanceof OutOfTokens) && !(error instanceof AiPaused)) {
          console.error('Could not make the extras of an import:', error);
        }
        next.extrasNote =
          error instanceof OutOfTokens
            ? 'You ran out of AI credits before the summary, key points and questions could be made.'
            : error instanceof AiPaused
              ? 'The AI paused for the rest of the month before the summary, key points and questions could be made.'
              : 'The summary, key points and questions could not be made this time.';
      }
    }
    await saveResult(job.row.id, next);
    return next;
  }

  async function makeDiagrams(job: Job, pages: ImportPageRow[], result: ImportResult): Promise<ImportResult> {
    const next: ImportResult = { ...result, diagrams: [...result.diagrams] };
    const done = new Set(next.diagrams.map((d) => d.id));
    let canDraw = true;
    for (const diagram of pages.flatMap((p) => (p.status === 'done' ? (readingOf(p)?.diagrams ?? []) : []))) {
      if (done.has(diagram.id)) continue;
      await stillRunning(job);
      const crop = cropFile(diagram);
      let web: ResultFile | null = null;
      let credit: (typeof next.diagrams)[number]['credit'] = null;
      let svg: string | null = null;
      const improved = next.diagrams.filter((d) => d.source !== 'page').length;
      if (job.options.diagrams && improved < MAX_DIAGRAMS) {
        if (deps.search) {
          const found = await findWebPicture(
            { db, storage, search: deps.search, fetchImage: deps.fetchImage, maxImageBytes: env.files.maxImageBytes },
            job.row.userId,
            diagram,
            job.row.expiresAt,
          ).catch((error: unknown) => {
            console.error('Could not find a reference picture:', error);
            return null;
          });
          if (found) ({ file: web, credit } = found);
        }
        if (!web && canDraw) {
          try {
            const cropBytes = diagram.crop ? await storage.read(diagram.crop.key) : null;
            const { value } = await askAi(job, {
              action: 'handwriting-import:draw',
              request: { model: cropBytes ? ai.visionModel : ai.model, messages: drawingMessages(diagram, cropBytes), maxTokens: DRAW_MAX_TOKENS },
              parse: parseDrawing,
            });
            svg = value;
          } catch (error) {
            if (error instanceof Cancelled || job.signal.aborted) throw new Cancelled();
            // Out of AI credits, or paused at the AI ceiling: the rest keep the student's own drawing.
            if (error instanceof OutOfTokens || error instanceof AiPaused) canDraw = false;
            else if (!(error instanceof AiError)) console.error('Could not redraw a drawing:', error);
          }
        }
      }
      next.diagrams.push({
        id: diagram.id,
        page: diagram.page,
        description: diagram.description,
        source: web ? 'web' : svg ? 'svg' : 'page',
        markup: diagramMarkup(diagram, { crop, web, svg }),
        files: [crop, web].filter((f): f is ResultFile => f !== null),
        credit,
      });
      await saveResult(job.row.id, next);
    }
    next.diagramsDone = true;
    await saveResult(job.row.id, next);
    return next;
  }

  // --- the worker ----------------------------------------------------------------------------------

  return {
    kick() {
      if (!stopped) void pump();
    },
    cancel(importId) {
      active.get(importId)?.controller.abort();
    },
    async drain() {
      for (;;) {
        await pump();
        const runs = [...active.values()].map((a) => a.run);
        if (runs.length === 0) return;
        await Promise.allSettled(runs);
      }
    },
    async recover(staleMs = STALE_MS) {
      const mine = [...active.keys()];
      const result = await db.execute<{ id: string }>(sql`
        UPDATE handwriting_imports SET status = 'queued', updated_at = now()
         WHERE status = 'processing'
           AND (heartbeat_at IS NULL OR heartbeat_at < ${new Date(Date.now() - staleMs).toISOString()})
           ${mine.length > 0 ? sql`AND id NOT IN (${sql.join(mine.map((id) => sql`${id}`), sql`, `)})` : sql``}
        RETURNING id`);
      if (!stopped) void pump();
      return result.rows.length;
    },
    stop() {
      stopped = true;
      for (const { controller } of active.values()) controller.abort();
    },
  };
}

/** The language most pages are in. */
function mainLanguage(pages: ImportPageRow[]): string {
  const counts = new Map<string, number>();
  for (const p of pages) {
    const language = readingOf(p)?.language;
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/** What to check about the extras and the drawings. */
function resultChecks(result: ImportResult): ReviewItem[] {
  const items: ReviewItem[] = [];
  if (result.extrasNote) items.push({ kind: 'missing', page: null, message: result.extrasNote });
  for (const d of result.diagrams) {
    if (d.source === 'svg') {
      items.push({ kind: 'diagram', page: d.page, message: 'A drawing on this page was redrawn by AI: check its labels against the page.' });
    } else if (d.source === 'web') {
      items.push({
        kind: 'diagram',
        page: d.page,
        message: `A reference picture from ${WEB_PROVIDER} was added for a drawing on this page. It shows the topic, not your own drawing.`,
      });
    }
  }
  return items;
}

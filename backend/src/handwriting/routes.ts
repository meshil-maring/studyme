import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { ceilingView, type Ceiling, type CeilingRule } from '../ai/ceiling.ts';
import { balanceOf, usageView } from '../ai/credits.ts';
import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import { estimateCredits, workFor } from './estimate.ts';
import { MAX_PDF_PAGES } from './files.ts';
import {
  addFile,
  cancelImport,
  completeFile,
  createImport,
  discardImport,
  ImportError,
  listImports,
  markSaved,
  removeFile,
  retryImport,
  startImport,
  viewOf,
  type ImportDeps,
} from './jobs.ts';
import { IMPORT_MODES, importMode, importOptions } from './modes.ts';
import type { ImportWorker } from './worker.ts';

/** The app's ids for imports and their files (UUIDs). */
const id = z.string().regex(/^[A-Za-z0-9-]{8,100}$/);

const createRequest = z.object({
  id,
  title: z.string().trim().max(200).optional(),
  folderId: z.string().max(100).nullable().optional(),
});

const fileRequest = z.object({
  id,
  name: z.string().max(500).default(''),
  size: z.number().int().min(1),
  mimeType: z.string().max(100),
});

const startRequest = z.object({
  pages: z
    .array(z.object({ fileId: id, pdfPage: z.number().int().min(1).max(MAX_PDF_PAGES).optional() }))
    .min(1, 'Add at least one page.')
    .max(MAX_PDF_PAGES),
  mode: importMode.default('structured'),
  options: importOptions,
  title: z.string().trim().max(200).optional(),
  folderId: z.string().max(100).nullable().optional(),
});

const estimateRequest = z.object({
  pages: z.number().int().min(1).max(MAX_PDF_PAGES),
  mode: importMode.default('structured'),
  options: importOptions,
});

const savedRequest = z.object({
  noteId: z.string().min(1).max(100),
  keepFiles: z.array(id).max(500).default([]),
});

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const message = parsed.error.issues.find((i) => i.code === 'custom' || i.code === 'too_small')?.message;
    throw new ImportError(message && !message.startsWith('Too small') ? message : 'Something in the request is missing or wrong.', 400);
  }
  return parsed.data;
}

function param(c: Context, name: string): string {
  const value = c.req.param(name) ?? '';
  if (!id.safeParse(value).success) throw new ImportError('No such import.', 404);
  return value;
}

/** Below the AI ceiling, or with no ceiling to ask (some tests). */
const NORMAL: CeilingRule = { kind: 'normal' };

/**
 * Importing handwritten notes (photos and PDFs) as a note, for signed-in users; see backend/README.md,
 * "Importing handwritten notes". Errors are { error } with a message to show the student.
 *
 * GET  /                                     → { enabled, modes, limits, usage }
 * POST /estimate        { pages, mode, options } → { estimate: { low, high }, usage }
 * GET  /imports                              → { imports }: the student's recent unsaved imports
 * POST /imports         { id, title?, folderId? } → the import (asking twice with one id makes one)
 * GET  /imports/:id                          → the import: status, stage, progress, files, pages, result
 * POST /imports/:id/files { id, name, size, mimeType } → { file, upload: { key, url } } (PUT the file to url)
 * POST /imports/:id/files/:fileId/complete   → { file }: checked by its contents, refused if it isn't a photo or PDF
 * POST /imports/:id/files/:fileId/remove     → { ok }
 * POST /imports/:id/start { pages, mode, options, title?, folderId? } → the import, queued (202)
 * POST /imports/:id/cancel                   → the import
 * POST /imports/:id/retry                    → the import, queued again from where it stopped
 * POST /imports/:id/saved { noteId, keepFiles } → the import; keeps the files the note uses
 * POST /imports/:id/discard                  → { ok }: the import and its files are removed
 *
 * At the AI ceiling (src/ai/ceiling.ts), making, starting and retrying an import are refused (503,
 * code ai_paused, with resumesAt) until the month ends: reading handwriting pauses for everyone.
 */
export function handwritingRoutes(deps: ImportDeps & { auth: Auth; worker: ImportWorker; ceiling?: Ceiling }) {
  const { db, env, auth, worker, ceiling } = deps;
  /**
   * The credits, and what the AI ceiling does to the student's text requests, as GET /api/ai gives
   * them: the app keeps one copy of these for every AI screen.
   */
  const usage = async (userId: string) => {
    const [balance, rule] = await Promise.all([balanceOf(db, userId), ceiling ? ceiling.rule(userId, 'text') : NORMAL]);
    return { ...usageView(balance), ...ceilingView(rule) };
  };
  /** Refuses work that would read handwriting while the AI ceiling pauses it. */
  const notPaused = async (userId: string) => {
    const rule = ceiling ? await ceiling.rule(userId, 'vision') : null;
    if (rule?.kind === 'paused') throw new ImportError(rule.message, 503, { code: 'ai_paused', resumesAt: rule.resumesAt.toISOString() });
  };

  const handle = (work: (c: Context<SessionVars>, userId: string) => Promise<Response>) => async (c: Context<SessionVars>) => {
    try {
      return await work(c, c.get('session').user.id);
    } catch (error) {
      if (error instanceof ImportError) return c.json({ error: error.message, ...error.extra }, error.status);
      console.error('Handwriting import request failed:', error);
      return c.json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  };

  return new Hono<SessionVars>()
    .use(requireSession(auth))
    .use(bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'That request is too big.' }, 413) }))
    .get(
      '/',
      handle(async (c, userId) =>
        c.json({
          enabled: Boolean(env.ai.apiKey),
          modes: IMPORT_MODES,
          limits: {
            maxPages: env.handwriting.maxPages,
            maxFiles: env.handwriting.maxFiles,
            maxImageBytes: env.files.maxImageBytes,
            maxPdfBytes: env.files.maxFileBytes,
            webDiagrams: env.handwriting.webDiagrams,
          },
          usage: await usage(userId),
        }),
      ),
    )
    .post(
      '/estimate',
      handle(async (c, userId) => {
        const input = await body(c, estimateRequest);
        const estimate = estimateCredits(workFor(input.pages, input.mode, input.options), env.ai);
        return c.json({ estimate, usage: await usage(userId) });
      }),
    )
    .get(
      '/imports',
      handle(async (c, userId) => c.json({ imports: await listImports(db, userId) })),
    )
    .post(
      '/imports',
      handle(async (c, userId) => {
        const input = await body(c, createRequest);
        await notPaused(userId);
        return c.json(await createImport(deps, userId, input));
      }),
    )
    .get(
      '/imports/:id',
      handle(async (c, userId) => c.json(await viewOf(db, userId, param(c, 'id')))),
    )
    .post(
      '/imports/:id/files',
      handle(async (c, userId) => c.json(await addFile(deps, userId, param(c, 'id'), await body(c, fileRequest)))),
    )
    .post(
      '/imports/:id/files/:fileId/complete',
      handle(async (c, userId) => c.json({ file: await completeFile(deps, userId, param(c, 'id'), param(c, 'fileId')) })),
    )
    .post(
      '/imports/:id/files/:fileId/remove',
      handle(async (c, userId) => {
        await removeFile(deps, userId, param(c, 'id'), param(c, 'fileId'));
        return c.json({ ok: true });
      }),
    )
    .post(
      '/imports/:id/start',
      handle(async (c, userId) => {
        const importId = param(c, 'id');
        const input = await body(c, startRequest);
        await notPaused(userId);
        const { view, started } = await startImport(deps, userId, importId, input);
        if (started) worker.kick();
        return c.json(view, started ? 202 : 200);
      }),
    )
    .post(
      '/imports/:id/cancel',
      handle(async (c, userId) => {
        const importId = param(c, 'id');
        const view = await cancelImport(deps, userId, importId);
        worker.cancel(importId);
        return c.json(view);
      }),
    )
    .post(
      '/imports/:id/retry',
      handle(async (c, userId) => {
        const importId = param(c, 'id');
        await notPaused(userId);
        const { view, started } = await retryImport(deps, userId, importId);
        if (started) worker.kick();
        return c.json(view, started ? 202 : 200);
      }),
    )
    .post(
      '/imports/:id/saved',
      handle(async (c, userId) => c.json(await markSaved(deps, userId, param(c, 'id'), await body(c, savedRequest)))),
    )
    .post(
      '/imports/:id/discard',
      handle(async (c, userId) => {
        const importId = param(c, 'id');
        await discardImport(deps, userId, importId);
        worker.cancel(importId);
        return c.json({ ok: true });
      }),
    );
}

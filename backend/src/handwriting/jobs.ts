import { and, asc, desc, eq, gt, inArray, lt, ne, sql } from 'drizzle-orm';

import { balanceOf, creditsText, spendable } from '../ai/credits.ts';
import { nextReset, untilText } from '../ai/usage.ts';
import type { Db } from '../db/client.ts';
import { files, handwritingImportFiles, handwritingImportPages, handwritingImports } from '../db/schema.ts';
import type { Env } from '../env.ts';
import { mb } from '../files/images.ts';
import { refusalBody, storageRefusal } from '../files/quota.ts';
import { fileKey } from '../files/routes.ts';
import type { FileStorage } from '../files/storage.ts';
import { removeFileIfUnused } from '../files/uploads.ts';
import { estimateCredits, firstCredits, workFor, type Estimate, type Work } from './estimate.ts';
import { wantsExtras } from './extras.ts';
import { checkImportFile, importType, ImportFileError } from './files.ts';
import { readResult, type ImportMode, type ImportOptions, type ImportResult, type PageReading, type ResultFile } from './modes.ts';

// Imports as the student sees them: made, filled with files, started, cancelled, retried, saved and
// thrown away. Every function takes the signed-in user's id and finds only that user's imports,
// so one student can never see or change another's (an import that isn't theirs is "not found").
// The reading itself happens in the background (worker.ts).

export type ImportRow = typeof handwritingImports.$inferSelect;
export type ImportFileRow = typeof handwritingImportFiles.$inferSelect;
export type ImportPageRow = typeof handwritingImportPages.$inferSelect;

export type ImportDeps = { db: Db; storage: FileStorage; env: Env };

/** Something the student asked for that can't be done, with the HTTP status to answer with. */
export class ImportError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 413 | 415 | 429 | 503 = 400,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const now = () => new Date().toISOString();
const ACTIVE = ['queued', 'processing'];

/** A file name that is safe to show: no folders or control characters, at most 120 characters. */
export function cleanName(name: string | null | undefined): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  return (
    base
      .normalize('NFC')
      .replace(/[^\p{L}\p{N} ._()-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'page'
  );
}

// --- views ---------------------------------------------------------------------------------------

export type FileView = {
  id: string;
  name: string;
  kind: 'image' | 'pdf' | null;
  mimeType: string;
  size: number;
  width: number | null;
  height: number | null;
  pageCount: number | null;
  status: string;
  error: string | null;
  /** Where it is stored, once it is uploaded and checked (for /api/files/download-urls). */
  key: string | null;
};

export type PageView = {
  number: number;
  fileId: string;
  pdfPage: number | null;
  status: string;
  error: string | null;
};

export type ResultPage = PageView & {
  /** The page in the note, with the marks the student checks ([[?…]], [?], [[DIAGRAM 2.1]]). */
  text: string;
  blank: boolean;
  quality: PageReading['quality'] | null;
};

export type ImportView = {
  id: string;
  status: string;
  stage: string | null;
  mode: string;
  options: ImportOptions;
  title: string;
  folderId: string | null;
  pageCount: number;
  pagesDone: number;
  error: string | null;
  errorCode: string | null;
  tokensUsed: number;
  noteId: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  files: FileView[];
  pages: PageView[];
  /** Once it is ready: the note to check and save. */
  result: (ImportResult & { pages: ResultPage[]; originals: ResultFile[] }) | null;
};

export function fileView(file: ImportFileRow): FileView {
  return {
    id: file.id,
    name: file.name,
    kind: file.kind === 'image' || file.kind === 'pdf' ? file.kind : null,
    mimeType: file.mimeType,
    size: file.size,
    width: file.width,
    height: file.height,
    pageCount: file.pageCount,
    status: file.status,
    error: file.error,
    key: file.status === 'ready' ? file.fileKey : null,
  };
}

export const readingOf = (page: ImportPageRow) => (page.reading as PageReading | null) ?? null;

/** The import's files, in the order they were added, and its pages, in the order of the note. */
export async function partsOf(db: Db, importId: string) {
  const [fileRows, pageRows] = await Promise.all([
    db.select().from(handwritingImportFiles).where(eq(handwritingImportFiles.importId, importId)).orderBy(asc(handwritingImportFiles.createdAt), asc(handwritingImportFiles.id)),
    db.select().from(handwritingImportPages).where(eq(handwritingImportPages.importId, importId)).orderBy(asc(handwritingImportPages.position)),
  ]);
  return { files: fileRows, pages: pageRows };
}

export function importView(row: ImportRow, fileRows: ImportFileRow[], pageRows: ImportPageRow[]): ImportView {
  const pages: PageView[] = pageRows.map((p) => ({ number: p.position + 1, fileId: p.fileId, pdfPage: p.pdfPage, status: p.status, error: p.error }));
  let result: ImportView['result'] = null;
  if (row.status === 'ready' || row.status === 'saved') {
    const stored = readResult(row.result);
    const used = new Set(pageRows.map((p) => p.fileId));
    result = {
      ...stored,
      title: row.title || stored.title || 'Handwritten notes',
      pages: pageRows.map((p, i) => {
        const reading = readingOf(p);
        return { ...pages[i], text: p.organized ?? reading?.text ?? '', blank: reading?.blank ?? false, quality: reading?.quality ?? null };
      }),
      originals: fileRows
        .filter((f) => used.has(f.id) && f.status === 'ready' && f.fileKey)
        .map((f) => ({
          fileId: f.id,
          key: f.fileKey!,
          mimeType: f.mimeType,
          name: f.name,
          caption: '',
          altText: `Handwritten page${f.kind === 'pdf' ? 's' : ''}: ${f.name}`,
          sourceUrl: null,
        })),
    };
  }
  return {
    id: row.id,
    status: row.status,
    stage: row.stage,
    mode: row.mode,
    options: row.options as ImportOptions,
    title: row.title,
    folderId: row.folderId,
    pageCount: row.pageCount,
    pagesDone: row.pagesDone,
    error: row.error,
    errorCode: row.errorCode,
    // In AI credits (the name is from when they were AI tokens; the app reads it).
    tokensUsed: row.credits,
    noteId: row.noteId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
    files: fileRows.map(fileView),
    pages,
    result,
  };
}

/** The user's import, or a 404 ("not found" too when it is someone else's). */
export async function ownedImport(db: Db, userId: string, id: string): Promise<ImportRow> {
  const [row] = await db
    .select()
    .from(handwritingImports)
    .where(and(eq(handwritingImports.id, id), eq(handwritingImports.userId, userId)));
  if (!row) throw new ImportError('No such import.', 404);
  return row;
}

export async function viewOf(db: Db, userId: string, id: string): Promise<ImportView> {
  const row = await ownedImport(db, userId, id);
  const { files: fileRows, pages } = await partsOf(db, id);
  return importView(row, fileRows, pages);
}

/** The user's recent imports that aren't saved yet, newest first, to pick one up again. */
export async function listImports(db: Db, userId: string) {
  const rows = await db
    .select()
    .from(handwritingImports)
    .where(and(eq(handwritingImports.userId, userId), ne(handwritingImports.status, 'saved'), gt(handwritingImports.expiresAt, now())))
    .orderBy(desc(handwritingImports.createdAt))
    .limit(20);
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    stage: row.stage,
    mode: row.mode,
    title: row.title,
    // Where its note will be saved: the app shows it there while it is being read.
    folderId: row.folderId,
    pageCount: row.pageCount,
    pagesDone: row.pagesDone,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

// --- making an import and adding files -----------------------------------------------------------

export async function createImport(
  { db, env }: ImportDeps,
  userId: string,
  input: { id: string; title?: string; folderId?: string | null },
): Promise<ImportView> {
  const [existing] = await db.select().from(handwritingImports).where(eq(handwritingImports.id, input.id));
  if (existing) {
    // Asked twice (a retried request): the same import.
    if (existing.userId !== userId) throw new ImportError('Start a new import.', 409);
    return viewOf(db, userId, input.id);
  }
  const [recent] = await db
    .select({ n: sql<string | number>`count(*)` })
    .from(handwritingImports)
    .where(and(eq(handwritingImports.userId, userId), gt(handwritingImports.createdAt, sql`now() - interval '1 hour'`)));
  if (Number(recent?.n ?? 0) >= env.handwriting.importsPerHour) {
    throw new ImportError(`You can start up to ${env.handwriting.importsPerHour} imports an hour. Try again a little later.`, 429);
  }
  const expiresAt = new Date(Date.now() + env.handwriting.keepDays * 86_400_000).toISOString();
  await db
    .insert(handwritingImports)
    .values({ id: input.id, userId, title: input.title?.trim() ?? '', folderId: input.folderId ?? null, expiresAt })
    .onConflictDoNothing();
  return viewOf(db, userId, input.id).catch(() => {
    throw new ImportError('Start a new import.', 409);
  });
}

const maxBytesFor = (env: Env, type: string) => (type === 'application/pdf' ? env.files.maxFileBytes : env.files.maxImageBytes);

/** Adds a file to a draft import and returns a link to upload it to (like /api/files/uploads). */
export async function addFile(
  { db, storage, env }: ImportDeps,
  userId: string,
  importId: string,
  input: { id: string; name: string; size: number; mimeType: string },
): Promise<{ file: FileView; upload: { key: string; url: string } }> {
  const job = await ownedImport(db, userId, importId);
  if (job.status !== 'draft') throw new ImportError('Pages can only be added before the import starts.', 409);
  const type = importType(input.mimeType);
  if (!type) throw new ImportError('Only photos (JPG, PNG or WebP) and PDF files can be imported.', 415);
  const max = maxBytesFor(env, type);
  if (input.size > max) throw new ImportError(`${type === 'application/pdf' ? 'PDFs' : 'Photos'} can be up to ${mb(max)}.`, 413);

  const [mine] = await db
    .select()
    .from(handwritingImportFiles)
    .where(and(eq(handwritingImportFiles.importId, importId), eq(handwritingImportFiles.id, input.id), eq(handwritingImportFiles.userId, userId)));
  if (!mine) {
    const [counted] = await db
      .select({ n: sql<string | number>`count(*)` })
      .from(handwritingImportFiles)
      .where(eq(handwritingImportFiles.importId, importId));
    if (Number(counted?.n ?? 0) >= env.handwriting.maxFiles) {
      throw new ImportError(`An import can have up to ${env.handwriting.maxFiles} files.`, 413);
    }
  }
  const key = fileKey(userId, input.id);
  // The file id must be new (or this import's own, when an upload is tried again).
  const [taken] = await db.select({ key: files.key }).from(files).where(eq(files.key, key));
  if (taken && !mine) throw new ImportError('This file is already in use. Add it again.', 409);
  const full = await storageRefusal(db, userId, input.size, key);
  if (full) {
    const { error, ...numbers } = refusalBody(full);
    throw new ImportError(error, 413, numbers);
  }

  const name = cleanName(input.name);
  let row: ImportFileRow;
  try {
    row = await db.transaction(async (tx) => {
      await tx
        .insert(files)
        .values({ key, userId, size: input.size, mimeType: type, expiresAt: job.expiresAt })
        .onConflictDoUpdate({ target: files.key, set: { size: input.size, mimeType: type, uploadedAt: null }, setWhere: eq(files.userId, userId) });
      const [saved] = await tx
        .insert(handwritingImportFiles)
        .values({ importId, id: input.id, userId, fileKey: key, name, mimeType: type, size: input.size })
        .onConflictDoUpdate({
          target: [handwritingImportFiles.importId, handwritingImportFiles.id],
          set: { fileKey: key, name, mimeType: type, size: input.size, status: 'pending', error: null, kind: null, width: null, height: null, pageCount: null, updatedAt: now() },
        })
        .returning();
      return saved;
    });
  } catch {
    // The same file id in another import (handwriting_import_files_user_file_idx).
    throw new ImportError('This file is already in use. Add it again.', 409);
  }
  // Signed with the type as the app sent it (`type` is cleaned up), since the PUT sends that one.
  return { file: fileView(row), upload: { key, url: await storage.uploadUrl(key, { mimeType: input.mimeType, size: input.size }) } };
}

async function ownedFile(db: Db, userId: string, importId: string, fileId: string): Promise<ImportFileRow> {
  const [file] = await db
    .select()
    .from(handwritingImportFiles)
    .where(and(eq(handwritingImportFiles.importId, importId), eq(handwritingImportFiles.id, fileId), eq(handwritingImportFiles.userId, userId)));
  if (!file) throw new ImportError('No such file in this import.', 404);
  return file;
}

/**
 * Checks an uploaded file by what it really is (not its name or the type the phone gave): a photo
 * that opens, or a PDF without a password. A file that isn't is removed and refused.
 */
export async function completeFile({ db, storage, env }: ImportDeps, userId: string, importId: string, fileId: string): Promise<FileView> {
  const job = await ownedImport(db, userId, importId);
  if (job.status !== 'draft') throw new ImportError('Pages can only be added before the import starts.', 409);
  const file = await ownedFile(db, userId, importId, fileId);
  if (file.status === 'ready') return fileView(file);
  if (!file.fileKey) throw new ImportError('Add this file again.', 409);
  const key = file.fileKey;

  const refuse = async (message: string, status: 400 | 413 | 415, extra: Record<string, unknown> = {}): Promise<never> => {
    await storage.remove(key).catch(() => undefined);
    await db.delete(files).where(and(eq(files.key, key), eq(files.userId, userId)));
    await db
      .update(handwritingImportFiles)
      .set({ status: 'rejected', error: message, fileKey: null, updatedAt: now() })
      .where(and(eq(handwritingImportFiles.importId, importId), eq(handwritingImportFiles.id, fileId)));
    throw new ImportError(message, status, extra);
  };

  const size = await storage.size(key);
  if (size === null) throw new ImportError('The file has not been uploaded yet.', 409);
  if (size > Math.max(env.files.maxFileBytes, env.files.maxImageBytes)) await refuse('The file is too big.', 413);
  const full = await storageRefusal(db, userId, size, key);
  if (full) {
    const { error, ...numbers } = refusalBody(full);
    await refuse(error, 413, numbers);
  }
  const bytes = await storage.read(key);
  if (!bytes) throw new ImportError('The file has not been uploaded yet.', 409);
  let checked;
  try {
    checked = await checkImportFile(bytes, { maxImageBytes: env.files.maxImageBytes, maxPdfBytes: env.files.maxFileBytes });
  } catch (error) {
    if (error instanceof ImportFileError) return refuse(error.message, error.status);
    throw error;
  }

  await db.update(files).set({ size: bytes.length, mimeType: checked.mimeType, uploadedAt: now() }).where(eq(files.key, key));
  const [updated] = await db
    .update(handwritingImportFiles)
    .set({
      status: 'ready',
      error: null,
      kind: checked.kind,
      mimeType: checked.mimeType,
      size: bytes.length,
      width: checked.kind === 'image' ? checked.width : null,
      height: checked.kind === 'image' ? checked.height : null,
      pageCount: checked.kind === 'pdf' ? checked.pageCount : 1,
      updatedAt: now(),
    })
    .where(and(eq(handwritingImportFiles.importId, importId), eq(handwritingImportFiles.id, fileId)))
    .returning();
  return fileView(updated);
}

/** Takes a file out of a draft import, and removes it from storage. */
export async function removeFile({ db, storage }: ImportDeps, userId: string, importId: string, fileId: string): Promise<void> {
  const job = await ownedImport(db, userId, importId);
  if (job.status !== 'draft') throw new ImportError('Pages can only be changed before the import starts.', 409);
  const file = await ownedFile(db, userId, importId, fileId);
  await db.delete(handwritingImportFiles).where(and(eq(handwritingImportFiles.importId, importId), eq(handwritingImportFiles.id, fileId)));
  if (file.fileKey) await removeFileIfUnused(db, storage, userId, file.fileKey);
}

// --- starting, stopping and saving ---------------------------------------------------------------

/**
 * How many AI credits the work costs, and whether the student has enough left today (with any
 * carried over): at least the low estimate, and the price of its first request.
 */
export async function checkBalance({ db, env }: ImportDeps, userId: string, work: Work, now = new Date()): Promise<Estimate & { left: number }> {
  const estimate = estimateCredits(work, env.ai);
  const left = spendable(await balanceOf(db, userId, now));
  const needed = Math.max(estimate.low, firstCredits(work, env.ai));
  if (left < needed) {
    throw new ImportError(
      `This needs about ${creditsText(needed)} and you have ${left} left today. Import fewer pages, or try again after midnight India time, when your credits reset (${untilText(nextReset(now), now)}).`,
      429,
      { estimate, left, needed, code: 'out_of_credits', resetsAt: nextReset(now).toISOString() },
    );
  }
  return { ...estimate, left };
}

async function checkActive(db: Db, userId: string, limit: number) {
  const [active] = await db
    .select({ n: sql<string | number>`count(*)` })
    .from(handwritingImports)
    .where(and(eq(handwritingImports.userId, userId), inArray(handwritingImports.status, ACTIVE)));
  if (Number(active?.n ?? 0) >= limit) {
    throw new ImportError(
      limit === 1 ? 'One of your imports is being read already. Wait for it to finish.' : `${limit} of your imports are being read already. Wait for one to finish.`,
      429,
    );
  }
}

export type StartInput = {
  pages: { fileId: string; pdfPage?: number }[];
  mode: ImportMode;
  options: ImportOptions;
  title?: string;
  folderId?: string | null;
};

/**
 * Starts reading a draft import's pages, in the order given. Starting an import that has started
 * already does nothing (a double tap, or a retried request): it is read, and paid for, once.
 */
export async function startImport(deps: ImportDeps, userId: string, importId: string, input: StartInput): Promise<{ view: ImportView; started: boolean }> {
  const { db, env } = deps;
  if (!env.ai.apiKey) throw new ImportError('The AI assistant is not set up on this server yet.', 503);
  const job = await ownedImport(db, userId, importId);
  if (['queued', 'processing', 'ready', 'saved'].includes(job.status)) return { view: await viewOf(db, userId, importId), started: false };
  if (job.status !== 'draft') {
    throw new ImportError(job.status === 'failed' ? 'This import stopped. Retry it instead.' : 'This import was cancelled. Start a new one.', 409);
  }
  if (input.pages.length > env.handwriting.maxPages) {
    throw new ImportError(`Up to ${env.handwriting.maxPages} pages can be imported at once. Remove some, or import them separately.`, 413);
  }
  const { files: fileRows } = await partsOf(db, importId);
  const byId = new Map(fileRows.map((f) => [f.id, f]));
  const seen = new Set<string>();
  for (const page of input.pages) {
    const file = byId.get(page.fileId);
    if (!file || file.status !== 'ready') throw new ImportError('Some pages are not uploaded yet. Wait for them, or remove them.', 400);
    if (file.kind === 'pdf') {
      if (!page.pdfPage || page.pdfPage > (file.pageCount ?? 0)) throw new ImportError(`"${file.name}" has no page ${page.pdfPage ?? '(none)'}.`, 400);
    } else if (page.pdfPage) {
      throw new ImportError('A photo has only one page.', 400);
    }
    const id = `${page.fileId}:${page.pdfPage ?? 0}`;
    if (seen.has(id)) throw new ImportError('The same page is in the import twice.', 400);
    seen.add(id);
  }
  await checkActive(db, userId, env.handwriting.activeImports);
  await checkBalance(deps, userId, workFor(input.pages.length, input.mode, input.options));

  const started = await db.transaction(async (tx) => {
    const updated = await tx
      .update(handwritingImports)
      .set({
        status: 'queued',
        stage: null,
        mode: input.mode,
        options: input.options,
        title: input.title?.trim() ?? job.title,
        folderId: input.folderId === undefined ? job.folderId : input.folderId,
        pageCount: input.pages.length,
        pagesDone: 0,
        error: null,
        errorCode: null,
        result: null,
        updatedAt: now(),
      })
      .where(and(eq(handwritingImports.id, importId), eq(handwritingImports.userId, userId), eq(handwritingImports.status, 'draft')))
      .returning({ id: handwritingImports.id });
    if (updated.length === 0) return false; // started by another request just now
    await tx.delete(handwritingImportPages).where(eq(handwritingImportPages.importId, importId));
    await tx
      .insert(handwritingImportPages)
      .values(input.pages.map((page, position) => ({ importId, position, fileId: page.fileId, pdfPage: page.pdfPage ?? null })));
    return true;
  });
  return { view: await viewOf(db, userId, importId), started };
}

/** Stops an import being read. What was read stays, and isn't paid for again if it is retried. */
export async function cancelImport({ db }: ImportDeps, userId: string, importId: string): Promise<ImportView> {
  const job = await ownedImport(db, userId, importId);
  if (job.status === 'cancelled') return viewOf(db, userId, importId);
  if (!['draft', ...ACTIVE].includes(job.status)) throw new ImportError('This import has already finished.', 409);
  await db
    .update(handwritingImports)
    .set({ status: 'cancelled', stage: null, heartbeatAt: null, finishedAt: now(), updatedAt: now() })
    .where(and(eq(handwritingImports.id, importId), eq(handwritingImports.userId, userId), inArray(handwritingImports.status, ['draft', ...ACTIVE])));
  return viewOf(db, userId, importId);
}

/** The work an import has left: pages not read or organised yet, and the extras and drawings. */
export function workLeft(row: ImportRow, pages: ImportPageRow[]): Work {
  const result = readResult(row.result);
  const options = row.options as ImportOptions;
  const mode = row.mode as ImportMode;
  return {
    read: pages.filter((p) => p.status !== 'done').length,
    organize: mode === 'exact' ? 0 : pages.filter((p) => p.organized === null).length,
    extras: !result.extrasDone && wantsExtras(options, mode),
    diagrams: !result.diagramsDone && options.diagrams,
  };
}

/** Starts a stopped (failed or cancelled) import again, from where it stopped. */
export async function retryImport(deps: ImportDeps, userId: string, importId: string): Promise<{ view: ImportView; started: boolean }> {
  const { db, env } = deps;
  if (!env.ai.apiKey) throw new ImportError('The AI assistant is not set up on this server yet.', 503);
  const job = await ownedImport(db, userId, importId);
  if (ACTIVE.includes(job.status)) return { view: await viewOf(db, userId, importId), started: false };
  if (job.status !== 'failed' && job.status !== 'cancelled') throw new ImportError('Only an import that stopped can be tried again.', 409);
  const { pages } = await partsOf(db, importId);
  if (pages.length === 0) throw new ImportError('This import was stopped before it started. Start a new one.', 409);
  await checkActive(db, userId, env.handwriting.activeImports);
  await checkBalance(deps, userId, workLeft(job, pages));
  const updated = await db
    .update(handwritingImports)
    .set({ status: 'queued', error: null, errorCode: null, finishedAt: null, attempts: 0, updatedAt: now() })
    .where(and(eq(handwritingImports.id, importId), eq(handwritingImports.userId, userId), inArray(handwritingImports.status, ['failed', 'cancelled'])))
    .returning({ id: handwritingImports.id });
  return { view: await viewOf(db, userId, importId), started: updated.length > 0 };
}

/** Every file a finished import made or was given, by file id: its pages, drawings and pictures. */
function filesOf(row: ImportRow, fileRows: ImportFileRow[], pages: ImportPageRow[]): Map<string, string> {
  const keys = new Map<string, string>();
  for (const f of fileRows) if (f.fileKey) keys.set(f.id, f.fileKey);
  for (const p of pages) for (const d of readingOf(p)?.diagrams ?? []) if (d.crop) keys.set(d.crop.fileId, d.crop.key);
  for (const d of readResult(row.result).diagrams) for (const f of d.files) keys.set(f.fileId, f.key);
  return keys;
}

/**
 * The student saved the note (on their device, like any note). The files it shows or keeps
 * (`keepFiles`: its pages and pictures) are kept for good, like attachments; the rest are removed.
 * Saving twice is fine.
 */
export async function markSaved(
  { db, storage }: ImportDeps,
  userId: string,
  importId: string,
  input: { noteId: string; keepFiles: string[] },
): Promise<ImportView> {
  const job = await ownedImport(db, userId, importId);
  if (job.status === 'saved') return viewOf(db, userId, importId);
  if (job.status !== 'ready') throw new ImportError('This import is not ready to save yet.', 409);
  const { files: fileRows, pages } = await partsOf(db, importId);
  const all = filesOf(job, fileRows, pages);
  const keep = new Set(input.keepFiles.filter((id) => all.has(id)));
  const updated = await db
    .update(handwritingImports)
    .set({ status: 'saved', noteId: input.noteId, updatedAt: now() })
    .where(and(eq(handwritingImports.id, importId), eq(handwritingImports.userId, userId), eq(handwritingImports.status, 'ready')))
    .returning({ id: handwritingImports.id });
  if (updated.length > 0) {
    for (const [id, key] of all) {
      if (keep.has(id)) await db.update(files).set({ expiresAt: null }).where(and(eq(files.key, key), eq(files.userId, userId)));
      else await removeFileIfUnused(db, storage, userId, key);
    }
  }
  return viewOf(db, userId, importId);
}

/** Throws an import away, with its files (unless it was saved: then its note has them). */
export async function discardImport({ db, storage }: ImportDeps, userId: string, importId: string): Promise<void> {
  const job = await ownedImport(db, userId, importId);
  const { files: fileRows, pages } = await partsOf(db, importId);
  await db.delete(handwritingImports).where(and(eq(handwritingImports.id, importId), eq(handwritingImports.userId, userId)));
  if (job.status !== 'saved') {
    for (const key of filesOf(job, fileRows, pages).values()) await removeFileIfUnused(db, storage, userId, key);
  }
}

/**
 * Removes imports past their time (HANDWRITING_KEEP_DAYS); the server runs this every hour. Their
 * files have the same expiry, so removeExpiredUploads takes those away (unless a note uses them).
 */
export async function removeExpiredImports(db: Db, at = new Date()): Promise<number> {
  const removed = await db
    .delete(handwritingImports)
    .where(and(lt(handwritingImports.expiresAt, at.toISOString()), ne(handwritingImports.status, 'processing')))
    .returning({ id: handwritingImports.id });
  return removed.length;
}

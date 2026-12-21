import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { createThrottle } from '../ai/throttle.ts';
import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import type { Db } from '../db/client.ts';
import { files } from '../db/schema.ts';
import type { FilesConfig } from '../env.ts';
import { refusalBody, storageRefusal } from './quota.ts';
import { LOCAL_FILES_PATH, type DiskStorage, type FileStorage } from './storage.ts';
import { removeFileIfUnused } from './uploads.ts';

/** File types the app can attach: images, PDFs and audio. */
export function isAllowedType(mimeType: string): boolean {
  return /^(image|audio)\/[\w.+-]+$/.test(mimeType) || mimeType === 'application/pdf';
}

/** Where a user's attachment is stored. Attachment ids are the app's UUIDs. */
export function fileKey(userId: string, attachmentId: string): string {
  return `u/${userId}/${attachmentId}`;
}

const attachmentId = z.string().regex(/^[A-Za-z0-9-]{1,100}$/);

const uploadRequest = z.object({
  id: attachmentId,
  size: z.number().int().min(1),
  mimeType: z.string().max(100),
});

const completeRequest = z.object({ id: attachmentId });

const downloadRequest = z.object({ keys: z.array(z.string().max(300)).min(1).max(100) });

const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

/**
 * An upload the app asked for but never completed is removed after this long (removeExpiredUploads).
 * Its link works for 15 minutes (LINK_SECONDS), and the app completes an upload within seconds.
 */
export const PENDING_UPLOAD_MINUTES = 60;

const HOUR_MS = 60 * 60 * 1000;

/**
 * POST /uploads           { id, size, mimeType } → { key, url }   (then PUT the file to url)
 * POST /uploads/complete  { id } → { key }                        (checks what was uploaded)
 * POST /download-urls     { keys } → { urls: { [key]: url } }
 */
export function fileRoutes(db: Db, auth: Auth, storage: FileStorage, config: FilesConfig) {
  // Upload links per account per hour; the app's sync tries a refused file again next time.
  const links = createThrottle(config.uploadsPerHour, HOUR_MS);
  return new Hono<SessionVars>()
    .use(requireSession(auth))
    .post('/uploads', async (c) => {
      const parsed = uploadRequest.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'Bad upload request.', issues: parsed.error.issues }, 400);
      const { id, size, mimeType } = parsed.data;
      const userId = c.get('session').user.id;

      if (!isAllowedType(mimeType)) return c.json({ error: 'Only images, PDFs and audio can be attached.' }, 415);
      if (size > config.maxFileBytes) {
        return c.json({ error: `Files can be up to ${mb(config.maxFileBytes)}.` }, 413);
      }
      const key = fileKey(userId, id);
      // Same attachment id → same key, so an upload tried again doesn't count twice.
      const full = await storageRefusal(db, userId, size, key);
      if (full) return c.json(refusalBody(full), 413);

      if (!links.take(userId)) {
        c.header('Retry-After', String(links.waitSeconds(userId)));
        return c.json({ error: `Too many files uploaded in the last hour (at most ${config.uploadsPerHour}). The rest will upload later.` }, 429);
      }

      // Same attachment id → same key, so a retried upload replaces its earlier try. Until it is
      // completed it has an expiry, so one never completed doesn't stay in storage.
      const expiresAt = new Date(Date.now() + PENDING_UPLOAD_MINUTES * 60_000).toISOString();
      await db
        .insert(files)
        .values({ key, userId, size, mimeType, expiresAt })
        .onConflictDoUpdate({ target: files.key, set: { size, mimeType, uploadedAt: null, expiresAt } });
      return c.json({ key, url: await storage.uploadUrl(key, { mimeType, size }) });
    })
    .post('/uploads/complete', async (c) => {
      const parsed = completeRequest.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'Bad request.', issues: parsed.error.issues }, 400);
      const userId = c.get('session').user.id;
      const key = fileKey(userId, parsed.data.id);

      const [record] = await db.select().from(files).where(eq(files.key, key));
      if (!record) return c.json({ error: 'Ask for an upload link first.' }, 404);

      // The link is signed for the declared size, but R2 doesn't document checking that, so measure.
      const size = await storage.size(key);
      if (size === null) return c.json({ error: 'The file has not been uploaded.' }, 409);
      const tooBig = size > config.maxFileBytes;
      const full = tooBig ? null : await storageRefusal(db, userId, size, key);
      if (tooBig || full) {
        await storage.remove(key);
        await db.delete(files).where(eq(files.key, key));
        return c.json(full ? refusalBody(full) : { error: `Files can be up to ${mb(config.maxFileBytes)}.` }, 413);
      }
      await db.update(files).set({ size, uploadedAt: new Date().toISOString(), expiresAt: null }).where(eq(files.key, key));
      return c.json({ key });
    })
    .post('/download-urls', async (c) => {
      const parsed = downloadRequest.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'Bad request.', issues: parsed.error.issues }, 400);
      // Only the user's own uploaded files; other keys are left out of the answer.
      const owned = await db
        .select({ key: files.key, mimeType: files.mimeType })
        .from(files)
        .where(
          and(eq(files.userId, c.get('session').user.id), inArray(files.key, parsed.data.keys), isNotNull(files.uploadedAt)),
        );
      const urls: Record<string, string> = {};
      for (const file of owned) urls[file.key] = await storage.downloadUrl(file.key, file.mimeType);
      return c.json({ urls });
    });
}

/** Serves the disk storage's signed links (development only; with R2 the app talks to R2). */
export function localFileRoutes(storage: DiskStorage, config: FilesConfig) {
  const keyOf = (path: string) => decodeURIComponent(path.slice(LOCAL_FILES_PATH.length + 1));
  return new Hono()
    .put('/*', bodyLimit({ maxSize: config.maxFileBytes, onError: (c) => c.json({ error: 'The file is too big.' }, 413) }), async (c) => {
      const key = keyOf(c.req.path);
      const upload = { mimeType: c.req.query('type') ?? '', size: Number(c.req.query('size') ?? '') };
      if (!storage.verify('PUT', key, c.req.query('expires') ?? '', c.req.query('signature') ?? '', upload)) {
        return c.json({ error: 'This upload link is not valid.' }, 403);
      }
      // As R2 does with signed headers: only the type and size the link was made for.
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (c.req.header('content-type') !== upload.mimeType || bytes.length !== upload.size) {
        return c.json({ error: 'This upload link is for a file of another type or size.' }, 403);
      }
      await storage.write(key, bytes);
      return c.body(null, 200);
    })
    .get('/*', async (c) => {
      const key = keyOf(c.req.path);
      if (!storage.verify('GET', key, c.req.query('expires') ?? '', c.req.query('signature') ?? '')) {
        return c.json({ error: 'This download link is not valid.' }, 403);
      }
      const bytes = await storage.read(key);
      if (!bytes) return c.json({ error: 'No such file.' }, 404);
      const type = c.req.query('type') ?? '';
      return c.body(new Uint8Array(bytes), 200, {
        'Content-Type': isAllowedType(type) ? type : 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      });
    });
}

/**
 * After a sync: removes the stored files of attachments that are now deleted. Looks at the
 * saved rows (not the request), so a deletion that lost to a newer edit removes nothing.
 * A file another live attachment still uses (an image attached to two notes) is kept.
 */
export async function removeDeletedFiles(db: Db, storage: FileStorage, userId: string, rowIds: string[]): Promise<void> {
  if (rowIds.length === 0) return;
  const result = await db.execute(sql`
    SELECT DISTINCT data->>'remote_key' AS key FROM synced_rows
     WHERE user_id = ${userId}
       AND table_name IN ('attachments', 'note_attachments')
       AND row_id IN (${sql.join(rowIds.map((id) => sql`${id}`), sql`, `)})
       AND data->>'deleted_at' IS NOT NULL
       AND data->>'remote_key' IS NOT NULL`);
  for (const { key } of result.rows as { key: string }[]) {
    await removeFileIfUnused(db, storage, userId, key);
  }
}

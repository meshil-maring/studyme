import { randomBytes } from 'node:crypto';

import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';

import type { Auth } from '../auth/auth.ts';
import { requireSession, type SessionVars } from '../auth/require-session.ts';
import type { Db } from '../db/client.ts';
import { files, noteShares } from '../db/schema.ts';
import { LINK_SECONDS, type FileStorage } from '../files/storage.ts';
import { liveRow } from '../mcp/store.ts';
import { goneHtml, saveLinks, sharedNoteHtml } from './page.ts';
import { loadSharedNote, sharedNoteFile, sharedNotePage, type SharedNote } from './shared-note.ts';

// Links to notes. A signed-in student shares a note (POST /api/shares): anyone with its link then
// reads it on a web page (GET /s/<token>) and can save a copy in StudyMeAI, which fetches it as a
// StudyMe file (GET /api/shared/<token>). Both always show the note as it is now in the student's
// account. Stopping sharing deletes the link for good.

/** Where the pages for shared links are served. */
export const SHARE_PAGE_PATH = '/s';

/** The app's ids are UUIDs; ":::image" lines allow the same characters. */
const noteId = z.string().regex(/^[A-Za-z0-9-]{1,100}$/);
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;

/** 144 random bits: a link can't be guessed. */
const newToken = () => randomBytes(18).toString('base64url');

export type ShareDeps = {
  db: Db;
  storage: FileStorage;
  /** This server's address, for the links. */
  baseURL: string;
  /** Where "Save a copy" goes: the web app and the app's own links. */
  links: { appURL: string; appScheme: string };
};

type ShareRow = typeof noteShares.$inferSelect;

const linkOf = (baseURL: string, share: ShareRow) => ({
  token: share.token,
  url: `${baseURL}${SHARE_PAGE_PATH}/${share.token}`,
  createdAt: share.createdAt,
});

async function shareOf(db: Db, userId: string, id: string): Promise<ShareRow | null> {
  const [share] = await db
    .select()
    .from(noteShares)
    .where(and(eq(noteShares.userId, userId), eq(noteShares.noteId, id)));
  return share ?? null;
}

/**
 * GET  /:noteId  → { link: { token, url, createdAt } | null }
 * POST /         { noteId } → { link }   (409 { error: 'not_synced' } until the note has synced)
 * POST /stop     { noteId } → { stopped }
 */
export function shareRoutes(deps: ShareDeps, auth: Auth) {
  const { db, baseURL } = deps;
  return new Hono<SessionVars>()
    .use(requireSession(auth))
    .get('/:noteId', async (c) => {
      const id = noteId.safeParse(c.req.param('noteId'));
      if (!id.success) return c.json({ error: 'Bad note id.' }, 400);
      const share = await shareOf(db, c.get('session').user.id, id.data);
      return c.json({ link: share ? linkOf(baseURL, share) : null });
    })
    .post('/', async (c) => {
      const parsed = z.object({ noteId }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'Bad request.' }, 400);
      const userId = c.get('session').user.id;
      // The note has to be in the account: a new one gets there with the app's next sync.
      if (!(await liveRow(db, userId, 'notes', parsed.data.noteId))) return c.json({ error: 'not_synced' }, 409);
      // One link per note: sharing it again gives the same link.
      await db
        .insert(noteShares)
        .values({ token: newToken(), userId, noteId: parsed.data.noteId })
        .onConflictDoNothing({ target: [noteShares.userId, noteShares.noteId] });
      const share = await shareOf(db, userId, parsed.data.noteId);
      if (!share) return c.json({ error: 'The link could not be made. Try again.' }, 500);
      return c.json({ link: linkOf(baseURL, share) });
    })
    .post('/stop', async (c) => {
      const parsed = z.object({ noteId }).safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'Bad request.' }, 400);
      const removed = await db
        .delete(noteShares)
        .where(and(eq(noteShares.userId, c.get('session').user.id), eq(noteShares.noteId, parsed.data.noteId)))
        .returning({ token: noteShares.token });
      return c.json({ stopped: removed.length > 0 });
    });
}

/** The link's share and its note; null when the link doesn't open one. */
async function openLink(db: Db, token: string): Promise<{ share: ShareRow; shared: SharedNote } | null> {
  if (!TOKEN.test(token)) return null;
  const [share] = await db.select().from(noteShares).where(eq(noteShares.token, token));
  if (!share) return null;
  const shared = await loadSharedNote(db, share.userId, share.noteId);
  if (!shared) {
    // The note was deleted, and its link with it: it doesn't come back if the note does.
    await db.delete(noteShares).where(eq(noteShares.token, token));
    return null;
  }
  return { share, shared };
}

/** GET /:token → the shared note as a StudyMe file, its pictures as links that work for LINK_SECONDS. */
export function sharedNoteRoutes({ db, storage }: ShareDeps) {
  return new Hono().get('/:token', async (c) => {
    const opened = await openLink(db, c.req.param('token'));
    if (!opened) return c.json({ error: 'not_found' }, 404);
    const body = await sharedNoteFile(opened.shared, (image) => storage.downloadUrl(image.key, image.mimeType));
    return c.body(body, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  });
}

/** The headers of a shared note's page: no scripts but its own, not indexed, not framed. */
function pageHeaders(nonce: string): Record<string, string> {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      `default-src 'none'; img-src 'self' data: https:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; ` +
      `base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}

/**
 * GET /:token           → the shared note's page
 * GET /:token/files/:id → its picture (a redirect to a short-lived link to the stored file)
 */
export function sharePageRoutes(deps: ShareDeps) {
  const { db, storage, baseURL, links } = deps;
  return new Hono()
    .get('/:token', async (c) => {
      const token = c.req.param('token');
      const url = `${baseURL}${SHARE_PAGE_PATH}/${token}`;
      const nonce = randomBytes(16).toString('base64');
      const opened = await openLink(db, token);
      if (!opened) return c.body(goneHtml({ url, nonce }), 404, pageHeaders(nonce));
      const note = sharedNotePage(opened.shared, (image) => `${url}/files/${image.id}`);
      const html = sharedNoteHtml(note, { url, nonce, links: saveLinks(token, links, c.req.header('User-Agent') ?? '') });
      return c.body(html, 200, pageHeaders(nonce));
    })
    .get('/:token/files/:id', async (c) => {
      const token = c.req.param('token');
      const id = noteId.safeParse(c.req.param('id'));
      if (!TOKEN.test(token) || !id.success) return c.body(null, 404);
      const [share] = await db.select().from(noteShares).where(eq(noteShares.token, token));
      if (!share) return c.body(null, 404);
      // Only a picture of the shared note, while the note is still there.
      const attachment = await liveRow<{ note_id: string; kind: string; remote_key: string | null }>(
        db,
        share.userId,
        'note_attachments',
        id.data,
      );
      if (attachment?.note_id !== share.noteId || attachment.kind !== 'image' || !attachment.remote_key) return c.body(null, 404);
      if (!(await liveRow(db, share.userId, 'notes', share.noteId))) return c.body(null, 404);
      const [file] = await db
        .select({ key: files.key, mimeType: files.mimeType, uploadedAt: files.uploadedAt })
        .from(files)
        .where(and(eq(files.userId, share.userId), eq(files.key, attachment.remote_key)));
      if (!file?.uploadedAt) return c.body(null, 404);
      // The browser may keep the redirect for less time than the link it points to works.
      c.header('Cache-Control', `private, max-age=${Math.floor(LINK_SECONDS / 2)}`);
      c.header('Referrer-Policy', 'no-referrer');
      return c.redirect(await storage.downloadUrl(file.key, file.mimeType), 302);
    });
}

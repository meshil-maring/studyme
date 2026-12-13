import type { SQLiteDatabase } from 'expo-sqlite';

import { parseSheets, serializeSheets, sheetsHaveInk, type Ink } from '@/lib/ink';

// Handwriting pages that belong to a heading or question of a note: tap "1 Learning
// objectives" in the textbook view and write about it on its own page. A page is found by its
// note and its key (lib/textbook.ts pageKey), so each heading and question has a different one.

const pageId = (noteId: string, page: string) => `${noteId}:${page}`;

/** The heading's pages (one or more), or null when nothing has been written for it yet. */
export async function getNotePage(db: SQLiteDatabase, noteId: string, page: string): Promise<Ink[] | null> {
  const row = await db.getFirstAsync<{ ink: string }>(
    'SELECT ink FROM note_pages WHERE id = ? AND deleted_at IS NULL',
    pageId(noteId, page),
  );
  return row ? parseSheets(row.ink) : null;
}

/** The note's pages that have writing on them, in the order they were started. */
export async function listNotePages(
  db: SQLiteDatabase,
  noteId: string,
): Promise<{ page: string; title: string; sheets: Ink[] }[]> {
  const rows = await db.getAllAsync<{ page: string; title: string; ink: string }>(
    'SELECT page, title, ink FROM note_pages WHERE note_id = ? AND deleted_at IS NULL ORDER BY created_at',
    noteId,
  );
  return rows.map((r) => ({ page: r.page, title: r.title, sheets: parseSheets(r.ink) }));
}

/**
 * The page a handwritten note's own writing is kept on once it has been typed out with AI
 * (app/handwriting-ai.tsx). Headings, questions and words never have a "hw:" key (theirs start
 * h:, q:, ex: or s:), so it shows after the note's text, under "My handwriting". A note switched
 * back to handwriting and typed out again keeps that writing too, on "hw:original-2" and so on.
 */
export const ORIGINAL_HANDWRITING = { page: 'hw:original', title: 'Original handwriting' } as const;

/** Whether a page keeps a typed-out note's own writing, rather than writing for a heading or question. */
export const isOriginalPage = (page: string) => page.startsWith(ORIGINAL_HANDWRITING.page);

/**
 * The first original-handwriting page of the note that has nothing kept on it, or null when this
 * same writing is kept already (typing it out was undone, then done again).
 */
async function freeOriginalPage(db: SQLiteDatabase, noteId: string, sheets: Ink[]): Promise<{ page: string; title: string } | null> {
  const rows = await db.getAllAsync<{ page: string; ink: string }>(
    "SELECT page, ink FROM note_pages WHERE note_id = ? AND deleted_at IS NULL AND page LIKE 'hw:original%'",
    noteId,
  );
  const ink = serializeSheets(sheets);
  if (rows.some((r) => r.ink === ink)) return null;
  const taken = new Set(rows.map((r) => r.page));
  for (let n = 1; ; n++) {
    const page = n === 1 ? ORIGINAL_HANDWRITING.page : `${ORIGINAL_HANDWRITING.page}-${n}`;
    if (!taken.has(page)) return { page, title: n === 1 ? ORIGINAL_HANDWRITING.title : `${ORIGINAL_HANDWRITING.title} (${n})` };
  }
}

/**
 * Makes a handwritten note a typed one: `body` becomes its text, and its handwriting stays with it,
 * as a page, so nothing written is lost. False when the note is gone or isn't handwritten any more
 * (typed out already, maybe on another device), and then nothing changes.
 */
export async function typeOutNote(db: SQLiteDatabase, noteId: string, body: string): Promise<boolean> {
  let typed = false;
  await db.withTransactionAsync(async () => {
    const note = await db.getFirstAsync<{ style: string; body: string }>(
      'SELECT style, body FROM notes WHERE id = ? AND deleted_at IS NULL',
      noteId,
    );
    if (note?.style !== 'handwritten') return;
    const sheets = parseSheets(note.body);
    if (sheetsHaveInk(sheets)) {
      const kept = await freeOriginalPage(db, noteId, sheets);
      if (kept) await saveNotePage(db, noteId, kept.page, kept.title, sheets);
    }
    await db.runAsync(
      "UPDATE notes SET style = 'plain', body = ?, updated_at = ? WHERE id = ?",
      body.trim(),
      new Date().toISOString(),
      noteId,
    );
    typed = true;
  });
  return typed;
}

/**
 * Saves a heading's pages. When none has anything written on it, they are removed (so it no longer shows as written),
 * and one that never had anything isn't made at all.
 */
export async function saveNotePage(
  db: SQLiteDatabase,
  noteId: string,
  page: string,
  title: string,
  sheets: Ink[],
): Promise<void> {
  const ink = serializeSheets(sheets);
  const id = pageId(noteId, page);
  const now = new Date().toISOString();
  if (!sheetsHaveInk(sheets)) {
    await db.runAsync(
      'UPDATE note_pages SET ink = ?, deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      ink,
      now,
      now,
      id,
    );
    return;
  }
  await db.runAsync(
    `INSERT INTO note_pages (id, note_id, page, title, ink, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET title = excluded.title, ink = excluded.ink,
       updated_at = excluded.updated_at, deleted_at = NULL`,
    id,
    noteId,
    page,
    title.trim(),
    ink,
    now,
    now,
  );
}

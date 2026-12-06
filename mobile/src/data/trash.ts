import type { SQLiteDatabase } from 'expo-sqlite';

import type { FolderCrumb, NoteStyle } from './types';

// The recycle bin for notes and folders.
//
// Deleting a note or folder only sets deleted_at, so it is gone from every list (and from AI
// apps), but it stays in the bin and can be restored. A folder goes in with everything inside
// it, all with the same deleted_at, so the bin shows the folder once and restores or empties
// it as one item. purged_at marks what was emptied from the bin, or deleted more than
// TRASH_DAYS ago: it is gone for good, and its attachments' files are removed (see db.ts, v24).

/** How long a deleted note or folder stays in the bin. */
export const TRASH_DAYS = 30;

export type TrashItem = {
  kind: 'folder' | 'note';
  id: string;
  /** A folder's name or a note's title. */
  name: string;
  deletedAt: string;
  /** Where it was, top level first (empty = the top level). */
  path: FolderCrumb[];
  /** Notes only. */
  style?: NoteStyle;
  /** Folders only: what went in the bin with it, at any depth. */
  folderCount?: number;
  noteCount?: number;
};

type Kind = TrashItem['kind'];

// The folder and the folders deleted with it, at any depth (same deleted_at, still in the bin).
const DELETED_SUBTREE = `WITH RECURSIVE subtree(id) AS (
  SELECT ?
  UNION ALL
  SELECT f.id FROM folders f JOIN subtree ON f.parent_id = subtree.id
   WHERE f.deleted_at = ? AND f.purged_at IS NULL
)`;

// In the bin, and not there only because the folder it was in was deleted at the same moment.
const IN_BIN = (alias: string, parentColumn: string) => `
  ${alias}.deleted_at IS NOT NULL AND ${alias}.purged_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM folders p
     WHERE p.id = ${alias}.${parentColumn} AND p.deleted_at = ${alias}.deleted_at AND p.purged_at IS NULL
  )`;

/** Folders and notes in the bin, most recently deleted first. */
export async function listTrash(db: SQLiteDatabase): Promise<TrashItem[]> {
  const [folders, notes] = await Promise.all([
    db.getAllAsync<{ id: string; parent_id: string | null; name: string; deleted_at: string }>(
      `SELECT id, parent_id, name, deleted_at FROM folders f WHERE ${IN_BIN('f', 'parent_id')}`,
    ),
    db.getAllAsync<{ id: string; folder_id: string | null; title: string; style: NoteStyle; deleted_at: string }>(
      `SELECT id, folder_id, title, style, deleted_at FROM notes n WHERE ${IN_BIN('n', 'folder_id')}`,
    ),
  ]);
  const items: TrashItem[] = [];
  for (const f of folders) {
    const inside = await deletedWith(db, f.id, f.deleted_at);
    items.push({
      kind: 'folder',
      id: f.id,
      name: f.name,
      deletedAt: f.deleted_at,
      path: await pathOf(db, f.parent_id),
      folderCount: inside.folderIds.length - 1,
      noteCount: inside.noteIds.length,
    });
  }
  for (const n of notes) {
    items.push({
      kind: 'note',
      id: n.id,
      name: n.title,
      style: n.style,
      deletedAt: n.deleted_at,
      path: await pathOf(db, n.folder_id),
    });
  }
  return items.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0));
}

/** How many items are in the bin. */
export async function countTrash(db: SQLiteDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM folders f WHERE ${IN_BIN('f', 'parent_id')})
          + (SELECT COUNT(*) FROM notes n WHERE ${IN_BIN('n', 'folder_id')}) AS n`,
  );
  return row?.n ?? 0;
}

/** The days left before an item deleted at `deletedAt` is emptied from the bin (at least 0). */
export function daysLeft(deletedAt: string, now = new Date()): number {
  const ms = new Date(deletedAt).getTime() + TRASH_DAYS * 86_400_000 - now.getTime();
  return Math.max(0, Math.ceil(ms / 86_400_000));
}

/** The folder path, deleted folders included (they are where it was). */
async function pathOf(db: SQLiteDatabase, folderId: string | null): Promise<FolderCrumb[]> {
  if (!folderId) return [];
  return db.getAllAsync<FolderCrumb>(
    `WITH RECURSIVE path(id, parent_id, name, depth) AS (
       SELECT id, parent_id, name, 0 FROM folders WHERE id = ?
       UNION ALL
       SELECT f.id, f.parent_id, f.name, path.depth + 1 FROM folders f JOIN path ON f.id = path.parent_id
     )
     SELECT id, name FROM path ORDER BY depth DESC`,
    folderId,
  );
}

/** A deleted folder, the folders deleted with it, and the notes in them deleted with it. */
async function deletedWith(
  db: SQLiteDatabase,
  folderId: string,
  deletedAt: string,
): Promise<{ folderIds: string[]; noteIds: string[] }> {
  const folders = await db.getAllAsync<{ id: string }>(`${DELETED_SUBTREE} SELECT id FROM subtree`, folderId, deletedAt);
  const folderIds = folders.map((f) => f.id);
  if (folderIds.length === 0) return { folderIds, noteIds: [] };
  const notes = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM notes
      WHERE folder_id IN (${folderIds.map(() => '?').join(', ')}) AND deleted_at = ? AND purged_at IS NULL`,
    ...folderIds,
    deletedAt,
  );
  return { folderIds, noteIds: notes.map((n) => n.id) };
}

/** Whether a folder is there (not deleted); null, the top level, always is. */
async function isLiveFolder(db: SQLiteDatabase, id: string | null): Promise<boolean> {
  if (!id) return true;
  const row = await db.getFirstAsync<{ id: string }>('SELECT id FROM folders WHERE id = ? AND deleted_at IS NULL', id);
  return row !== null;
}

/** The name, or "Name (2)", "Name (3)"… if a folder there already has it. */
async function freeFolderName(db: SQLiteDatabase, parentId: string | null, name: string): Promise<string> {
  const rows = await db.getAllAsync<{ name: string }>(
    'SELECT name FROM folders WHERE parent_id IS ? AND deleted_at IS NULL',
    parentId,
  );
  const taken = new Set(rows.map((r) => r.name.trim().toLowerCase()));
  const base = name.trim();
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * Takes an item out of the bin, back where it was. If the folder it was in has been deleted
 * since, it goes to the top level instead. A restored folder whose name is now used there
 * gets a number added: "Physics (2)". Returns the folder it went into (null = top level).
 */
export async function restoreFromTrash(db: SQLiteDatabase, kind: Kind, id: string): Promise<string | null> {
  const now = new Date().toISOString();
  let placedIn: string | null = null;
  await db.withTransactionAsync(async () => {
    if (kind === 'note') {
      const note = await db.getFirstAsync<{ folder_id: string | null }>(
        'SELECT folder_id FROM notes WHERE id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL',
        id,
      );
      if (!note) return;
      placedIn = (await isLiveFolder(db, note.folder_id)) ? note.folder_id : null;
      await db.runAsync(
        'UPDATE notes SET deleted_at = NULL, folder_id = ?, updated_at = ? WHERE id = ?',
        placedIn,
        now,
        id,
      );
      return;
    }

    const folder = await db.getFirstAsync<{ parent_id: string | null; name: string; deleted_at: string }>(
      'SELECT parent_id, name, deleted_at FROM folders WHERE id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL',
      id,
    );
    if (!folder) return;
    const { folderIds, noteIds } = await deletedWith(db, id, folder.deleted_at);
    placedIn = (await isLiveFolder(db, folder.parent_id)) ? folder.parent_id : null;
    const name = await freeFolderName(db, placedIn, folder.name);
    await db.runAsync(
      'UPDATE folders SET deleted_at = NULL, parent_id = ?, name = ?, updated_at = ? WHERE id = ?',
      placedIn,
      name,
      now,
      id,
    );
    for (const folderId of folderIds.slice(1)) {
      await db.runAsync('UPDATE folders SET deleted_at = NULL, updated_at = ? WHERE id = ?', now, folderId);
    }
    for (const noteId of noteIds) {
      await db.runAsync('UPDATE notes SET deleted_at = NULL, updated_at = ? WHERE id = ?', now, noteId);
    }
  });
  return placedIn;
}

/** Deletes an item in the bin for good, with everything that went in with it. */
export async function deleteForever(db: SQLiteDatabase, kind: Kind, id: string): Promise<void> {
  await db.withTransactionAsync(() => purge(db, kind, id, new Date().toISOString()));
}

async function purge(db: SQLiteDatabase, kind: Kind, id: string, now: string): Promise<void> {
  const table = kind === 'note' ? 'notes' : 'folders';
  const row = await db.getFirstAsync<{ deleted_at: string }>(
    `SELECT deleted_at FROM ${table} WHERE id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL`,
    id,
  );
  if (!row) return;
  if (kind === 'note') {
    await db.runAsync('UPDATE notes SET purged_at = ? WHERE id = ?', now, id);
    return;
  }
  const { folderIds, noteIds } = await deletedWith(db, id, row.deleted_at);
  for (const noteId of noteIds) await db.runAsync('UPDATE notes SET purged_at = ? WHERE id = ?', now, noteId);
  for (const folderId of folderIds) await db.runAsync('UPDATE folders SET purged_at = ? WHERE id = ?', now, folderId);
}

/** Deletes everything in the bin for good. */
export async function emptyTrash(db: SQLiteDatabase): Promise<void> {
  const items = await listTrash(db);
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    for (const item of items) await purge(db, item.kind, item.id, now);
  });
}

/** Empties what has been in the bin for more than TRASH_DAYS. Returns how many items went. */
export async function purgeOldTrash(db: SQLiteDatabase, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - TRASH_DAYS * 86_400_000).toISOString();
  const old = (await listTrash(db)).filter((item) => item.deletedAt < cutoff);
  if (old.length === 0) return 0;
  const at = now.toISOString();
  await db.withTransactionAsync(async () => {
    for (const item of old) await purge(db, item.kind, item.id, at);
  });
  return old.length;
}

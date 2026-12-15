import type { SQLiteDatabase } from 'expo-sqlite';

import { mendLatex } from '@/lib/math-text';
import { recallsChanged } from '@/lib/recall-events';

import type { FolderCrumb, NoteStyle } from './types';

// The recycle bin for notes, their tabs, folders, decks and cards.
//
// Deleting one only sets deleted_at, so it is gone from every list (and from AI apps), but it
// stays in the bin and can be restored. A folder goes in with everything inside it, and a deck
// with its cards, all with the same deleted_at, so the bin shows the folder or deck once and
// restores or empties it as one item. A note's tabs and handwriting pages go in with it the same
// way (db.ts, v15 and v19). purged_at marks what was emptied from the bin, or deleted more than
// TRASH_DAYS ago: it is gone for good, and its attachments' files are removed (see db.ts, v24 and v30).

/** How long something deleted stays in the bin. */
export const TRASH_DAYS = 30;

export type TrashItem = {
  kind: 'folder' | 'note' | 'tab' | 'deck' | 'card';
  id: string;
  /** A folder's or deck's name, a note's or tab's title or a card's question (with its formatting marks). */
  name: string;
  deletedAt: string;
  /** Notes, tabs (their note's) and folders: where it was, top level first (empty = the top level). */
  path: FolderCrumb[];
  /** Notes only. */
  style?: NoteStyle;
  /** Folders only: what went in the bin with it, at any depth. */
  folderCount?: number;
  noteCount?: number;
  /** Decks only: the cards that went in the bin with it. */
  cardCount?: number;
  /** Cards only: the deck it was in, and whether that is deleted too (restoring brings it back). */
  deckName?: string;
  deckDeleted?: boolean;
  /** Tabs only: the note it was in, and whether that is deleted too (restoring brings it back). */
  noteTitle?: string;
  noteDeleted?: boolean;
};

type Kind = TrashItem['kind'];

const TABLES: Record<Kind, string> = { folder: 'folders', note: 'notes', tab: 'note_tabs', deck: 'decks', card: 'cards' };

// The folder and the folders deleted with it, at any depth (same deleted_at, still in the bin).
const DELETED_SUBTREE = `WITH RECURSIVE subtree(id) AS (
  SELECT ?
  UNION ALL
  SELECT f.id FROM folders f JOIN subtree ON f.parent_id = subtree.id
   WHERE f.deleted_at = ? AND f.purged_at IS NULL
)`;

// In the bin, and not there only because the folder or deck it was in was deleted at the same moment.
const IN_BIN = (alias: string, parentColumn: string, parents = 'folders') => `
  ${alias}.deleted_at IS NOT NULL AND ${alias}.purged_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM ${parents} p
     WHERE p.id = ${alias}.${parentColumn} AND p.deleted_at = ${alias}.deleted_at AND p.purged_at IS NULL
  )`;
const DECK_IN_BIN = 'd.deleted_at IS NOT NULL AND d.purged_at IS NULL';
const CARD_IN_BIN = IN_BIN('c', 'deck_id', 'decks');
// A tab is nothing without its note, so once the note is gone for good its tabs are too.
const TABS_IN_BIN = `note_tabs t JOIN notes n ON n.id = t.note_id
  WHERE t.deleted_at IS NOT NULL AND t.purged_at IS NULL AND n.purged_at IS NULL AND n.deleted_at IS NOT t.deleted_at`;

/** What is in the bin, most recently deleted first. */
export async function listTrash(db: SQLiteDatabase): Promise<TrashItem[]> {
  const [folders, notes, tabs, decks, cards] = await Promise.all([
    db.getAllAsync<{ id: string; parent_id: string | null; name: string; deleted_at: string }>(
      `SELECT id, parent_id, name, deleted_at FROM folders f WHERE ${IN_BIN('f', 'parent_id')}`,
    ),
    db.getAllAsync<{ id: string; folder_id: string | null; title: string; style: NoteStyle; deleted_at: string }>(
      `SELECT id, folder_id, title, style, deleted_at FROM notes n WHERE ${IN_BIN('n', 'folder_id')}`,
    ),
    db.getAllAsync<{ id: string; title: string; deleted_at: string; note_title: string; folder_id: string | null; note_deleted_at: string | null }>(
      `SELECT t.id, t.title, t.deleted_at, n.title AS note_title, n.folder_id, n.deleted_at AS note_deleted_at FROM ${TABS_IN_BIN}`,
    ),
    db.getAllAsync<{ id: string; name: string; deleted_at: string; card_count: number }>(
      `SELECT id, name, deleted_at,
              (SELECT COUNT(*) FROM cards c
                WHERE c.deck_id = d.id AND c.deleted_at = d.deleted_at AND c.purged_at IS NULL) AS card_count
         FROM decks d WHERE ${DECK_IN_BIN}`,
    ),
    db.getAllAsync<{ id: string; front: string; deleted_at: string; deck_name: string | null; deck_deleted_at: string | null }>(
      `SELECT c.id, c.front, c.deleted_at, d.name AS deck_name, d.deleted_at AS deck_deleted_at
         FROM cards c LEFT JOIN decks d ON d.id = c.deck_id WHERE ${CARD_IN_BIN}`,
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
      noteCount: inside.notes.length,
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
  for (const t of tabs) {
    items.push({
      kind: 'tab',
      id: t.id,
      name: t.title,
      deletedAt: t.deleted_at,
      path: await pathOf(db, t.folder_id),
      noteTitle: t.note_title,
      noteDeleted: t.note_deleted_at !== null,
    });
  }
  for (const d of decks) {
    items.push({ kind: 'deck', id: d.id, name: d.name, deletedAt: d.deleted_at, path: [], cardCount: d.card_count });
  }
  for (const c of cards) {
    items.push({
      kind: 'card',
      id: c.id,
      name: mendLatex(c.front),
      deletedAt: c.deleted_at,
      path: [],
      deckName: c.deck_name ?? '',
      deckDeleted: c.deck_deleted_at !== null,
    });
  }
  return items.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0));
}

/** How many items are in the bin. */
export async function countTrash(db: SQLiteDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM folders f WHERE ${IN_BIN('f', 'parent_id')})
          + (SELECT COUNT(*) FROM notes n WHERE ${IN_BIN('n', 'folder_id')})
          + (SELECT COUNT(*) FROM ${TABS_IN_BIN})
          + (SELECT COUNT(*) FROM decks d WHERE ${DECK_IN_BIN})
          + (SELECT COUNT(*) FROM cards c WHERE ${CARD_IN_BIN}) AS n`,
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
): Promise<{ folderIds: string[]; notes: { id: string; folder_id: string }[] }> {
  const folders = await db.getAllAsync<{ id: string }>(`${DELETED_SUBTREE} SELECT id FROM subtree`, folderId, deletedAt);
  const folderIds = folders.map((f) => f.id);
  if (folderIds.length === 0) return { folderIds, notes: [] };
  const notes = await db.getAllAsync<{ id: string; folder_id: string }>(
    `SELECT id, folder_id FROM notes
      WHERE folder_id IN (${folderIds.map(() => '?').join(', ')}) AND deleted_at = ? AND purged_at IS NULL`,
    ...folderIds,
    deletedAt,
  );
  return { folderIds, notes };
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

/** Brings back a note in the bin, in `folderId`, with the tabs and handwriting pages that went in with it. */
async function restoreNote(db: SQLiteDatabase, id: string, deletedAt: string, folderId: string | null, now: string): Promise<void> {
  await db.runAsync('UPDATE notes SET deleted_at = NULL, folder_id = ?, updated_at = ? WHERE id = ?', folderId, now, id);
  // Their updated_at stays, as it did when they were deleted with the note: nothing in them changed.
  for (const table of ['note_tabs', 'note_pages']) {
    await db.runAsync(`UPDATE ${table} SET deleted_at = NULL WHERE note_id = ? AND deleted_at = ?`, id, deletedAt);
  }
}

/**
 * Brings back a tab in the bin, where it was among its note's tabs. If its note is in the bin too,
 * that comes back with it. Returns the note's folder.
 */
async function restoreTab(db: SQLiteDatabase, id: string, now: string): Promise<string | null> {
  const tab = await db.getFirstAsync<{ note_id: string; folder_id: string | null; note_deleted_at: string | null }>(
    `SELECT t.note_id, n.folder_id, n.deleted_at AS note_deleted_at FROM ${TABS_IN_BIN} AND t.id = ?`,
    id,
  );
  if (!tab) return null;
  let folderId = tab.folder_id;
  if (tab.note_deleted_at) {
    if (!(await isLiveFolder(db, folderId))) folderId = null;
    await restoreNote(db, tab.note_id, tab.note_deleted_at, folderId, now);
  }
  await db.runAsync('UPDATE note_tabs SET deleted_at = NULL, updated_at = ? WHERE id = ?', now, id);
  return folderId;
}

/** Brings back a deck in the bin, with the cards and card groups that went in with it. */
async function restoreDeck(db: SQLiteDatabase, id: string, deletedAt: string, now: string): Promise<void> {
  await db.runAsync(
    'UPDATE cards SET deleted_at = NULL, updated_at = ? WHERE deck_id = ? AND deleted_at = ? AND purged_at IS NULL',
    now,
    id,
    deletedAt,
  );
  await db.runAsync(
    'UPDATE card_groups SET deleted_at = NULL, updated_at = ? WHERE deck_id = ? AND deleted_at = ?',
    now,
    id,
    deletedAt,
  );
  await db.runAsync('UPDATE decks SET deleted_at = NULL, updated_at = ? WHERE id = ?', now, id);
}

/**
 * Brings back a card in the bin. A card is always in a deck, so if its deck is in the bin that
 * comes back with it, and if its deck is gone for good the deck comes back with only this card.
 */
async function restoreCard(db: SQLiteDatabase, id: string, now: string): Promise<void> {
  const card = await db.getFirstAsync<{ deck_id: string; deck_deleted_at: string | null; deck_purged_at: string | null }>(
    `SELECT c.deck_id, d.deleted_at AS deck_deleted_at, d.purged_at AS deck_purged_at
       FROM cards c JOIN decks d ON d.id = c.deck_id
      WHERE c.id = ? AND c.deleted_at IS NOT NULL AND c.purged_at IS NULL`,
    id,
  );
  if (!card) return;
  if (card.deck_purged_at) {
    await db.runAsync('UPDATE decks SET deleted_at = NULL, purged_at = NULL, updated_at = ? WHERE id = ?', now, card.deck_id);
  } else if (card.deck_deleted_at) {
    await restoreDeck(db, card.deck_id, card.deck_deleted_at, now);
  }
  // Its group may have been deleted since: then it is in no group, like the others that were in it.
  await db.runAsync(
    `UPDATE cards SET deleted_at = NULL, updated_at = ?,
            group_id = (SELECT g.id FROM card_groups g WHERE g.id = cards.group_id AND g.deleted_at IS NULL)
      WHERE id = ?`,
    now,
    id,
  );
}

/**
 * Takes an item out of the bin, back where it was. If the folder it was in has been deleted
 * since, it goes to the top level instead. A restored folder whose name is now used there
 * gets a number added: "Physics (2)". Returns the folder it went into, for a tab its note's
 * (null = top level, and for decks and cards).
 */
export async function restoreFromTrash(db: SQLiteDatabase, kind: Kind, id: string): Promise<string | null> {
  const now = new Date().toISOString();
  let placedIn: string | null = null;
  await db.withTransactionAsync(async () => {
    if (kind === 'card') return restoreCard(db, id, now);
    if (kind === 'tab') {
      placedIn = await restoreTab(db, id, now);
      return;
    }
    if (kind === 'deck') {
      const deck = await db.getFirstAsync<{ deleted_at: string }>(
        'SELECT deleted_at FROM decks WHERE id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL',
        id,
      );
      if (deck) await restoreDeck(db, id, deck.deleted_at, now);
      return;
    }
    if (kind === 'note') {
      const note = await db.getFirstAsync<{ folder_id: string | null; deleted_at: string }>(
        'SELECT folder_id, deleted_at FROM notes WHERE id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL',
        id,
      );
      if (!note) return;
      placedIn = (await isLiveFolder(db, note.folder_id)) ? note.folder_id : null;
      await restoreNote(db, id, note.deleted_at, placedIn, now);
      return;
    }

    const folder = await db.getFirstAsync<{ parent_id: string | null; name: string; deleted_at: string }>(
      'SELECT parent_id, name, deleted_at FROM folders WHERE id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL',
      id,
    );
    if (!folder) return;
    const { folderIds, notes } = await deletedWith(db, id, folder.deleted_at);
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
    for (const note of notes) await restoreNote(db, note.id, folder.deleted_at, note.folder_id, now);
  });
  // A card that is back may be waiting for its "Recall me" time.
  if (kind === 'deck' || kind === 'card') recallsChanged();
  return placedIn;
}

/** Deletes an item in the bin for good, with everything that went in with it. */
export async function deleteForever(db: SQLiteDatabase, kind: Kind, id: string): Promise<void> {
  await db.withTransactionAsync(() => purge(db, kind, id, new Date().toISOString()));
}

async function purge(db: SQLiteDatabase, kind: Kind, id: string, now: string): Promise<void> {
  const row = await db.getFirstAsync<{ deleted_at: string }>(
    `SELECT deleted_at FROM ${TABLES[kind]} WHERE id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL`,
    id,
  );
  if (!row) return;
  if (kind !== 'folder') {
    if (kind === 'deck') {
      await db.runAsync(
        'UPDATE cards SET purged_at = ? WHERE deck_id = ? AND deleted_at = ? AND purged_at IS NULL',
        now,
        id,
        row.deleted_at,
      );
    }
    await db.runAsync(`UPDATE ${TABLES[kind]} SET purged_at = ? WHERE id = ?`, now, id);
    return;
  }
  const { folderIds, notes } = await deletedWith(db, id, row.deleted_at);
  for (const note of notes) await db.runAsync('UPDATE notes SET purged_at = ? WHERE id = ?', now, note.id);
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

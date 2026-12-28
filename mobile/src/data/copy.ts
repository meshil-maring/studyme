// Copying decks, cards, notes and folders. Whole rows are copied, so new columns come along.
// Attached files are copied too: removing one from the original must not break the copy.
import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import { keepFile } from '@/lib/attachment-files';

import { FolderMoveError, getFolderPath } from './folders';

type Row = Record<string, string | number | null>;

async function insert(db: SQLiteDatabase, table: string, row: Row): Promise<void> {
  const keys = Object.keys(row);
  await db.runAsync(
    `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
    ...keys.map((k) => row[k]),
  );
}

const liveRows = (db: SQLiteDatabase, table: string, column: string, value: string) =>
  db.getAllAsync<Row>(`SELECT * FROM ${table} WHERE ${column} = ? AND deleted_at IS NULL ORDER BY created_at`, value);

const liveRow = (db: SQLiteDatabase, table: string, id: string) =>
  db.getFirstAsync<Row>(`SELECT * FROM ${table} WHERE id = ? AND deleted_at IS NULL`, id);

/** This device's own copy of an attached file; '' to have it downloaded from the account again. */
async function copyFile(row: Row): Promise<string> {
  const uri = String(row.uri ?? '');
  if (!uri) return '';
  try {
    return await keepFile({ uri, name: String(row.name ?? ''), mimeType: (row.mime_type as string | null) ?? null });
  } catch {
    return '';
  }
}

/** "Physics (copy)", then "Physics (copy 2)", so the name isn't one already taken. */
export function copyName(name: string, taken: string[]): string {
  const used = new Set(taken.map((t) => t.trim().toLowerCase()));
  if (!used.has(name.trim().toLowerCase())) return name;
  for (let n = 1; ; n++) {
    const next = `${name} (copy${n === 1 ? '' : ` ${n}`})`;
    if (!used.has(next.toLowerCase())) return next;
  }
}

/** One card into a deck, as a new card: not rated and not a favourite yet. */
async function copyCard(db: SQLiteDatabase, card: Row, deckId: string, groupId: string | null, at: string) {
  const id = randomUUID();
  await insert(db, 'cards', {
    ...card,
    id,
    deck_id: deckId,
    group_id: groupId,
    created_at: at,
    updated_at: at,
    favorited_at: null,
    rating: null,
    rated_at: null,
  });
  for (const file of await liveRows(db, 'attachments', 'card_id', String(card.id))) {
    await insert(db, 'attachments', { ...file, id: randomUUID(), card_id: id, uri: await copyFile(file), created_at: at });
  }
}

/** Copies cards into a deck. They stay in their group only when it is the same deck. */
export async function copyCards(db: SQLiteDatabase, cardIds: string[], deckId: string): Promise<void> {
  const start = Date.now();
  let i = 0;
  for (const cardId of cardIds) {
    const card = await liveRow(db, 'cards', cardId);
    if (!card) continue;
    const group = card.deck_id === deckId ? ((card.group_id as string | null) ?? null) : null;
    // A millisecond apart, so they stay in order.
    await copyCard(db, card, deckId, group, new Date(start + i++).toISOString());
  }
}

/** A second deck with the same groups and cards, and no study history. */
export async function duplicateDeck(db: SQLiteDatabase, deckId: string): Promise<void> {
  const deck = await liveRow(db, 'decks', deckId);
  if (!deck) return;
  const names = await db.getAllAsync<{ name: string }>('SELECT name FROM decks WHERE deleted_at IS NULL');
  const id = randomUUID();
  const start = Date.now();
  const now = new Date(start).toISOString();
  await insert(db, 'decks', {
    ...deck,
    id,
    name: copyName(String(deck.name), names.map((n) => n.name)),
    created_at: now,
    updated_at: now,
    last_studied_at: null,
    study_seconds: 0,
  });
  const groups = new Map<string, string>();
  for (const group of await liveRows(db, 'card_groups', 'deck_id', deckId)) {
    const groupId = randomUUID();
    groups.set(String(group.id), groupId);
    await insert(db, 'card_groups', { ...group, id: groupId, deck_id: id, created_at: now, updated_at: now });
  }
  let i = 0;
  for (const card of await liveRows(db, 'cards', 'deck_id', deckId)) {
    await copyCard(db, card, id, groups.get(String(card.group_id)) ?? null, new Date(start + i++).toISOString());
  }
}

/** A note with its tags, files and handwriting, into a folder (null = top level). */
async function copyNote(db: SQLiteDatabase, note: Row, folderId: string | null, title: string): Promise<void> {
  const id = randomUUID();
  const now = new Date().toISOString();
  const files = await liveRows(db, 'note_attachments', 'note_id', String(note.id));
  const newIds = new Map(files.map((file) => [String(file.id), randomUUID()]));
  // The text places images by their id, so it has to point at the copies.
  const repoint = (text: string) => [...newIds].reduce((t, [from, to]) => t.split(from).join(to), text);
  await insert(db, 'notes', {
    ...note,
    id,
    folder_id: folderId,
    title,
    body: repoint(String(note.body ?? '')),
    cornell_rows: repoint(String(note.cornell_rows ?? '[]')),
    summary: repoint(String(note.summary ?? '')),
    favorited_at: null,
    study_marks: null,
    created_at: now,
    updated_at: now,
  });
  for (const file of files) {
    await insert(db, 'note_attachments', { ...file, id: newIds.get(String(file.id))!, note_id: id, uri: await copyFile(file) });
  }
  const tags = await db.getAllAsync<{ tag_id: string }>(
    'SELECT tag_id FROM note_tags WHERE note_id = ? AND deleted_at IS NULL',
    String(note.id),
  );
  for (const { tag_id } of tags) await insert(db, 'note_tags', { note_id: id, tag_id, created_at: now });
  for (const page of await liveRows(db, 'note_pages', 'note_id', String(note.id))) {
    await insert(db, 'note_pages', { ...page, id: `${id}:${page.page}`, note_id: id });
  }
  for (const tab of await liveRows(db, 'note_tabs', 'note_id', String(note.id))) {
    await insert(db, 'note_tabs', { ...tab, id: randomUUID(), note_id: id, created_at: now, updated_at: now });
  }
}

async function copyFolder(db: SQLiteDatabase, folder: Row, parentId: string | null, name: string): Promise<void> {
  // Read what's inside first, so a folder never copies its own copy.
  const notes = await liveRows(db, 'notes', 'folder_id', String(folder.id));
  const folders = await liveRows(db, 'folders', 'parent_id', String(folder.id));
  const id = randomUUID();
  const now = new Date().toISOString();
  await insert(db, 'folders', {
    ...folder,
    id,
    parent_id: parentId,
    name,
    favorited_at: null,
    created_at: now,
    updated_at: now,
  });
  for (const note of notes) await copyNote(db, note, id, String(note.title));
  for (const inside of folders) await copyFolder(db, inside, id, String(inside.name));
}

/**
 * Copies folders (with everything in them) and notes into a folder (null = top level).
 * A name already there gets "(copy)". A folder can't be copied into itself.
 */
export async function copyItems(
  db: SQLiteDatabase,
  { folderIds, noteIds }: { folderIds: string[]; noteIds: string[] },
  targetId: string | null,
): Promise<void> {
  const inside = new Set((await getFolderPath(db, targetId)).map((f) => f.id));
  const folders: Row[] = [];
  for (const id of folderIds) {
    const folder = await liveRow(db, 'folders', id);
    if (!folder) continue;
    if (inside.has(id)) throw new FolderMoveError(String(folder.name));
    folders.push(folder);
  }
  for (const folder of folders) {
    const there = await db.getAllAsync<{ name: string }>(
      'SELECT name FROM folders WHERE parent_id IS ? AND deleted_at IS NULL',
      targetId,
    );
    await copyFolder(db, folder, targetId, copyName(String(folder.name), there.map((f) => f.name)));
  }
  for (const id of noteIds) {
    const note = await liveRow(db, 'notes', id);
    if (!note) continue;
    const there = await db.getAllAsync<{ title: string }>(
      'SELECT title FROM notes WHERE folder_id IS ? AND deleted_at IS NULL',
      targetId,
    );
    await copyNote(db, note, targetId, copyName(String(note.title), there.map((n) => n.title)));
  }
}

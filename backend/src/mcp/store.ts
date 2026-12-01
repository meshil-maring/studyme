import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { lockUser, writeChanges, type Change, type SyncedTable } from '../sync/sync.ts';

// Reads and writes a user's decks, cards, folders, notes and tags for the MCP tools.
//
// The server keeps each record as the app's own SQLite row (snake_case columns) in
// synced_rows, so rows written here must look exactly like the ones the app writes
// (see mobile/src/data/db.ts). The next sync carries them to the user's devices.

type Row = Record<string, unknown> & { id: string };

export type DeckRow = Row & { name: string; description: string; created_at: string; updated_at: string };
export type CardRow = Row & {
  deck_id: string;
  group_id?: string | null;
  /** The note the card was made from; the app opens it from the card. */
  note_id?: string | null;
  front: string;
  back: string;
  created_at: string;
};
export type CardGroupRow = Row & { deck_id: string; name: string; position: number; created_at: string };
export type FolderRow = Row & { parent_id: string | null; name: string };
export type NoteRow = Row & {
  folder_id: string | null;
  title: string;
  /** handwritten = drawn in the app with a finger or pen; `body` holds the drawing (JSON), not text. */
  style: 'plain' | 'cornell' | 'handwritten';
  body: string;
  cornell_rows: string;
  summary: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
export type TagRow = Row & { name: string; color: string };
export type NoteTagRow = { note_id: string; tag_id: string; deleted_at: string | null };

/** The most tags a note can have (same as the app's MAX_TAGS_PER_NOTE). */
export const MAX_TAGS_PER_NOTE = 3;

/** Same order as the app's tag colours (mobile/src/lib/tags.ts), so new tags look different. */
const TAG_COLORS = ['blue', 'teal', 'orange', 'red', 'amber', 'purple', 'pink', 'gray'] as const;

/** A problem the AI app can fix, e.g. an unknown id; it is shown to the AI instead of failing the call. */
export class ToolError extends Error {}

/** Sorts names the way people expect: "Chapter 2" before "Chapter 10", ignoring case. */
export function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** A user's records in one table that haven't been deleted. */
export async function liveRows<T>(db: Db, userId: string, table: SyncedTable): Promise<T[]> {
  const result = await db.execute(sql`
    SELECT data FROM synced_rows
     WHERE user_id = ${userId} AND table_name = ${table} AND (data->>'deleted_at') IS NULL`);
  return (result.rows as { data: T }[]).map((r) => r.data);
}

export async function liveRow<T>(db: Db, userId: string, table: SyncedTable, id: string): Promise<T | null> {
  const result = await db.execute(sql`
    SELECT data FROM synced_rows
     WHERE user_id = ${userId} AND table_name = ${table} AND row_id = ${id} AND (data->>'deleted_at') IS NULL`);
  return (result.rows as { data: T }[])[0]?.data ?? null;
}

export type NewRow = { table: SyncedTable; id: string; data: Record<string, unknown> };

/** Saves new rows for the user in one transaction. */
export async function save(db: Db, userId: string, rows: NewRow[]) {
  const modifiedAt = new Date().toISOString();
  const changes: Change[] = rows.map((r) => ({ ...r, modifiedAt }));
  await db.transaction(async (tx) => {
    await lockUser(tx, userId);
    await writeChanges(tx, userId, changes);
  });
}

// --- folders -----------------------------------------------------------------------

/** "Class 10 / Physics / Chapter 1" for every folder, by id. */
export function folderPaths(folders: FolderRow[]): Map<string, string> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const paths = new Map<string, string>();
  for (const folder of folders) {
    const names: string[] = [];
    let current: FolderRow | undefined = folder;
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      current = current.parent_id ? byId.get(current.parent_id) : undefined;
    }
    paths.set(folder.id, names.join(' / '));
  }
  return paths;
}

/** The folder at this path of names (null = top level), matching names as the app does. */
export function findFolder(folders: FolderRow[], path: string[]): { id: string | null; names: string[] } {
  let id: string | null = null;
  const names: string[] = [];
  for (const raw of path) {
    const name = raw.trim();
    if (!name) continue;
    const found = folders
      .filter((f) => (f.parent_id ?? null) === id && sameName(f.name, name))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0];
    if (!found) throw new ToolError(`No folder "${[...names, name].join(' / ')}". Use list_folders to see the folders.`);
    id = found.id;
    names.push(found.name);
  }
  return { id, names };
}

/**
 * The folder at this path, with rows for the folders on it that don't exist yet (reusing the
 * ones that do). `folders` gets the new ones too, so later calls see them.
 */
export function ensureFolderPath(folders: FolderRow[], path: string[], now: string, createdBy: string) {
  let id: string | null = null;
  const names: string[] = [];
  const rows: NewRow[] = [];
  for (const raw of path) {
    const name = raw.trim();
    if (!name) continue;
    names.push(name);
    const existing = folders
      .filter((f) => (f.parent_id ?? null) === id && sameName(f.name, name))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0];
    if (existing) {
      id = existing.id;
      continue;
    }
    const newId = randomUUID();
    const folder = { id: newId, parent_id: id, name, created_at: now, updated_at: now, deleted_at: null, favorited_at: null, created_by: createdBy };
    folders.push(folder);
    rows.push({ table: 'folders', id: newId, data: folder });
    id = newId;
  }
  return { id, names, rows };
}

export async function listFolders(db: Db, userId: string): Promise<{ id: string; path: string }[]> {
  const paths = folderPaths(await liveRows<FolderRow>(db, userId, 'folders'));
  return [...paths].map(([id, path]) => ({ id, path })).sort((a, b) => compareNames(a.path, b.path));
}

// --- decks and cards ---------------------------------------------------------------

export async function listDecks(db: Db, userId: string) {
  const [decks, cards] = await Promise.all([
    liveRows<DeckRow>(db, userId, 'decks'),
    liveRows<CardRow>(db, userId, 'cards'),
  ]);
  const counts = new Map<string, number>();
  for (const card of cards) counts.set(card.deck_id, (counts.get(card.deck_id) ?? 0) + 1);
  return decks
    .map((d) => ({ id: d.id, name: d.name, description: d.description, cardCount: counts.get(d.id) ?? 0 }))
    .sort((a, b) => compareNames(a.name, b.name));
}

export async function getDeck(db: Db, userId: string, deckId: string) {
  const deck = await liveRow<DeckRow>(db, userId, 'decks', deckId);
  if (!deck) throw new ToolError(`No deck with id ${deckId}. Use list_decks to see the decks.`);
  const [allCards, groups] = await Promise.all([liveRows<CardRow>(db, userId, 'cards'), deckGroups(db, userId, deckId)]);
  const cards = allCards
    .filter((c) => c.deck_id === deckId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const groupNames = new Map(groups.map((g) => [g.id, g.name]));
  return {
    id: deck.id,
    name: deck.name,
    description: deck.description,
    groups: groups.map((g) => g.name),
    cards: cards.map((c) => {
      const group = c.group_id ? groupNames.get(c.group_id) : undefined;
      return { id: c.id, front: c.front, back: c.back, ...(group ? { group } : {}), ...(c.note_id ? { noteId: c.note_id } : {}) };
    }),
  };
}

/** A card to add; `group` names the group of the deck to put it in (made if missing). */
export type CardInput = { front: string; back: string; group?: string };

/** The deck's card groups, in the app's order. */
export async function deckGroups(db: Db, userId: string, deckId: string): Promise<CardGroupRow[]> {
  return (await liveRows<CardGroupRow>(db, userId, 'card_groups'))
    .filter((g) => g.deck_id === deckId)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.created_at).localeCompare(String(b.created_at)));
}

/**
 * The group id for each card (null = no group), reusing the deck's groups by name (ignoring
 * case) and making rows for the groups that don't exist yet, at the end of the deck.
 */
export function resolveGroups(deckId: string, existing: CardGroupRow[], cards: CardInput[], now: string) {
  const groups = [...existing];
  const newRows: { table: 'card_groups'; id: string; data: Record<string, unknown> }[] = [];
  let position = groups.reduce((max, g) => Math.max(max, g.position ?? 0), -1);
  const groupIds = cards.map((card) => {
    const name = card.group?.trim();
    if (!name) return null;
    const found = groups.find((g) => sameName(g.name, name));
    if (found) return found.id;
    const id = randomUUID();
    position += 1;
    const group = { id, deck_id: deckId, name, position, created_at: now, updated_at: now, deleted_at: null };
    groups.push(group);
    newRows.push({ table: 'card_groups', id, data: group });
    return id;
  });
  return { groupIds, newRows, groupNames: newRows.map((r) => r.data.name as string) };
}

/** Checks that the cards' note exists, so a card never links to a note the user can't open. */
async function checkNote(db: Db, userId: string, noteId: string | undefined): Promise<string | null> {
  if (!noteId) return null;
  if (!(await liveRow<NoteRow>(db, userId, 'notes', noteId))) {
    throw new ToolError(`No note with id ${noteId}. Use list_notes to see the notes.`);
  }
  return noteId;
}

function cardRows(
  deckId: string,
  cards: CardInput[],
  groupIds: (string | null)[],
  now: string,
  createdBy: string,
  noteId: string | null,
) {
  // A millisecond apart, so the app shows them in the order given.
  const start = Date.parse(now);
  return cards.map((card, i) => {
    const id = randomUUID();
    const at = new Date(start + i).toISOString();
    return {
      table: 'cards' as const,
      id,
      data: {
        id,
        deck_id: deckId,
        group_id: groupIds[i] ?? null,
        note_id: noteId,
        front: card.front.trim(),
        back: card.back.trim(),
        created_at: at,
        updated_at: at,
        deleted_at: null,
        favorited_at: null,
        rating: null,
        rated_at: null,
        created_by: createdBy,
      },
    };
  });
}

export async function createDeck(
  db: Db,
  userId: string,
  input: { name: string; description?: string; cards: CardInput[]; noteId?: string },
  createdBy: string,
): Promise<{ id: string; cardIds: string[]; groupsMade: string[] }> {
  const noteId = await checkNote(db, userId, input.noteId);
  const id = randomUUID();
  const now = new Date().toISOString();
  const groups = resolveGroups(id, [], input.cards, now);
  const cards = cardRows(id, input.cards, groups.groupIds, now, createdBy, noteId);
  await save(db, userId, [
    {
      table: 'decks',
      id,
      data: {
        id,
        name: input.name.trim(),
        description: (input.description ?? '').trim(),
        created_at: now,
        updated_at: now,
        deleted_at: null,
        last_studied_at: null,
        study_seconds: 0,
        created_by: createdBy,
      },
    },
    ...groups.newRows,
    ...cards,
  ]);
  return { id, cardIds: cards.map((c) => c.id), groupsMade: groups.groupNames };
}

export async function addCards(
  db: Db,
  userId: string,
  deckId: string,
  cards: CardInput[],
  createdBy: string,
  fromNote?: string,
): Promise<{ cardIds: string[]; groupsMade: string[] }> {
  const deck = await liveRow<DeckRow>(db, userId, 'decks', deckId);
  if (!deck) throw new ToolError(`No deck with id ${deckId}. Use list_decks to see the decks.`);
  const noteId = await checkNote(db, userId, fromNote);
  const now = new Date().toISOString();
  const groups = resolveGroups(deckId, await deckGroups(db, userId, deckId), cards, now);
  const rows = cardRows(deckId, cards, groups.groupIds, now, createdBy, noteId);
  await save(db, userId, [...groups.newRows, ...rows]);
  return { cardIds: rows.map((r) => r.id), groupsMade: groups.groupNames };
}

// --- notes and tags ----------------------------------------------------------------

export type CornellRow = { cue: string; notes: string };

export type NoteInput = {
  title: string;
  /** Folder names from the top, e.g. ["Class 10", "Physics"]. Missing folders are made. */
  folderPath?: string[];
  style: 'plain' | 'cornell';
  body?: string;
  cornellRows?: CornellRow[];
  summary?: string;
  tags?: string[];
  /** The note's key points, one short line each, added to the folder's "Good to know" note. */
  goodToKnow?: string[];
};

/** The note in each folder that collects the key points of the other notes there. */
export const GOOD_TO_KNOW_TITLE = 'Good to know';

/**
 * Puts a topic's key points into the "Good to know" text as "## Topic" with bullets.
 * If the topic is already there (the AI rewrote that note), its section is replaced;
 * otherwise it is added at the end, so topics stay in the order they were written.
 */
export function withGoodToKnowSection(body: string, topic: string, points: string[]): string {
  const section = [`## ${topic.trim()}`, ...points.map((p) => `- ${p.trim().replace(/^[-•]\s*/, '')}`)].join('\n');
  const lines = body.split('\n');
  const start = lines.findIndex((line) => line.startsWith('## ') && sameName(line.slice(3), topic));
  if (start === -1) return body.trim() ? `${body.trimEnd()}\n\n${section}` : section;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith('## ')) end++;
  const before = lines.slice(0, start).join('\n').trimEnd();
  const after = lines.slice(end).join('\n').trim();
  return [before, section, after].filter(Boolean).join('\n\n');
}

/** The "Good to know" text without the topic's "## Topic" section (unchanged if it has none). */
export function withoutGoodToKnowSection(body: string, topic: string): string {
  const lines = body.split('\n');
  const wanted = topic.trim().toLowerCase();
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    // A section runs to the next heading of its size or bigger.
    if (/^#{1,2} /.test(line)) skipping = line.startsWith('## ') && line.slice(3).trim().toLowerCase() === wanted;
    if (!skipping) kept.push(line);
  }
  return kept.length === lines.length ? body : kept.join('\n').trim();
}

async function noteTagsByNote(db: Db, userId: string): Promise<Map<string, string[]>> {
  const [links, tags] = await Promise.all([
    liveRows<NoteTagRow>(db, userId, 'note_tags'),
    liveRows<TagRow>(db, userId, 'tags'),
  ]);
  const tagNames = new Map(tags.map((t) => [t.id, t.name]));
  const byNote = new Map<string, string[]>();
  for (const link of links) {
    const name = tagNames.get(link.tag_id);
    if (!name) continue;
    byNote.set(link.note_id, [...(byNote.get(link.note_id) ?? []), name]);
  }
  // Sorted by name, as the app shows them.
  for (const names of byNote.values()) names.sort(compareNames);
  return byNote;
}

export async function listNotes(db: Db, userId: string, filter: { folderPath?: string[]; tag?: string; search?: string }) {
  const [notes, folders, tagsByNote] = await Promise.all([
    liveRows<NoteRow>(db, userId, 'notes'),
    liveRows<FolderRow>(db, userId, 'folders'),
    noteTagsByNote(db, userId),
  ]);
  const paths = folderPaths(folders);
  const wantedPath = filter.folderPath?.map((n) => n.trim()).filter(Boolean).join(' / ');
  const search = filter.search?.trim().toLowerCase();
  return notes
    .map((n) => ({
      id: n.id,
      title: n.title,
      style: n.style,
      folder: n.folder_id ? (paths.get(n.folder_id) ?? '') : '',
      tags: tagsByNote.get(n.id) ?? [],
      createdBy: n.created_by,
      updatedAt: n.updated_at,
      // A handwritten note's body is a drawing, so only its title can be searched.
      text: (n.style === 'handwritten' ? n.title : `${n.title}\n${n.body}\n${n.cornell_rows}\n${n.summary}`).toLowerCase(),
    }))
    .filter((n) => {
      if (wantedPath && !(sameName(n.folder, wantedPath) || n.folder.toLowerCase().startsWith(`${wantedPath.toLowerCase()} / `)))
        return false;
      if (filter.tag && !n.tags.some((t) => sameName(t, filter.tag!))) return false;
      if (search && !n.text.includes(search)) return false;
      return true;
    })
    .sort((a, b) => compareNames(`${a.folder} / ${a.title}`, `${b.folder} / ${b.title}`))
    .map(({ text: _text, ...note }) => note);
}

function parseCornellRows(value: unknown): CornellRow[] {
  try {
    const rows = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(rows) ? rows.map((r) => ({ cue: String(r?.cue ?? ''), notes: String(r?.notes ?? '') })) : [];
  } catch {
    return [];
  }
}

export async function getNote(db: Db, userId: string, noteId: string) {
  const note = await liveRow<NoteRow>(db, userId, 'notes', noteId);
  if (!note) throw new ToolError(`No note with id ${noteId}. Use list_notes to find notes.`);
  const [folders, tagsByNote] = await Promise.all([liveRows<FolderRow>(db, userId, 'folders'), noteTagsByNote(db, userId)]);
  return {
    id: note.id,
    title: note.title,
    style: note.style,
    folder: note.folder_id ? (folderPaths(folders).get(note.folder_id) ?? '') : '',
    tags: tagsByNote.get(note.id) ?? [],
    ...(note.style === 'cornell'
      ? { cornellRows: parseCornellRows(note.cornell_rows), summary: note.summary }
      : note.style === 'handwritten'
        ? { handwritten: 'The user wrote this note by hand in the app. Its writing is a drawing, so there is no text to read or edit here.' }
        : { body: note.body }),
    createdBy: note.created_by,
    updatedAt: note.updated_at,
  };
}

/**
 * Creates a note, making any folders on its path and any tags it names that don't exist yet
 * (names are matched ignoring case, as the app does). `createdBy` is the AI app's name, which
 * the app shows as a badge on the note.
 */
export async function createNote(
  db: Db,
  userId: string,
  input: NoteInput,
  createdBy: string,
): Promise<{ id: string; folder: string; tags: string[]; goodToKnow?: 'added' | 'created' }> {
  const { rows, note } = await buildNote(db, userId, input, createdBy);
  await save(db, userId, rows);
  return note;
}

/**
 * The rows that make a new note (and its new folders, tags and Good to know update),
 * without saving them, so a caller can save them with more rows in one transaction.
 */
export async function buildNote(
  db: Db,
  userId: string,
  input: NoteInput,
  createdBy: string,
): Promise<{ rows: NewRow[]; note: { id: string; folder: string; tags: string[]; goodToKnow?: 'added' | 'created' } }> {
  const now = new Date().toISOString();
  const rows: NewRow[] = [];

  // Folders: walk the path, reusing folders that exist.
  const path = ensureFolderPath(await liveRows<FolderRow>(db, userId, 'folders'), input.folderPath ?? [], now, createdBy);
  rows.push(...path.rows);
  const parentId = path.id;
  const pathNames = path.names;

  // The note itself.
  const noteId = randomUUID();
  const cornell = input.style === 'cornell';
  rows.push({
    table: 'notes',
    id: noteId,
    data: {
      id: noteId,
      folder_id: parentId,
      title: input.title.trim(),
      style: input.style,
      body: cornell ? '' : (input.body ?? '').trim(),
      cornell_rows: JSON.stringify(
        cornell ? (input.cornellRows ?? []).map((r) => ({ cue: r.cue.trim(), notes: r.notes.trim() })) : [],
      ),
      summary: cornell ? (input.summary ?? '').trim() : '',
      created_by: createdBy,
      created_at: now,
      updated_at: now,
      deleted_at: null,
      favorited_at: null,
    },
  });

  // Good to know: add this note's key points to the folder's summary note, making it if needed.
  const goodToKnowUpdate = await goodToKnowChange(db, userId, parentId, [{ topic: input.title, points: input.goodToKnow ?? [] }], createdBy, now);
  if (goodToKnowUpdate) rows.push(goodToKnowUpdate.row);
  const goodToKnow = goodToKnowUpdate?.status;

  // Tags: reuse by name, else make them with the next colour.
  const tagged = noteTagRows(await liveRows<TagRow>(db, userId, 'tags'), [], noteId, input.tags ?? [], now);
  rows.push(...tagged.rows);
  const tagNames = tagged.names;

  return { rows, note: { id: noteId, folder: pathNames.join(' / '), tags: tagNames, goodToKnow } };
}

/**
 * The rows that make these (up to three) tags the note's tags: tags are reused by name, else made
 * with the next colour; links in `current` that aren't wanted any more are taken off.
 */
export function noteTagRows(tags: TagRow[], current: NoteTagRow[], noteId: string, wanted: string[], now: string) {
  const rows: NewRow[] = [];
  const names: string[] = [];
  const keep = new Set<string>();
  for (const raw of wanted) {
    const name = raw.trim();
    if (names.length >= MAX_TAGS_PER_NOTE) break;
    if (!name || names.some((t) => sameName(t, name))) continue;
    let tag = tags
      .filter((t) => sameName(t.name, name))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0];
    if (!tag) {
      const id = randomUUID();
      tag = { id, name, color: TAG_COLORS[tags.length % TAG_COLORS.length], created_at: now, updated_at: now, deleted_at: null };
      tags.push(tag);
      rows.push({ table: 'tags', id, data: tag });
    }
    names.push(tag.name);
    keep.add(tag.id);
    if (current.some((link) => link.tag_id === tag.id)) continue; // already on the note
    rows.push({
      table: 'note_tags',
      id: `${noteId}:${tag.id}`,
      data: { note_id: noteId, tag_id: tag.id, created_at: now, deleted_at: null },
    });
  }
  for (const link of current) {
    if (keep.has(link.tag_id)) continue;
    rows.push({ table: 'note_tags', id: `${noteId}:${link.tag_id}`, data: { ...link, deleted_at: now } });
  }
  return { rows, names };
}

// --- good to know ----------------------------------------------------------------

export type GoodToKnowTopic = { topic: string; points: string[] };

/**
 * The row that puts these topics' key points into a folder's "Good to know" note:
 * the existing note with the sections added or replaced, or a new note. Null when
 * there are no points to add.
 */
export async function goodToKnowChange(
  db: Db,
  userId: string,
  folderId: string | null,
  topics: GoodToKnowTopic[],
  createdBy: string,
  now: string,
): Promise<{ row: { table: SyncedTable; id: string; data: Record<string, unknown> }; status: 'added' | 'created' } | null> {
  const wanted = topics
    .map((t) => ({ topic: t.topic.trim(), points: t.points.map((p) => p.trim()).filter(Boolean) }))
    .filter((t) => t.topic && t.points.length > 0);
  if (wanted.length === 0) return null;
  const apply = (text: string) => wanted.reduce((acc, t) => withGoodToKnowSection(acc, t.topic, t.points), text);

  const existing = (await liveRows<NoteRow>(db, userId, 'notes'))
    .filter((n) => (n.folder_id ?? null) === folderId && sameName(n.title, GOOD_TO_KNOW_TITLE))
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0];
  if (existing) {
    // A Cornell "Good to know" (the student changed it) gets the points in its summary instead.
    if (existing.style === 'handwritten')
      throw new ToolError(`This folder's "${GOOD_TO_KNOW_TITLE}" note is handwritten, so key points can't be added to it. Leave out good_to_know.`);
    const field = existing.style === 'cornell' ? 'summary' : 'body';
    return {
      row: { table: 'notes', id: existing.id, data: { ...existing, [field]: apply(existing[field]), updated_at: now } },
      status: 'added',
    };
  }
  const id = randomUUID();
  return {
    row: {
      table: 'notes',
      id,
      data: {
        id,
        folder_id: folderId,
        title: GOOD_TO_KNOW_TITLE,
        style: 'plain',
        body: apply(''),
        cornell_rows: '[]',
        summary: '',
        created_by: createdBy,
        created_at: now,
        updated_at: now,
        deleted_at: null,
        favorited_at: null,
      },
    },
    status: 'created',
  };
}

/**
 * Adds key points for notes that already exist (e.g. written before "Good to know"
 * was there) to a folder's "Good to know" note. The folder must exist.
 */
export async function addGoodToKnow(
  db: Db,
  userId: string,
  folderPath: string[],
  topics: GoodToKnowTopic[],
  createdBy: string,
): Promise<{ folder: string; status: 'added' | 'created'; topics: number }> {
  const { id: folderId, names } = findFolder(await liveRows<FolderRow>(db, userId, 'folders'), folderPath);
  const change = await goodToKnowChange(db, userId, folderId, topics, createdBy, new Date().toISOString());
  if (!change) throw new ToolError('Pass at least one topic with key points.');
  await save(db, userId, [change.row]);
  return { folder: names.join(' / ') || '(top level)', status: change.status, topics: topics.length };
}

import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import { mendLatex } from '@/lib/math-text';
import { MAX_TABS_PER_NOTE, type NoteTab, type TabKind } from '@/lib/note-tabs';
import { formatTabQuiz, parseTabQuiz } from '@/lib/tab-quiz';
import { isLocked } from '@/services/feature-locks';

// A note's extra tabs (see lib/note-tabs.ts). Deleting a note deletes its tabs (db.ts, v19), and
// restoring it brings them back (data/trash.ts).
// On a plan without Memories (services/feature-locks.ts) a new quiz is saved out of Memories, and
// one that is out can't be put in; one already in stays in. Every way the app saves tabs comes here.

/** A quiz tab's text kept out of Memories. */
const outOfMemories = (body: string) => formatTabQuiz({ ...parseTabQuiz(body), inMemories: false });

type TabRow = {
  id: string;
  note_id: string;
  kind: string;
  title: string;
  body: string;
  position: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

const KINDS: TabKind[] = ['key_points', 'qa', 'quiz', 'custom'];

function toTab(row: TabRow): NoteTab {
  return {
    id: row.id,
    noteId: row.note_id,
    kind: KINDS.includes(row.kind as TabKind) ? (row.kind as TabKind) : 'custom',
    title: row.title,
    body: mendLatex(row.body),
    position: row.position,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The note's tabs, in their order. */
export async function listNoteTabs(db: SQLiteDatabase, noteId: string): Promise<NoteTab[]> {
  const rows = await db.getAllAsync<TabRow>(
    'SELECT * FROM note_tabs WHERE note_id = ? AND deleted_at IS NULL ORDER BY position, created_at',
    noteId,
  );
  return rows.map(toTab);
}

/** Adds a tab at the end. Null when the note already has the most tabs it can. */
export async function createNoteTab(
  db: SQLiteDatabase,
  noteId: string,
  input: { kind: TabKind; title: string; body: string; createdBy?: string | null },
): Promise<string | null> {
  const existing = await listNoteTabs(db, noteId);
  if (existing.length >= MAX_TABS_PER_NOTE) return null;
  const id = randomUUID();
  const now = new Date().toISOString();
  const body = input.kind === 'quiz' && isLocked('memories') ? outOfMemories(input.body) : input.body;
  await db.runAsync(
    `INSERT INTO note_tabs (id, note_id, kind, title, body, position, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    noteId,
    input.kind,
    input.title.trim(),
    body,
    existing.reduce((max, t) => Math.max(max, t.position), -1) + 1,
    input.createdBy?.trim() || null,
    now,
    now,
  );
  return id;
}

export async function updateNoteTab(db: SQLiteDatabase, id: string, change: { title?: string; body?: string }): Promise<void> {
  const now = new Date().toISOString();
  if (change.title !== undefined && change.title.trim()) {
    await db.runAsync('UPDATE note_tabs SET title = ?, updated_at = ? WHERE id = ?', change.title.trim(), now, id);
  }
  if (change.body !== undefined) {
    let body = change.body;
    if (isLocked('memories')) {
      const before = await getNoteTab(db, id);
      if (before?.kind === 'quiz' && !parseTabQuiz(before.body).inMemories && parseTabQuiz(body).inMemories) body = outOfMemories(body);
    }
    await db.runAsync('UPDATE note_tabs SET body = ?, updated_at = ? WHERE id = ?', body, now, id);
  }
}

/** One tab, if it is still there. */
export async function getNoteTab(db: SQLiteDatabase, id: string): Promise<NoteTab | null> {
  const row = await db.getFirstAsync<TabRow>('SELECT * FROM note_tabs WHERE id = ? AND deleted_at IS NULL', id);
  return row ? toTab(row) : null;
}

/** Moves a tab to the recycle bin (data/trash.ts). Its note stays. */
export async function deleteNoteTab(db: SQLiteDatabase, id: string): Promise<void> {
  const now = new Date().toISOString();
  await db.runAsync('UPDATE note_tabs SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, id);
}

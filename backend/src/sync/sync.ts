import { sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from '../db/client.ts';

/** The app tables that are kept in step between devices and the server. */
export const SYNCED_TABLES = [
  'decks',
  'card_groups',
  'cards',
  'folders',
  'notes',
  'tags',
  'note_tags',
  'attachments',
  'note_attachments',
  // Handwriting pages for a note's headings and questions (drawn in the app; AI apps don't use them).
  'note_pages',
  // A note's extra tabs: "Key points", "Questions & answers" or any title (AI apps add them too).
  'note_tabs',
  // Cards and time studied per day on each device, for the streak (AI apps don't use them).
  'study_days',
  // Reviews, study sessions and goals, for the statistics (get_study_stats reads them).
  'study_events',
  // Conversations with the in-app study assistant (AI apps don't use them).
  'ai_chats',
  // Quizzes and the student's attempts at them (AI apps don't use them).
  'quizzes',
  'quiz_attempts',
  // Learning paths: the path, its roadmap, study calendar, exercises, attempts and the student's
  // answers to recommendations (AI apps don't use them yet).
  'learning_paths',
  'path_nodes',
  'path_sessions',
  'path_exercises',
  'exercise_attempts',
  'path_decisions',
  // The Calendar's reminders and exams, with the revision days planned for an exam (AI apps list,
  // add, change and delete them: src/mcp/reminders.ts).
  'reminders',
] as const;
export type SyncedTable = (typeof SYNCED_TABLES)[number];

/** Most rows sent or returned in one request; the app keeps asking while `more` is true. */
export const MAX_ROWS = 1000;

const change = z.object({
  table: z.enum(SYNCED_TABLES),
  id: z.string().min(1).max(200),
  data: z.record(z.string(), z.unknown()),
  modifiedAt: z.iso.datetime({ offset: true }),
});
export type Change = z.infer<typeof change>;

export const syncRequest = z.object({
  cursor: z.number().int().min(0),
  changes: z.array(change).max(MAX_ROWS),
});
export type SyncRequest = z.infer<typeof syncRequest>;

export type SyncResponse = { cursor: number; changes: Change[]; more: boolean };

type Row = { table_name: SyncedTable; row_id: string; data: Record<string, unknown>; modified_at: string | Date; rev: string | number };

function toChange(row: Row): Change {
  const modifiedAt = row.modified_at instanceof Date ? row.modified_at.toISOString() : new Date(row.modified_at).toISOString();
  return { table: row.table_name, id: row.row_id, data: row.data, modifiedAt };
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const ROWS_PER_WRITE = 500;

/**
 * Saves changes to a user's rows, each only if it is at least as new as the stored copy.
 * Call inside a transaction that holds the user's lock (see `lockUser`).
 * Returns the changes that lost to a newer stored copy.
 */
export async function writeChanges(tx: Tx, userId: string, changes: Change[]): Promise<{ table: string; id: string }[]> {
  // One statement can't write a row twice, so when a row is listed twice keep the change
  // that would have won: the newest, or the later one of two equally new.
  const latest = new Map<string, Change>();
  for (const c of changes) {
    const key = JSON.stringify([c.table, c.id]);
    const earlier = latest.get(key);
    if (earlier && Date.parse(earlier.modifiedAt) > Date.parse(c.modifiedAt)) continue;
    latest.delete(key); // so it takes its place in the order again
    latest.set(key, c);
  }

  // Many rows per statement: a trip to the database for each one makes big syncs slow.
  // Revisions are handed out in the order listed.
  const rows = [...latest.values()];
  const rejected: { table: string; id: string }[] = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_WRITE) {
    const batch = rows.slice(i, i + ROWS_PER_WRITE);
    const values = batch.map(
      (c) => sql`(${userId}, ${c.table}, ${c.id}, ${JSON.stringify(c.data)}::jsonb, ${c.modifiedAt}, nextval('sync_rev'))`,
    );
    const result = await tx.execute(sql`
      INSERT INTO synced_rows (user_id, table_name, row_id, data, modified_at, rev)
      VALUES ${sql.join(values, sql`, `)}
      ON CONFLICT (user_id, table_name, row_id) DO UPDATE
        SET data = excluded.data, modified_at = excluded.modified_at, rev = excluded.rev
        WHERE synced_rows.modified_at <= excluded.modified_at
      RETURNING table_name, row_id`);
    const saved = new Set(
      (result.rows as { table_name: string; row_id: string }[]).map((r) => JSON.stringify([r.table_name, r.row_id])),
    );
    for (const c of batch) {
      if (!saved.has(JSON.stringify([c.table, c.id]))) rejected.push({ table: c.table, id: c.id });
    }
  }
  return rejected;
}

/**
 * One writer per user at a time, so revision numbers become visible in order
 * and a device never skips past a row that another request is still writing.
 */
export async function lockUser(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${userId}))`);
}

/**
 * Takes a user's changes and returns everything that changed since their cursor.
 * For each row the newest `modifiedAt` wins; a change that loses comes back with the
 * server's copy so the device can catch up.
 */
export async function sync(db: Db, userId: string, request: SyncRequest): Promise<SyncResponse> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);

    const rejected = await writeChanges(tx, userId, request.changes);

    const result = await tx.execute(sql`
      SELECT table_name, row_id, data, modified_at, rev FROM synced_rows
       WHERE user_id = ${userId} AND rev > ${request.cursor}
       ORDER BY rev ASC
       LIMIT ${MAX_ROWS + 1}`);
    const rows = result.rows as Row[];
    const more = rows.length > MAX_ROWS;
    const page = rows.slice(0, MAX_ROWS);
    const cursor = page.length > 0 ? Number(page[page.length - 1].rev) : request.cursor;

    const changes = page.map(toChange);
    const returned = new Set(changes.map((c) => `${c.table}/${c.id}`));
    for (const r of rejected) {
      if (returned.has(`${r.table}/${r.id}`)) continue;
      const current = await tx.execute(sql`
        SELECT table_name, row_id, data, modified_at, rev FROM synced_rows
         WHERE user_id = ${userId} AND table_name = ${r.table} AND row_id = ${r.id}`);
      changes.push(...(current.rows as Row[]).map(toChange));
    }
    return { cursor, changes, more };
  });
}

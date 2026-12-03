import { sql } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { ToolError } from '../mcp/store.ts';
import { lockUser, writeChanges, type SyncedTable } from '../sync/sync.ts';
import { toAttempt, toExercise, toNode, toPath, toSession, type LearningPath, type PathExercise, type PathNode, type PathSession, type ExerciseAttempt } from './model.ts';
import type { RowData } from './rows.ts';

// Reading and writing a user's learning paths in synced_rows. Every read is for one user (the one
// the access token belongs to), so another user's path is simply "not found". Writes go through
// `inTransaction`: the user's sync lock is held, the rows are read again under it, and everything
// is saved together or not at all.

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Conn = Db | Tx;

export { ToolError };

export async function liveData(conn: Conn, userId: string, table: SyncedTable, where?: { column: string; value: string }): Promise<RowData[]> {
  const filter = where ? sql` AND (data->>${where.column}) = ${where.value}` : sql``;
  const result = await (conn as Db).execute(sql`
    SELECT data FROM synced_rows
     WHERE user_id = ${userId} AND table_name = ${table} AND (data->>'deleted_at') IS NULL${filter}`);
  return (result.rows as { data: RowData }[]).map((r) => r.data);
}

export async function liveDataById(conn: Conn, userId: string, table: SyncedTable, id: string): Promise<RowData | null> {
  const result = await (conn as Db).execute(sql`
    SELECT data FROM synced_rows
     WHERE user_id = ${userId} AND table_name = ${table} AND row_id = ${id} AND (data->>'deleted_at') IS NULL`);
  return (result.rows as { data: RowData }[])[0]?.data ?? null;
}

export type PathState = {
  row: RowData;
  path: LearningPath;
  nodeRows: RowData[];
  nodes: PathNode[];
  sessionRows: RowData[];
  sessions: PathSession[];
};

export const notFound = (pathId: string) =>
  new ToolError(`No learning path with id ${pathId}. Use get_user_learning_preferences to see the student's learning paths.`);

/** One of the user's paths with its roadmap and calendar; throws a ToolError if it isn't theirs. */
export async function loadPath(conn: Conn, userId: string, pathId: string): Promise<PathState> {
  const row = await liveDataById(conn, userId, 'learning_paths', pathId);
  if (!row) throw notFound(pathId);
  const [nodeRows, sessionRows] = await Promise.all([
    liveData(conn, userId, 'path_nodes', { column: 'path_id', value: pathId }),
    liveData(conn, userId, 'path_sessions', { column: 'path_id', value: pathId }),
  ]);
  return { row, path: toPath(row), nodeRows, nodes: nodeRows.map(toNode), sessionRows, sessions: sessionRows.map(toSession) };
}

export async function listPaths(conn: Conn, userId: string): Promise<LearningPath[]> {
  return (await liveData(conn, userId, 'learning_paths')).map(toPath).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Sessions of the user's other active paths, which a new calendar must keep clear of. */
export async function otherActiveSessions(conn: Conn, userId: string, pathId: string): Promise<PathSession[]> {
  const active = new Set((await listPaths(conn, userId)).filter((p) => p.status === 'active' && p.id !== pathId).map((p) => p.id));
  if (active.size === 0) return [];
  return (await liveData(conn, userId, 'path_sessions')).map(toSession).filter((s) => active.has(s.pathId));
}

export async function loadExercises(conn: Conn, userId: string, pathId: string): Promise<{ rows: RowData[]; exercises: PathExercise[] }> {
  const rows = await liveData(conn, userId, 'path_exercises', { column: 'path_id', value: pathId });
  return { rows, exercises: rows.map(toExercise) };
}

export async function loadAttempts(conn: Conn, userId: string, pathId: string): Promise<ExerciseAttempt[]> {
  return (await liveData(conn, userId, 'exercise_attempts', { column: 'path_id', value: pathId })).map(toAttempt);
}

export type Write = { table: SyncedTable; row: RowData };

/** Saves rows (new ones, or changed copies of stored ones) as one change. */
export async function writeRows(tx: Tx, userId: string, writes: Write[], at: string): Promise<void> {
  if (writes.length === 0) return;
  await writeChanges(
    tx,
    userId,
    writes.map((w) => ({ table: w.table, id: w.row.id, data: w.row, modifiedAt: at })),
  );
}

/** Runs `work` in a transaction holding the user's sync lock (see sync.ts lockUser). */
export async function inTransaction<T>(db: Db, userId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    return work(tx);
  });
}

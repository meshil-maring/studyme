import type { SQLiteDatabase } from 'expo-sqlite';

import { creditPathSession } from '@/services/study-clock';

import { recordStudyTime } from './activity';
import { addActivityTime, addReadingTime, addSessionTime, type StudyData } from './events';

// Study time, from wherever it happens (a note, flashcards, a quiz, an exercise, a path topic),
// recorded once and counted everywhere: the day's total (Home, streak, goals), the statistics (by
// deck, note and time of day), and the learning path it belongs to. Time on a path while one of
// its sessions runs goes into that session too (services/study-clock.ts).

/** What the time was spent on. */
export type StudyAbout = { kind: string; deckId?: string | null; noteId?: string | null; pathId?: string | null; nodeId?: string | null };
/** The learning path (and topic) it belongs to, if any. */
export type StudyTags = { pathId: string | null; nodeId: string | null };

/**
 * Works out the path and topic: given, or a lesson note's topic, or the path whose deck it is.
 */
export async function studyTags(db: SQLiteDatabase, about: StudyAbout): Promise<StudyTags> {
  if (about.pathId) return { pathId: about.pathId, nodeId: about.nodeId ?? null };
  if (about.noteId) {
    const node = await db.getFirstAsync<{ id: string; path_id: string }>(
      `SELECT n.id, n.path_id FROM path_nodes n JOIN learning_paths p ON p.id = n.path_id
        WHERE n.note_id = ? AND n.deleted_at IS NULL AND p.deleted_at IS NULL ORDER BY n.created_at LIMIT 1`,
      about.noteId,
    );
    if (node) return { pathId: node.path_id, nodeId: node.id };
  }
  if (about.deckId) {
    const path = await db.getFirstAsync<{ id: string }>('SELECT id FROM learning_paths WHERE deck_id = ? AND deleted_at IS NULL LIMIT 1', about.deckId);
    if (path) return { pathId: path.id, nodeId: null };
  }
  return { pathId: null, nodeId: null };
}

/**
 * Records `seconds` of study. `visitId` groups one visit's time (rows add up under it).
 * Returns the path session the time went into, if any.
 */
export async function recordTime(
  db: SQLiteDatabase,
  visitId: string,
  about: StudyAbout,
  tags: StudyTags,
  seconds: number,
  when: Date = new Date(),
): Promise<string | null> {
  const secs = Math.round(seconds);
  if (secs <= 0) return null;
  const sessionId = tags.pathId ? creditPathSession(tags.pathId, secs) : null;
  const data: StudyData | undefined = tags.pathId
    ? { pathId: tags.pathId, nodeId: tags.nodeId, kind: about.kind, ...(sessionId ? { sessionId } : {}) }
    : undefined;
  // Time in a session is kept apart from the same visit's time outside it.
  const visit = sessionId ? `${visitId}~${sessionId.slice(0, 8)}` : visitId;

  await recordStudyTime(db, secs, when);
  if (about.deckId) await addSessionTime(db, visit, about.deckId, secs, when, data);
  else if (about.noteId) await addReadingTime(db, visit, about.noteId, secs, when, data);
  else await addActivityTime(db, visit, secs, when, data);
  return sessionId;
}

/** Time spent on a path outside its sessions: by day and topic (null = the path as a whole). */
export async function pathTimeOutsideSessions(db: SQLiteDatabase, pathId: string): Promise<{ day: string; nodeId: string | null; seconds: number }[]> {
  const rows = await db.getAllAsync<{ day: string; seconds: number; data: string }>(
    `SELECT day, seconds, data FROM study_events
      WHERE type IN ('session', 'reading') AND data IS NOT NULL AND instr(data, ?) > 0`,
    `"pathId":${JSON.stringify(pathId)}`,
  );
  const out: { day: string; nodeId: string | null; seconds: number }[] = [];
  for (const row of rows) {
    try {
      const data = JSON.parse(row.data) as StudyData;
      if (data.pathId === pathId && !data.sessionId) out.push({ day: row.day, nodeId: data.nodeId ?? null, seconds: row.seconds });
    } catch {
      // Not ours.
    }
  }
  return out;
}

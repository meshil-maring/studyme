import type { SQLiteDatabase } from 'expo-sqlite';

import { MAX_VISIT_SECONDS, useStudyTime } from './use-study-time';

/** A visit shorter than this is a glance, not study: it isn't recorded. */
export const MIN_READING_SECONDS = 30;
/** The most one visit can count, so a note left open isn't hours of study. */
export const MAX_READING_SECONDS = MAX_VISIT_SECONDS;

/**
 * Records the time a note is on screen with the app open: in the day's total, the note's reading
 * time, and its learning path when it is a path lesson (see data/study-time.ts).
 */
export function useReadingTime(db: SQLiteDatabase, noteId: string | null) {
  useStudyTime(db, noteId ? { kind: 'reading', noteId } : null, { minSeconds: MIN_READING_SECONDS });
}

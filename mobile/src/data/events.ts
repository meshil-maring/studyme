// The study history behind the statistics: one row in study_events for each review, study
// session, stretch of note reading and goal change. Rows sync to the account like everything
// else. Daily totals (data/activity.ts) stay the source for streaks and time per day, so
// history from before events were kept still counts.
import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import type { Rating } from '@/data/types';
import { dayKey } from '@/lib/dates';

export const newEventId = (): string => randomUUID();

/** One card rated. Saving the same id again (rated again in the same round) replaces the rating. */
export async function saveReview(
  db: SQLiteDatabase,
  review: { id: string; cardId: string; deckId: string; rating: Rating },
  when: Date = new Date(),
): Promise<void> {
  await db.runAsync(
    `INSERT INTO study_events (id, type, day, hour, occurred_at, deck_id, card_id, rating)
     VALUES (?, 'review', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET rating = excluded.rating`,
    review.id,
    dayKey(when),
    when.getHours(),
    when.toISOString(),
    review.deckId,
    review.cardId,
    review.rating,
  );
}

/**
 * Adds time to a study session's row for this deck and day, making it the first time. A session
 * that is cut off (the app is closed) keeps the time saved so far, and one that runs past
 * midnight is split between the two days.
 */
export async function addSessionTime(
  db: SQLiteDatabase,
  sessionId: string,
  deckId: string,
  seconds: number,
  when: Date = new Date(),
): Promise<void> {
  await addTime(db, `${sessionId}:${deckId}:${dayKey(when)}`, 'session', { deckId }, seconds, when);
}

/** Adds time to one visit's reading of a note. */
export async function addReadingTime(
  db: SQLiteDatabase,
  visitId: string,
  noteId: string,
  seconds: number,
  when: Date = new Date(),
): Promise<void> {
  await addTime(db, `${visitId}:${noteId}:${dayKey(when)}`, 'reading', { noteId }, seconds, when);
}

async function addTime(
  db: SQLiteDatabase,
  id: string,
  type: 'session' | 'reading',
  about: { deckId?: string; noteId?: string },
  seconds: number,
  when: Date,
): Promise<void> {
  const secs = Math.round(seconds);
  if (secs <= 0) return;
  // The row keeps the time it started (midnight, if that was the day before).
  const started = new Date(when.getTime() - secs * 1000);
  await db.runAsync(
    `INSERT INTO study_events (id, type, day, hour, occurred_at, deck_id, note_id, seconds)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET seconds = seconds + excluded.seconds`,
    id,
    type,
    dayKey(when),
    dayKey(started) === dayKey(when) ? started.getHours() : 0,
    started.toISOString(),
    about.deckId ?? null,
    about.noteId ?? null,
    secs,
  );
}

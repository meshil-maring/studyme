import type { SQLiteDatabase } from 'expo-sqlite';

import { dayKey } from '@/lib/dates';

/** One day of study: cards reviewed and seconds spent studying. */
export type DayActivity = { day: string; cards: number; seconds: number };

/** Adds to this device's total for a day. The device's id is made the first time it's needed. */
async function addToDay(db: SQLiteDatabase, day: string, cards: number, seconds: number): Promise<void> {
  await db.runAsync("INSERT OR IGNORE INTO sync_state (key, value) VALUES ('device_id', lower(hex(randomblob(8))))");
  await db.runAsync(
    `INSERT INTO study_days (id, day, cards, seconds)
     SELECT ? || ':' || value, ?, ?, ? FROM sync_state WHERE key = 'device_id'
     ON CONFLICT(id) DO UPDATE SET cards = cards + excluded.cards, seconds = seconds + excluded.seconds`,
    day,
    day,
    cards,
    seconds,
  );
}

/** Counts one reviewed card for today (local day). */
export async function recordReview(db: SQLiteDatabase, when: Date = new Date()): Promise<void> {
  await addToDay(db, dayKey(when), 1, 0);
}

/** Adds study time to today's total (local day). */
export async function recordStudyTime(db: SQLiteDatabase, seconds: number, when: Date = new Date()): Promise<void> {
  const secs = Math.round(seconds);
  if (secs <= 0) return;
  await addToDay(db, dayKey(when), 0, secs);
}

/** Every day that has study on any of the user's devices, oldest first. */
export async function listActivity(db: SQLiteDatabase): Promise<DayActivity[]> {
  return db.getAllAsync<DayActivity>(
    `SELECT day, SUM(cards) AS cards, SUM(seconds) AS seconds FROM study_days
     GROUP BY day HAVING SUM(cards) > 0 OR SUM(seconds) > 0 ORDER BY day ASC`,
  );
}

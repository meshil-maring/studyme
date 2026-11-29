// Study goals. Each change is an event that applies from its day on, so earlier days keep
// being judged by the goal that was set then.
import type { SQLiteDatabase } from 'expo-sqlite';

import { dayKey } from '@/lib/dates';
import { cleanGoals, type GoalChange, type Goals } from '@/lib/goals';

/** Sets the goals from today on (changing them again today replaces today's change). */
export async function saveGoals(db: SQLiteDatabase, goals: Goals, when: Date = new Date()): Promise<void> {
  const day = dayKey(when);
  await db.runAsync(
    `INSERT INTO study_events (id, type, day, hour, occurred_at, data) VALUES (?, 'goal', ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET data = excluded.data, occurred_at = excluded.occurred_at`,
    `goal:${day}`,
    day,
    when.getHours(),
    when.toISOString(),
    JSON.stringify(cleanGoals(goals)),
  );
}

/** Every goal change, oldest first. */
export async function listGoals(db: SQLiteDatabase): Promise<GoalChange[]> {
  const rows = await db.getAllAsync<{ day: string; data: string | null }>(
    "SELECT day, data FROM study_events WHERE type = 'goal' ORDER BY day ASC",
  );
  return rows.flatMap((row) => {
    try {
      return [{ day: row.day, goals: cleanGoals(JSON.parse(row.data ?? '')) }];
    } catch {
      return [];
    }
  });
}

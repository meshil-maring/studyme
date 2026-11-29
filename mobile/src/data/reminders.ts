// The study reminder chosen on this device. It isn't synced: each device has its own.
import type { SQLiteDatabase } from 'expo-sqlite';

import { getSetting, setSetting, SETTINGS } from '@/data/settings';

export type Reminder = {
  enabled: boolean;
  hour: number;
  minute: number;
  /** Days to be reminded on, 0 = Sunday. */
  days: number[];
};

export const DEFAULT_REMINDER: Reminder = { enabled: false, hour: 18, minute: 0, days: [0, 1, 2, 3, 4, 5, 6] };

const within = (value: unknown, max: number, fallback: number) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max ? (value as number) : fallback;

export async function getReminder(db: SQLiteDatabase): Promise<Reminder> {
  const saved = await getSetting(db, SETTINGS.studyReminder);
  if (!saved) return DEFAULT_REMINDER;
  try {
    const value = JSON.parse(saved) as Partial<Reminder>;
    return {
      enabled: value.enabled === true,
      hour: within(value.hour, 23, DEFAULT_REMINDER.hour),
      minute: within(value.minute, 59, DEFAULT_REMINDER.minute),
      days: Array.isArray(value.days) ? [0, 1, 2, 3, 4, 5, 6].filter((d) => value.days!.includes(d)) : DEFAULT_REMINDER.days,
    };
  } catch {
    return DEFAULT_REMINDER;
  }
}

export async function setReminder(db: SQLiteDatabase, reminder: Reminder): Promise<void> {
  await setSetting(db, SETTINGS.studyReminder, JSON.stringify(reminder));
}

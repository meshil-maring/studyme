import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import {
  LINK_KINDS,
  REMINDER_KINDS,
  REPEATS,
  isDayKey,
  revisionTitle,
  tidyDays,
  tidySnooze,
  tidyWeekdays,
  withDoneDay,
  type CalendarReminder,
  type ReminderDraft,
  type ReminderLink,
} from '@/lib/calendar-reminders';
import type { ReminderTarget } from '@/lib/calendar-plan';
import { dayKey } from '@/lib/dates';
import { remindersChanged } from '@/lib/reminder-events';

// The Calendar's reminders, exams and study sessions (table reminders, db.ts v27 and v28), on the
// device and synced. The rules (repeats, when they remind, revision days) are in lib/calendar-reminders.ts. Each change
// tells the in-app reminder to look again (lib/reminder-events.ts); planning the phone's
// notifications is the caller's (services/notifications.ts refreshReminderAlerts).

type ReminderRow = {
  id: string;
  kind: string;
  title: string;
  details: string;
  day: string;
  minute: number | null;
  /** v28; missing on a row synced from an app before study sessions. */
  end_minute?: number | null;
  repeat: string;
  repeat_days: string;
  until_day: string | null;
  alert_minutes: number | null;
  link_kind: string | null;
  link_id: string | null;
  link_title: string;
  parent_id: string | null;
  done_days: string;
  snooze: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

function parse(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

const wholeMinute = (value: unknown, max: number): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : null;

/** A row made safe: one written by an older or newer app, or by an AI app, still reads. */
function toReminder(row: ReminderRow): CalendarReminder {
  const linkKind = LINK_KINDS.includes(row.link_kind as never) ? (row.link_kind as ReminderLink['kind']) : null;
  const minute = wholeMinute(row.minute, 24 * 60 - 1);
  const endMinute = wholeMinute(row.end_minute, 24 * 60);
  // A study session needs a start and an end after it; without them it reads as a reminder.
  const kind = oneOf(row.kind, REMINDER_KINDS, 'reminder');
  const session = kind === 'study' && minute !== null && endMinute !== null && endMinute > minute;
  return {
    id: row.id,
    kind: kind === 'study' && !session ? 'reminder' : kind,
    title: row.title ?? '',
    details: row.details ?? '',
    day: isDayKey(row.day) ? row.day : dayKey(new Date(row.created_at)),
    minute,
    endMinute: session ? endMinute : null,
    repeat: oneOf(row.repeat, REPEATS, 'none'),
    repeatDays: tidyWeekdays(parse(row.repeat_days)),
    untilDay: isDayKey(row.until_day) ? row.until_day : null,
    alertMinutes: wholeMinute(row.alert_minutes, 60 * 24 * 60),
    link: linkKind ? { kind: linkKind, id: row.link_id ?? null, title: row.link_title ?? '' } : null,
    parentId: row.parent_id ?? null,
    doneDays: tidyDays(parse(row.done_days)),
    snooze: tidySnooze(parse(row.snooze)),
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Every reminder, exam and study session, in day and time order (all-day ones first on their day). */
export async function listCalendarReminders(db: SQLiteDatabase): Promise<CalendarReminder[]> {
  const rows = await db.getAllAsync<ReminderRow>(
    'SELECT * FROM reminders WHERE deleted_at IS NULL ORDER BY day, minute IS NOT NULL, minute, created_at',
  );
  return rows.map(toReminder);
}

export async function getCalendarReminder(db: SQLiteDatabase, id: string): Promise<CalendarReminder | null> {
  const row = await db.getFirstAsync<ReminderRow>('SELECT * FROM reminders WHERE id = ? AND deleted_at IS NULL', id);
  return row ? toReminder(row) : null;
}

/** The revision days planned for an exam, in order. */
export async function listRevisionDays(db: SQLiteDatabase, examId: string): Promise<CalendarReminder[]> {
  const rows = await db.getAllAsync<ReminderRow>(
    'SELECT * FROM reminders WHERE parent_id = ? AND deleted_at IS NULL ORDER BY day, minute',
    examId,
  );
  return rows.map(toReminder);
}

/** The columns a draft sets. A one-off doesn't keep weekdays or an end; only a study session keeps an end time. */
function draftColumns(d: ReminderDraft) {
  const once = d.repeat === 'none';
  return {
    kind: d.kind,
    title: d.title.trim().slice(0, 200),
    details: d.details.trim().slice(0, 2000),
    day: d.day,
    minute: d.minute,
    end_minute: d.kind === 'study' ? d.endMinute : null,
    repeat: d.repeat,
    repeat_days: JSON.stringify(once || d.repeat !== 'weekly' ? [] : tidyWeekdays(d.repeatDays)),
    until_day: once ? null : d.untilDay,
    alert_minutes: d.alertMinutes,
    link_kind: d.link?.kind ?? null,
    link_id: d.link?.id ?? null,
    link_title: d.link?.title.slice(0, 200) ?? '',
  };
}

/** Saves a new reminder, exam or study session and returns it. */
export async function addCalendarReminder(
  db: SQLiteDatabase,
  draft: ReminderDraft,
  { parentId = null, createdBy = null }: { parentId?: string | null; createdBy?: string | null } = {},
): Promise<CalendarReminder> {
  const id = randomUUID();
  const now = new Date().toISOString();
  const c = draftColumns(draft);
  await db.runAsync(
    `INSERT INTO reminders (id, kind, title, details, day, minute, end_minute, repeat, repeat_days, until_day, alert_minutes,
       link_kind, link_id, link_title, parent_id, done_days, snooze, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, ?, ?, ?)`,
    id,
    c.kind,
    c.title,
    c.details,
    c.day,
    c.minute,
    c.end_minute,
    c.repeat,
    c.repeat_days,
    c.until_day,
    c.alert_minutes,
    c.link_kind,
    c.link_id,
    c.link_title,
    parentId,
    createdBy,
    now,
    now,
  );
  remindersChanged();
  return (await getCalendarReminder(db, id))!;
}

/** Changes a reminder. Ticked-off days stay; a snooze is dropped, as its time may no longer fit. */
export async function updateCalendarReminder(db: SQLiteDatabase, id: string, draft: ReminderDraft): Promise<void> {
  const c = draftColumns(draft);
  await db.runAsync(
    `UPDATE reminders SET kind = ?, title = ?, details = ?, day = ?, minute = ?, end_minute = ?, repeat = ?, repeat_days = ?,
       until_day = ?, alert_minutes = ?, link_kind = ?, link_id = ?, link_title = ?, snooze = NULL, updated_at = ?
     WHERE id = ? AND deleted_at IS NULL`,
    c.kind,
    c.title,
    c.details,
    c.day,
    c.minute,
    c.end_minute,
    c.repeat,
    c.repeat_days,
    c.until_day,
    c.alert_minutes,
    c.link_kind,
    c.link_id,
    c.link_title,
    new Date().toISOString(),
    id,
  );
  remindersChanged();
}

/** Deletes a reminder, and with `revision` an exam's revision days too (they stay otherwise). */
export async function deleteCalendarReminder(db: SQLiteDatabase, id: string, { revision = false } = {}): Promise<void> {
  const now = new Date().toISOString();
  await db.runAsync('UPDATE reminders SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', now, now, id);
  if (revision) {
    await db.runAsync('UPDATE reminders SET deleted_at = ?, updated_at = ? WHERE parent_id = ? AND deleted_at IS NULL', now, now, id);
  }
  remindersChanged();
}

/** Ticks a day's reminder off (or back on). Ticking it off also ends a snooze of that day. */
export async function setReminderDone(db: SQLiteDatabase, id: string, day: string, done: boolean, now = new Date()): Promise<void> {
  const reminder = await getCalendarReminder(db, id);
  if (!reminder) return;
  const doneDays = withDoneDay(reminder.doneDays, day, done, dayKey(now));
  const snooze = done && reminder.snooze?.day === day ? null : reminder.snooze;
  await db.runAsync(
    'UPDATE reminders SET done_days = ?, snooze = ?, updated_at = ? WHERE id = ?',
    JSON.stringify(doneDays),
    snooze ? JSON.stringify(snooze) : null,
    now.toISOString(),
    id,
  );
  remindersChanged();
}

/** Puts a day's reminder off until `at`; null forgets the snooze. */
export async function snoozeReminder(db: SQLiteDatabase, id: string, day: string, at: Date | null): Promise<void> {
  await db.runAsync(
    'UPDATE reminders SET snooze = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    at ? JSON.stringify({ day, at: at.toISOString() }) : null,
    new Date().toISOString(),
    id,
  );
  remindersChanged();
}

/**
 * Plans revision days before an exam: a reminder on each of `days`, at `minute` (or all day),
 * opening what the exam is about. Days that already have one of its revision reminders are left
 * as they are. Returns how many were added.
 */
export async function planRevisionDays(
  db: SQLiteDatabase,
  exam: CalendarReminder,
  days: string[],
  { minute, alertMinutes }: { minute: number | null; alertMinutes: number | null },
): Promise<number> {
  const planned = new Set((await listRevisionDays(db, exam.id)).map((r) => r.day));
  let added = 0;
  for (const day of days) {
    if (planned.has(day) || day >= exam.day) continue;
    await addCalendarReminder(
      db,
      {
        kind: 'reminder',
        title: revisionTitle(exam.title),
        details: '',
        day,
        minute,
        endMinute: null,
        repeat: 'none',
        repeatDays: [],
        untilDay: null,
        alertMinutes,
        link: exam.link,
      },
      { parentId: exam.id },
    );
    added += 1;
  }
  return added;
}

/** The most of each kind of thing the AI planner is told about, recently changed first (400 in all, the server's limit). */
const TARGET_QUERIES: { kind: ReminderTarget['kind']; sql: string }[] = [
  { kind: 'deck', sql: 'SELECT id, name AS title FROM decks WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 120' },
  { kind: 'path', sql: "SELECT id, title FROM learning_paths WHERE deleted_at IS NULL AND status != 'archived' ORDER BY updated_at DESC LIMIT 20" },
  { kind: 'quiz', sql: 'SELECT id, title FROM quizzes WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 40' },
  { kind: 'folder', sql: 'SELECT id, name AS title FROM folders WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 80' },
  { kind: 'note', sql: 'SELECT id, title FROM notes WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 140' },
];

/** What a reminder can open, by name, for StudyMe AI to link the reminders it plans (lib/calendar-plan.ts). */
export async function listReminderTargets(db: SQLiteDatabase): Promise<ReminderTarget[]> {
  const lists = await Promise.all(
    TARGET_QUERIES.map(async ({ kind, sql }) =>
      (await db.getAllAsync<{ id: string; title: string | null }>(sql)).map((r) => ({ kind, id: r.id, title: (r.title ?? '').slice(0, 200) })),
    ),
  );
  return lists.flat();
}

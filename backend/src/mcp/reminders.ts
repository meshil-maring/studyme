import { randomUUID } from 'node:crypto';

import type { Db } from '../db/client.ts';
import { addDays, clock, dayKey, fromDayKey, localNow, WEEKDAY_NAMES } from '../paths/dates.ts';
import { resolveTimeZone, type Links } from '../paths/service.ts';
import { compareNames, folderPaths, liveRows, sameName, save, ToolError, type FolderRow, type NewRow } from './store.ts';

// The Calendar's reminders, exams and study sessions (the app's `reminders` table,
// mobile/src/data/db.ts v27; a study session's end_minute since v28) for the MCP tools: list, add, change and delete them, tick days off, and plan an exam's revision
// days. Rows look exactly like the ones the app writes (mobile/src/data/calendar-reminders.ts) and
// follow its rules (mobile/src/lib/calendar-reminders.ts). Days and times are the student's local
// ones, as on their phone, so "every Monday at 17:00" stays at 17:00 wherever the server is; the
// phone plans its notifications from them after its next sync.

/** 'study' is a study session: a time to study something, from `minute` to `endMinute`. */
export type ReminderKind = 'reminder' | 'exam' | 'study';
const KINDS = ['reminder', 'exam', 'study'] as const;
export type Repeat = 'none' | 'daily' | 'weekly' | 'monthly';
export const REPEATS = ['none', 'daily', 'weekly', 'monthly'] as const;

/** What a reminder opens, as AI apps name it (the app's link kinds are in APP_LINK). */
export const OPENS = ['deck', 'note', 'folder', 'quiz', 'learning_path', 'due_flashcards', 'memories'] as const;
export type Opens = (typeof OPENS)[number];
type AppLink = 'deck' | 'note' | 'folder' | 'quiz' | 'path' | 'due' | 'memories';
const APP_LINK: Record<Opens, AppLink> = {
  deck: 'deck',
  note: 'note',
  folder: 'folder',
  quiz: 'quiz',
  learning_path: 'path',
  due_flashcards: 'due',
  memories: 'memories',
};
const OPENS_OF = Object.fromEntries(Object.entries(APP_LINK).map(([opens, app]) => [app, opens])) as Record<AppLink, Opens>;

/** The things a reminder can open by id: where they are kept, their name, and how the AI finds ids. */
const LINKABLE = {
  deck: { table: 'decks', what: 'deck', name: (r: Row) => str(r.name), find: 'list_decks' },
  note: { table: 'notes', what: 'note', name: (r: Row) => str(r.title) || 'Untitled note', find: 'list_notes' },
  folder: { table: 'folders', what: 'folder', name: (r: Row) => str(r.name), find: 'list_folders' },
  quiz: { table: 'quizzes', what: 'quiz', name: (r: Row) => str(r.title) || 'Quiz', find: null },
  learning_path: { table: 'learning_paths', what: 'learning path', name: (r: Row) => str(r.title), find: 'get_user_learning_preferences' },
} as const;
type Linkable = keyof typeof LINKABLE;

type Row = Record<string, unknown> & { id: string };
const str = (v: unknown) => (typeof v === 'string' ? v : '');

const DAY_MINUTES = 24 * 60;
/** Longest a reminder can remind before its time: a week, as in the app (MAX_LEAD_DAYS). */
export const MAX_ALERT_MINUTES = 7 * DAY_MINUTES;
/** The time revision reminders are at when none is given, as in the app's exam form. */
export const DEFAULT_REVISION_MINUTE = 17 * 60;
/** Most days before an exam revision can be planned. */
export const MAX_REVISION_DAYS_BEFORE = 60;
/** Never looked further than this through a repeating reminder's days (as in the app). */
const MAX_SPAN_DAYS = 400;
/** Ticked-off days kept: those still to come and the last few months (the app's DONE_DAYS_KEPT). */
const DONE_DAYS_KEPT = 120;
/** Most days list_reminders looks through at once. */
export const MAX_RANGE_DAYS = 366;

/** A saved reminder, read safely (a row written by an older or newer app still reads). */
export type Reminder = {
  id: string;
  kind: ReminderKind;
  title: string;
  details: string;
  day: string;
  minute: number | null;
  /** A study session's end, in minutes after midnight (up to 1440); null for the rest. */
  endMinute: number | null;
  repeat: Repeat;
  repeatDays: number[];
  untilDay: string | null;
  alertMinutes: number | null;
  link: { kind: AppLink; id: string | null; title: string } | null;
  parentId: string | null;
  doneDays: string[];
  createdBy: string | null;
  createdAt: string;
  /** The stored row, so a change keeps columns this server doesn't know about. */
  row: Row;
};

// --- Days ----------------------------------------------------------------------------------------

export const isDayKey = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dayKey(fromDayKey(value)) === value;

const shift = (day: string, n: number) => dayKey(addDays(fromDayKey(day), n));
const weekdayOf = (day: string) => fromDayKey(day).getDay();

/** Weekdays (0 = Sunday … 6), each once, in order. */
export function tidyWeekdays(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [0, 1, 2, 3, 4, 5, 6].filter((d) => value.includes(d));
}

function tidyDays(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isDayKey))].sort();
}

type Timing = Pick<Reminder, 'day' | 'repeat' | 'repeatDays' | 'untilDay'>;

const weeklyDays = (r: Pick<Reminder, 'day' | 'repeatDays'>) => (r.repeatDays.length > 0 ? r.repeatDays : [weekdayOf(r.day)]);
const lastDateOf = (date: Date) => new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();

/** Whether a reminder falls on `day` (the app's fallsOn). */
export function fallsOn(r: Timing, day: string): boolean {
  if (r.repeat === 'none') return day === r.day;
  if (day < r.day || (r.untilDay !== null && day > r.untilDay)) return false;
  const date = fromDayKey(day);
  if (r.repeat === 'daily') return true;
  if (r.repeat === 'weekly') return weeklyDays(r).includes(date.getDay());
  // Monthly: the same date, or the month's last day when it's shorter (the 31st → 30 April).
  return date.getDate() === Math.min(fromDayKey(r.day).getDate(), lastDateOf(date));
}

/** The days a reminder falls on from `from` to `to` (both included), in order. */
export function occurrences(r: Timing, from: string, to: string): string[] {
  if (r.repeat === 'none') return r.day >= from && r.day <= to ? [r.day] : [];
  const start = r.day > from ? r.day : from;
  const end = r.untilDay !== null && r.untilDay < to ? r.untilDay : to;
  const days: string[] = [];
  let date = fromDayKey(start);
  for (let i = 0; i <= MAX_SPAN_DAYS; i += 1, date = addDays(date, 1)) {
    const key = dayKey(date);
    if (key > end) break;
    if (fallsOn(r, key)) days.push(key);
  }
  return days;
}

/** The first day on or after `from` that it falls on, within a year; null if none. */
export function nextOccurrence(r: Timing, from: string): string | null {
  if (r.repeat === 'none') return r.day >= from ? r.day : null;
  return occurrences(r, from, shift(from, 366))[0] ?? null;
}

/** The revision days before an exam on `examDay`, `offsets` days before it, from today on, soonest first. */
export function revisionDays(examDay: string, offsets: readonly number[], today: string): string[] {
  return [...new Set(offsets.map((n) => shift(examDay, -n)))].filter((d) => d >= today && d < examDay).sort();
}

export const revisionTitle = (examTitle: string) => `Revise for ${examTitle}`;

// --- Reading rows --------------------------------------------------------------------------------

function parse(text: unknown): unknown {
  if (typeof text !== 'string' || !text) return null;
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

export function readReminder(row: Row): Reminder {
  const linkKind = Object.hasOwn(OPENS_OF, str(row.link_kind)) ? (row.link_kind as AppLink) : null;
  const createdAt = str(row.created_at);
  const minute = wholeMinute(row.minute, DAY_MINUTES - 1);
  const endMinute = wholeMinute(row.end_minute, DAY_MINUTES);
  // A study session needs a start and an end after it; without them it reads as a reminder (as in the app).
  const kind = oneOf(row.kind, KINDS, 'reminder');
  const session = kind === 'study' && minute !== null && endMinute !== null && endMinute > minute;
  return {
    id: row.id,
    kind: kind === 'study' && !session ? 'reminder' : kind,
    title: str(row.title),
    details: str(row.details),
    // A damaged day falls back to the day it was made (as in the app), so the rest still reads.
    day: isDayKey(row.day) ? row.day : isDayKey(createdAt.slice(0, 10)) ? createdAt.slice(0, 10) : '2000-01-01',
    minute,
    endMinute: session ? endMinute : null,
    repeat: oneOf(row.repeat, REPEATS, 'none'),
    repeatDays: tidyWeekdays(parse(row.repeat_days)),
    untilDay: isDayKey(row.until_day) ? row.until_day : null,
    alertMinutes: wholeMinute(row.alert_minutes, 60 * DAY_MINUTES),
    link: linkKind ? { kind: linkKind, id: str(row.link_id) || null, title: str(row.link_title) } : null,
    parentId: str(row.parent_id) || null,
    doneDays: tidyDays(parse(row.done_days)),
    createdBy: str(row.created_by) || null,
    createdAt,
    row,
  };
}

/** The columns the app keeps for a reminder (the rest of the row is kept as stored). */
function columns(r: Omit<Reminder, 'row' | 'createdAt'>) {
  const once = r.repeat === 'none';
  return {
    kind: r.kind,
    title: r.title.trim().slice(0, 200),
    details: r.details.trim().slice(0, 2000),
    day: r.day,
    minute: r.minute,
    end_minute: r.kind === 'study' ? r.endMinute : null,
    repeat: r.repeat,
    repeat_days: JSON.stringify(r.repeat === 'weekly' ? tidyWeekdays(r.repeatDays) : []),
    until_day: once ? null : r.untilDay,
    alert_minutes: r.alertMinutes,
    link_kind: r.link?.kind ?? null,
    link_id: r.link?.id ?? null,
    link_title: r.link?.title.slice(0, 200) ?? '',
    parent_id: r.parentId,
    done_days: JSON.stringify(r.doneDays),
    created_by: r.createdBy,
  };
}

/** What AI apps call each kind: a study session is "study_session" to them. */
export type KindName = 'reminder' | 'exam' | 'study_session';
export const kindName = (kind: ReminderKind): KindName => (kind === 'study' ? 'study_session' : kind);
export const kindOfName = (name: KindName): ReminderKind => (name === 'study_session' ? 'study' : name);

/** How a reminder reads for an AI app. */
export function reminderView(r: Reminder, today: string, range?: { from: string; to: string }) {
  return {
    id: r.id,
    kind: kindName(r.kind),
    title: r.title,
    ...(r.details ? { details: r.details } : {}),
    date: r.day,
    weekday: WEEKDAY_NAMES[weekdayOf(r.day)],
    time: r.minute === null ? null : clock(r.minute),
    ...(r.kind === 'study' && r.endMinute !== null ? { endTime: clock(r.endMinute) } : {}),
    repeat: r.repeat,
    ...(r.repeat === 'weekly' ? { weekdays: weeklyDays(r).map((d) => WEEKDAY_NAMES[d].toLowerCase()) } : {}),
    ...(r.repeat !== 'none' ? { until: r.untilDay } : {}),
    remindMinutesBefore: r.alertMinutes,
    opens: r.link
      ? { kind: OPENS_OF[r.link.kind], ...(r.link.id ? { id: r.link.id } : {}), ...(r.link.title ? { name: r.link.title } : {}) }
      : null,
    ...(r.parentId ? { revisionFor: r.parentId } : {}),
    next: nextOccurrence(r, today),
    ...(range ? { days: occurrences(r, range.from, range.to) } : {}),
    ...(r.doneDays.length ? { doneDays: r.doneDays.slice(-20) } : {}),
    ...(r.createdBy ? { createdBy: r.createdBy } : {}),
  };
}

async function liveReminders(db: Db, userId: string): Promise<Reminder[]> {
  return (await liveRows<Row>(db, userId, 'reminders')).map(readReminder);
}

/** Opens the Calendar on a day, in the web app and the phone app. */
export const calendarLinks = (links: Links, day: string) => ({
  web: `${links.appURL}/calendar?day=${day}`,
  app: `${links.appScheme}://calendar?day=${day}`,
});

/**
 * The student's today: in their time zone (the one given, which is remembered, else the one
 * remembered), or the UTC date when it isn't known. `earliest` is the first day a new reminder can
 * be on: today, or yesterday when the time zone isn't known (the student may be a day behind UTC).
 */
export async function studentToday(db: Db, userId: string, timeZone: string | undefined, now = new Date()) {
  const zone = await resolveTimeZone(db, userId, timeZone);
  const today = zone ? localNow(zone, now).day : now.toISOString().slice(0, 10);
  return { today, earliest: zone ? today : shift(today, -1), timeZone: zone };
}

// --- What a reminder opens -----------------------------------------------------------------------

export type OpensInput = { kind: Opens; id?: string; name?: string };

/** Finds what a reminder opens, by id or by name, among the student's things (read once a call). */
function linkFinder(db: Db, userId: string) {
  const loaded = new Map<Linkable, Promise<Row[]>>();
  const rows = (kind: Linkable) => {
    if (!loaded.has(kind)) loaded.set(kind, liveRows<Row>(db, userId, LINKABLE[kind].table));
    return loaded.get(kind)!;
  };

  return async (opens: OpensInput): Promise<NonNullable<Reminder['link']>> => {
    if (opens.kind === 'due_flashcards' || opens.kind === 'memories') return { kind: APP_LINK[opens.kind], id: null, title: '' };
    const info = LINKABLE[opens.kind];
    const all = await rows(opens.kind);
    const hint = info.find ? `Use ${info.find} to see them, or give its name.` : 'Give its name.';
    if (opens.id) {
      const found = all.find((r) => r.id === opens.id);
      if (!found) throw new ToolError(`No ${info.what} with id ${opens.id}. ${hint}`);
      return { kind: APP_LINK[opens.kind], id: found.id, title: info.name(found) };
    }
    const name = opens.name?.trim();
    if (!name) throw new ToolError(`opens: give the ${info.what}'s id or name.`);
    // A folder can be named by its path too, e.g. "Class 10 / Physics".
    const paths = opens.kind === 'folder' ? folderPaths(all as FolderRow[]) : null;
    const names = (r: Row) => [info.name(r), ...(paths?.has(r.id) ? [paths.get(r.id)!] : [])];
    let matches = all.filter((r) => names(r).some((n) => sameName(n, name)));
    if (matches.length === 0) matches = all.filter((r) => names(r).some((n) => n.toLowerCase().includes(name.toLowerCase())));
    if (matches.length === 1) return { kind: APP_LINK[opens.kind], id: matches[0].id, title: info.name(matches[0]) };
    if (matches.length > 1) {
      const listed = matches.slice(0, 10).map((r) => `"${paths?.get(r.id) ?? info.name(r)}" (id ${r.id})`);
      throw new ToolError(`Several ${info.what}s match "${name}": ${listed.join(', ')}. Pass the id of the one you mean.`);
    }
    const known = all
      .map((r) => paths?.get(r.id) ?? info.name(r))
      .sort(compareNames)
      .slice(0, 30);
    throw new ToolError(
      `No ${info.what} named "${name}". ` + (known.length ? `The student's ${info.what}s: ${known.join(', ')}.` : `The student has no ${info.what}s.`),
    );
  };
}

// --- Checking what the AI app sent ---------------------------------------------------------------

/** The days and times of a new reminder, or of one after a change. */
type Timed = Pick<Reminder, 'kind' | 'title' | 'day' | 'minute' | 'endMinute' | 'repeat' | 'untilDay'>;

function checkTiming(r: Timed, earliest: string, today: string, dayChanged: boolean) {
  if (!isDayKey(r.day)) throw new ToolError(`${r.day} is not a date: use YYYY-MM-DD.`);
  if (r.kind === 'study') {
    if (r.minute === null) throw new ToolError(`"${r.title}": a study session needs a time (when it starts) and an end_time.`);
    if (r.endMinute === null || r.endMinute <= r.minute || r.endMinute > DAY_MINUTES)
      throw new ToolError(`"${r.title}": end_time has to be after time, on the same day (up to "24:00").`);
  }
  if (r.kind === 'exam' && r.repeat !== 'none')
    throw new ToolError('An exam is on one day: leave out repeat. To revise before it, pass revision_days_before.');
  if (r.untilDay !== null && !isDayKey(r.untilDay)) throw new ToolError(`${r.untilDay} is not a date: use YYYY-MM-DD.`);
  if (r.repeat === 'none') {
    if (dayChanged && r.day < earliest)
      throw new ToolError(`${r.day} has passed: today is ${today} for the student. Check the date, and the year.`);
    return;
  }
  if (r.untilDay !== null && r.untilDay < r.day) throw new ToolError(`until (${r.untilDay}) is before the first day (${r.day}).`);
  if (r.untilDay !== null && r.untilDay < earliest)
    throw new ToolError(`until (${r.untilDay}) has passed: today is ${today} for the student. Check the date, and the year.`);
}

function checkAlert(minutes: number | null) {
  if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_ALERT_MINUTES))
    throw new ToolError(`remind_minutes_before is from 0 to ${MAX_ALERT_MINUTES} (a week), or null for no notification.`);
}

function checkOffsets(offsets: number[]): number[] {
  for (const n of offsets) {
    if (!Number.isInteger(n) || n < 1 || n > MAX_REVISION_DAYS_BEFORE)
      throw new ToolError(`revision_days_before are whole days from 1 to ${MAX_REVISION_DAYS_BEFORE}, e.g. [7, 3, 1].`);
  }
  return [...new Set(offsets)].sort((a, b) => b - a);
}

/** `days` with `day` ticked or unticked, forgetting those long past (the app's withDoneDay). */
function withDoneDay(days: string[], day: string, done: boolean, today: string): string[] {
  const since = shift(today, -DONE_DAYS_KEPT);
  const next = new Set(days.filter((d) => d >= since));
  if (done) next.add(day);
  else next.delete(day);
  return [...next].sort();
}

/** A revision reminder for an exam, as the app's planRevisionDays makes them. */
function revisionReminder(exam: Pick<Reminder, 'id' | 'title' | 'link'>, day: string, minute: number, createdBy: string, now: string): Reminder {
  const id = randomUUID();
  const r = {
    id,
    kind: 'reminder' as const,
    title: revisionTitle(exam.title),
    details: '',
    day,
    minute,
    endMinute: null,
    repeat: 'none' as const,
    repeatDays: [],
    untilDay: null,
    alertMinutes: 0,
    link: exam.link,
    parentId: exam.id,
    doneDays: [],
    createdBy,
  };
  return { ...r, createdAt: now, row: newRow(r, now) };
}

function newRow(r: Omit<Reminder, 'row' | 'createdAt'>, now: string): Row {
  return { id: r.id, ...columns(r), snooze: null, created_at: now, updated_at: now, deleted_at: null };
}

// --- The tools' work -----------------------------------------------------------------------------

export type ListInput = { from?: string; to?: string; includePast?: boolean; timeZone?: string };

/**
 * The student's reminders and exams: those still to come (with the next day each falls on), or with
 * from/to those on the days between (with the days), or with includePast every one.
 */
export async function listReminders(db: Db, userId: string, input: ListInput, links: Links) {
  const { today, timeZone } = await studentToday(db, userId, input.timeZone);
  let range: { from: string; to: string } | undefined;
  if (input.from || input.to) {
    const from = input.from ?? today;
    const to = input.to ?? shift(from, 30);
    if (to < from) throw new ToolError(`to (${to}) is before from (${from}).`);
    if (shift(from, MAX_RANGE_DAYS) < to) throw new ToolError(`Ask for at most ${MAX_RANGE_DAYS} days at once.`);
    range = { from, to };
  }
  const views = (await liveReminders(db, userId))
    .map((r) => reminderView(r, today, range))
    .filter((v) => (range ? v.days!.length > 0 : input.includePast || v.next !== null));
  const sortDay = (v: (typeof views)[number]) => (range ? v.days![0] : (v.next ?? v.date));
  views.sort((a, b) => sortDay(a).localeCompare(sortDay(b)) || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title));
  return {
    today,
    timeZone,
    ...(range ? range : {}),
    reminders: views,
    open: calendarLinks(links, range?.from ?? today),
    ...(timeZone ? {} : { note: 'The student\'s time zone is not known: pass time_zone (e.g. "Asia/Kolkata") so "today" is theirs.' }),
  };
}

export type NewReminder = {
  kind: ReminderKind;
  title: string;
  details?: string;
  day: string;
  /** Minutes after midnight; null = all day. */
  minute: number | null;
  /** A study session's end, in minutes after midnight (up to 1440). */
  endMinute?: number | null;
  repeat: Repeat;
  repeatDays?: number[];
  untilDay?: string | null;
  /** undefined = the app's default (at the time; a day before for an exam); null = no notification. */
  alertMinutes?: number | null;
  opens?: OpensInput;
  revisionDaysBefore?: number[];
  revisionMinute?: number;
};

/** The app's default: at the time (a study session's start), or the day before for an exam. */
export const defaultAlert = (kind: ReminderKind) => (kind === 'exam' ? DAY_MINUTES : 0);

/** Adds reminders and exams (with an exam's revision days), all together or none. */
export async function addReminders(db: Db, userId: string, input: NewReminder[], createdBy: string, timeZone: string | undefined, links: Links) {
  const { today, earliest } = await studentToday(db, userId, timeZone);
  const findLink = linkFinder(db, userId);
  const existing = await liveReminders(db, userId);
  const now = new Date().toISOString();
  const rows: NewRow[] = [];
  const added: ReturnType<typeof reminderView>[] = [];
  const already: ReturnType<typeof reminderView>[] = [];
  let revisionCount = 0;

  for (const item of input) {
    const title = item.title.trim();
    if (!title) throw new ToolError('Each reminder needs a title.');
    const timing = {
      kind: item.kind,
      title,
      day: item.day,
      minute: item.minute,
      endMinute: item.kind === 'study' ? (item.endMinute ?? null) : null,
      repeat: item.repeat,
      untilDay: item.repeat === 'none' ? null : (item.untilDay ?? null),
    };
    checkTiming(timing, earliest, today, true);
    const alertMinutes = item.alertMinutes === undefined ? defaultAlert(item.kind) : item.alertMinutes;
    checkAlert(alertMinutes);
    if (item.revisionDaysBefore?.length && item.kind !== 'exam')
      throw new ToolError(`"${title}": revision_days_before is for exams (kind "exam").`);
    const offsets = checkOffsets(item.revisionDaysBefore ?? []);

    // The same reminder sent again (a retry) is not added twice.
    const twin = existing.find(
      (r) =>
        !r.parentId &&
        r.kind === item.kind &&
        sameName(r.title, title) &&
        r.day === item.day &&
        r.minute === item.minute &&
        r.endMinute === timing.endMinute &&
        r.repeat === item.repeat,
    );
    if (twin) {
      already.push(reminderView(twin, today));
      continue;
    }

    const draft = {
      id: randomUUID(),
      kind: item.kind,
      title,
      details: item.details ?? '',
      day: item.day,
      minute: item.minute,
      endMinute: timing.endMinute,
      repeat: item.repeat,
      repeatDays: item.repeat === 'weekly' ? tidyWeekdays(item.repeatDays ?? []) : [],
      untilDay: timing.untilDay,
      alertMinutes,
      link: item.opens ? await findLink(item.opens) : null,
      parentId: null,
      doneDays: [],
      createdBy,
    };
    const reminder: Reminder = { ...draft, createdAt: now, row: newRow(draft, now) };
    rows.push({ table: 'reminders', id: reminder.id, data: reminder.row });
    existing.push(reminder);

    const revision = revisionDays(item.day, offsets, today).map((day) =>
      revisionReminder(reminder, day, item.revisionMinute ?? DEFAULT_REVISION_MINUTE, createdBy, now),
    );
    for (const r of revision) rows.push({ table: 'reminders', id: r.id, data: r.row });
    revisionCount += revision.length;
    added.push({
      ...reminderView(reminder, today),
      ...(item.kind === 'exam' ? { revisionDays: revision.map((r) => ({ id: r.id, date: r.day, time: clock(r.minute ?? 0) })) } : {}),
    });
  }

  if (rows.length > 0) await save(db, userId, rows);
  const first = added[0]?.next ?? added[0]?.date ?? already[0]?.date ?? today;
  return {
    today,
    added,
    ...(already.length ? { alreadyOnCalendar: already } : {}),
    revisionDaysPlanned: revisionCount,
    open: calendarLinks(links, first),
    note: 'They appear on the Calendar in the StudyMe app on its next sync, and the phone reminds the student at their times.',
  };
}

export type ReminderChange = {
  id: string;
  title?: string;
  details?: string;
  day?: string;
  /** null = all day. */
  minute?: number | null;
  /** A study session's end; when only its start moves, it keeps its length. */
  endMinute?: number;
  repeat?: Repeat;
  repeatDays?: number[];
  /** null = repeats for good. */
  untilDay?: string | null;
  alertMinutes?: number | null;
  /** null = it opens nothing. */
  opens?: OpensInput | null;
  /** An exam's revision days, planned again: these days before it, at revisionMinute. */
  revisionDaysBefore?: number[];
  revisionMinute?: number;
  doneOn?: string[];
  notDoneOn?: string[];
};

/** Changes reminders (and plans an exam's revision days again), all together or none. */
export async function updateReminders(db: Db, userId: string, changes: ReminderChange[], createdBy: string, timeZone: string | undefined, links: Links) {
  const { today, earliest } = await studentToday(db, userId, timeZone);
  const findLink = linkFinder(db, userId);
  const all = await liveReminders(db, userId);
  const byId = new Map(all.map((r) => [r.id, r]));
  const missing = [...new Set(changes.map((c) => c.id))].filter((id) => !byId.has(id));
  if (missing.length) throw new ToolError(`No reminder with id ${missing.join(', ')}. Use list_reminders to see them.`);

  const now = new Date().toISOString();
  const changed = new Map<string, Reminder>();
  // Revision days taken off in this call (new ones made earlier in it too).
  const gone = new Set<string>();
  const notes: string[] = [];

  for (const change of changes) {
    const before = changed.get(change.id) ?? byId.get(change.id)!;
    const repeat = change.repeat ?? before.repeat;
    const minute = change.minute === undefined ? before.minute : change.minute;
    if (change.endMinute !== undefined && before.kind !== 'study')
      throw new ToolError(`"${before.title}" is not a study session: end_time is for study sessions.`);
    // A study session moved without a new end keeps its length (up to the end of the day).
    const endMinute =
      before.kind !== 'study'
        ? null
        : change.endMinute !== undefined
          ? change.endMinute
          : minute !== null && before.minute !== null && before.endMinute !== null
            ? Math.min(DAY_MINUTES, minute + (before.endMinute - before.minute))
            : before.endMinute;
    const after: Reminder = {
      ...before,
      title: change.title?.trim() || before.title,
      details: change.details ?? before.details,
      day: change.day ?? before.day,
      minute,
      endMinute,
      repeat,
      repeatDays: repeat !== 'weekly' ? [] : change.repeatDays !== undefined ? tidyWeekdays(change.repeatDays) : before.repeatDays,
      untilDay: repeat === 'none' ? null : change.untilDay === undefined ? before.untilDay : change.untilDay,
      alertMinutes: change.alertMinutes === undefined ? before.alertMinutes : change.alertMinutes,
      link: change.opens === undefined ? before.link : change.opens === null ? null : await findLink(change.opens),
    };
    checkTiming(after, earliest, today, change.day !== undefined && change.day !== before.day);
    checkAlert(after.alertMinutes);

    for (const [days, done] of [
      [change.doneOn ?? [], true],
      [change.notDoneOn ?? [], false],
    ] as const) {
      for (const day of days) {
        if (!fallsOn(after, day)) throw new ToolError(`"${after.title}" is not on ${day}: tick off a day it falls on (list_reminders shows them).`);
        after.doneDays = withDoneDay(after.doneDays, day, done, today);
      }
    }
    changed.set(after.id, after);

    const plans = all.filter((r) => r.parentId === after.id && !gone.has(r.id));
    if (change.revisionDaysBefore?.length && after.kind !== 'exam')
      throw new ToolError(`"${after.title}" is not an exam: revision_days_before is for exams.`);
    if (change.revisionDaysBefore !== undefined && after.kind === 'exam') {
      const wanted = new Set(revisionDays(after.day, checkOffsets(change.revisionDaysBefore), today));
      const minute = change.revisionMinute ?? DEFAULT_REVISION_MINUTE;
      // Revision days still to come and not yet done are planned again; the others stay as they were.
      for (const plan of plans.map((p) => changed.get(p.id) ?? p)) {
        if (plan.day < today || plan.doneDays.includes(plan.day)) continue;
        if (wanted.delete(plan.day)) {
          changed.set(plan.id, { ...plan, title: revisionTitle(after.title), minute, link: after.link });
        } else {
          changed.delete(plan.id);
          gone.add(plan.id);
        }
      }
      for (const day of [...wanted].sort()) {
        const r = revisionReminder(after, day, minute, createdBy, now);
        changed.set(r.id, r);
        all.push(r);
      }
    } else if (after.kind === 'exam' && after.day !== before.day && plans.some((p) => p.day >= today)) {
      notes.push(
        `"${after.title}" moved, but its revision days did not: pass revision_days_before (e.g. [7, 3, 1]) to plan them again before the new date.`,
      );
    }
  }

  const revisionAdded = [...changed.values()].filter((r) => !byId.has(r.id)).length;
  const removed = [...gone].filter((id) => byId.has(id)).map((id) => byId.get(id)!);
  const rows: NewRow[] = [
    ...[...changed.values()].map((r) => {
      const original = byId.get(r.id);
      if (!original) return { table: 'reminders' as const, id: r.id, data: newRow(r, now) };
      // A new time ends a snooze, as in the app (it may no longer fit); ticking days off doesn't.
      const timingChanged = original.day !== r.day || original.minute !== r.minute || original.endMinute !== r.endMinute || original.repeat !== r.repeat;
      return {
        table: 'reminders' as const,
        id: r.id,
        data: { ...r.row, ...columns(r), ...(timingChanged ? { snooze: null } : {}), updated_at: now },
      };
    }),
    ...removed.map((r) => ({ table: 'reminders' as const, id: r.id, data: { ...r.row, deleted_at: now, updated_at: now } })),
  ];
  await save(db, userId, rows);

  // (A revision day changed here and then planned away by its exam is gone, not updated.)
  const touched = [...new Set(changes.map((c) => c.id))].flatMap((id) => changed.get(id) ?? []);
  return {
    updated: touched.map((r) => reminderView(r, today)),
    ...(revisionAdded || removed.length ? { revisionDaysAdded: revisionAdded, revisionDaysRemoved: removed.length } : {}),
    ...(notes.length ? { notes } : {}),
    open: calendarLinks(links, touched[0] ? (nextOccurrence(touched[0], today) ?? touched[0].day) : today),
  };
}

/** Deletes reminders; deleting an exam deletes its revision days too (as the Calendar does). */
export async function deleteReminders(db: Db, userId: string, ids: string[]) {
  const all = await liveReminders(db, userId);
  const byId = new Map(all.map((r) => [r.id, r]));
  const unique = [...new Set(ids)];
  const missing = unique.filter((id) => !byId.has(id));
  if (missing.length) throw new ToolError(`No reminder with id ${missing.join(', ')}. Use list_reminders to see them.`);
  const chosen = new Set(unique);
  const revision = all.filter((r) => r.parentId && chosen.has(r.parentId) && !chosen.has(r.id));
  const now = new Date().toISOString();
  await save(
    db,
    userId,
    [...unique.map((id) => byId.get(id)!), ...revision].map((r) => ({ table: 'reminders', id: r.id, data: { ...r.row, deleted_at: now, updated_at: now } })),
  );
  return { deleted: unique.map((id) => byId.get(id)!.title), ...(revision.length ? { revisionDaysDeleted: revision.length } : {}) };
}

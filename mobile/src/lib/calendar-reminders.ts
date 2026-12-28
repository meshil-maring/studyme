// Calendar reminders: the student's own reminders, exams and study sessions on the Calendar
// (app/calendar.tsx). Each is one row in `reminders` (data/calendar-reminders.ts, schema v27; a study
// session's end since v28), synced like the rest.
//
// - A reminder falls on a day, at a time or all day, and can repeat: every day, on chosen weekdays,
//   or every month on the same date (the last day of a shorter month).
// - It can open what it's about: a deck, a note, a folder, a quiz, a learning path, the flashcards
//   that are due, or Memories.
// - It reminds ahead of its time: a phone notification (services/notifications.ts plans them from
//   reminderAlerts) and, with the app open, a banner (components/notifications/reminder-keeper.tsx).
// - An exam can plan revision days before it: ordinary reminders whose parentId is the exam's.
// - A study session is a time to study something, from one time to another ("Maths, 9:30 am to
//   11:00 am"); when it comes the phone says "It's time to study" (app/calendar/study.tsx adds
//   several at once, app/study-sessions.tsx lists them).
//
// Times are the phone's local day and minute, like learning-path sessions, so "every Monday at
// 17:00" stays at 17:00 when the clocks change.
import type { IconName } from '@/components/ui';

import { addDays, dayKey, daysBetween, fromDayKey, shortDate, WEEKDAYS } from './dates';
import { KINDS, type PhoneAlert } from './notifications';
import { dayLabel, duration, showTime } from './path-view';

export type ReminderKind = 'reminder' | 'exam' | 'study';
export type Repeat = 'none' | 'daily' | 'weekly' | 'monthly';
export type LinkKind = 'deck' | 'note' | 'folder' | 'quiz' | 'path' | 'due' | 'memories';

export const REMINDER_KINDS: readonly ReminderKind[] = ['reminder', 'exam', 'study'];
export const REPEATS: readonly Repeat[] = ['none', 'daily', 'weekly', 'monthly'];
export const LINK_KINDS: readonly LinkKind[] = ['deck', 'note', 'folder', 'quiz', 'path', 'due', 'memories'];

/** What a reminder opens: one of the student's things (by id), or a list that needs none. */
export type ReminderLink = {
  kind: LinkKind;
  /** The deck, note, folder, quiz or path; null for due flashcards and Memories. */
  id: string | null;
  /** Its name when it was picked, so the reminder still reads well if it's renamed or deleted. */
  title: string;
};

export type CalendarReminder = {
  id: string;
  kind: ReminderKind;
  title: string;
  /** Anything else to remember, e.g. "Chapters 3 to 5". */
  details: string;
  /** Local date, YYYY-MM-DD: the only day, or the first one it repeats from. */
  day: string;
  /** Minutes after midnight; null = all day. */
  minute: number | null;
  /** A study session's end, in minutes after midnight (up to 1440, midnight); null for the rest. */
  endMinute: number | null;
  repeat: Repeat;
  /** Weekly: the weekdays, 0 = Sunday. Empty = the first day's weekday. */
  repeatDays: number[];
  /** The last day it repeats on; null = for good. */
  untilDay: string | null;
  /** Minutes before its time that it reminds (0 = at the time); null = it doesn't. */
  alertMinutes: number | null;
  link: ReminderLink | null;
  /** A revision day planned for an exam: the exam's id. */
  parentId: string | null;
  /** The days ticked off as done, YYYY-MM-DD. */
  doneDays: string[];
  /** Put off from the banner: the day's reminder comes again `at` (ISO time). */
  snooze: { day: string; at: string } | null;
  /** The AI app that added it, e.g. "Claude"; null when the student did. */
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

/** What the form edits: a reminder without its bookkeeping. */
export type ReminderDraft = Pick<
  CalendarReminder,
  'kind' | 'title' | 'details' | 'day' | 'minute' | 'endMinute' | 'repeat' | 'repeatDays' | 'untilDay' | 'alertMinutes' | 'link'
>;

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_MINUTES = 24 * 60;

/** All-day reminders remind at this time on their day (or the days before). */
export const ALL_DAY_ALERT_MINUTE = 9 * 60;

/** Longest a reminder can remind before its time: a week, for exams. */
export const MAX_LEAD_DAYS = 7;

/** Never looked further than this when going through a repeating reminder's days. */
const MAX_SPAN_DAYS = 400;

// --- What a reminder can open ----------------------------------------------------------------

export const LINKS: Record<LinkKind, { label: string; icon: IconName; needsId: boolean; open: string; title: (name: string) => string }> = {
  deck: { label: 'A deck', icon: 'layers-outline', needsId: true, open: 'Study', title: (name) => `Study ${name}` },
  note: { label: 'A note', icon: 'document-text-outline', needsId: true, open: 'Open note', title: (name) => `Revise ${name}` },
  folder: { label: 'A folder of notes', icon: 'folder-outline', needsId: true, open: 'Open folder', title: (name) => `Revise ${name}` },
  quiz: { label: 'A quiz', icon: 'help-circle-outline', needsId: true, open: 'Open quiz', title: (name) => `Take the quiz: ${name}` },
  path: { label: 'A learning path', icon: 'map-outline', needsId: true, open: 'Open path', title: (name) => `Study ${name}` },
  due: { label: 'Flashcards due', icon: 'albums-outline', needsId: false, open: 'Revise', title: () => 'Revise due flashcards' },
  memories: { label: 'Memories questions', icon: 'repeat-outline', needsId: false, open: 'Open Memories', title: () => 'Answer my Memories questions' },
};

/** The screen a link opens: a deck goes straight into studying it. */
export function linkHref(link: ReminderLink): string {
  switch (link.kind) {
    case 'deck':
      return `/study/${link.id}`;
    case 'note':
      return `/note/${link.id}`;
    case 'folder':
      return `/folder/${link.id}`;
    case 'quiz':
      return `/quiz/${link.id}`;
    case 'path':
      return `/paths/${link.id}`;
    case 'due':
      return '/revise?due=1';
    case 'memories':
      return '/memories';
  }
}

/** What the button that opens a link says: "Study: Biology", "Open note: Cells", "Revise due flashcards"… */
export function openLabel(link: ReminderLink): string {
  if (link.kind === 'due') return 'Revise due flashcards';
  if (link.kind === 'memories') return 'Open Memories';
  return `${LINKS[link.kind].open}: ${link.title}`;
}

/** A title to start from: "Study Biology", "Chemistry exam", or for a study session what it's about: "Biology"… */
export function suggestedTitle(kind: ReminderKind, link: ReminderLink | null): string {
  if (kind === 'exam') return link?.title ? `${link.title} exam` : '';
  if (kind === 'study') return link?.title ?? '';
  return link ? LINKS[link.kind].title(link.title) : '';
}

/** Where a reminder's notification or banner leads: what it's about, or its day on the Calendar. */
export function reminderUrl(r: Pick<CalendarReminder, 'link'>, day: string): string {
  return r.link ? linkHref(r.link) : `/calendar?day=${day}`;
}

// --- Study sessions --------------------------------------------------------------------------

/** How long a new study session is, unless another end is picked. */
export const STUDY_DEFAULT_MINUTES = 60;

type Session = Pick<CalendarReminder, 'minute' | 'endMinute'>;

/** A study session's start and end in minutes after midnight; null when it isn't one with both. */
export function sessionSpan(r: Session & Pick<CalendarReminder, 'kind'>): { from: number; to: number } | null {
  return r.kind === 'study' && r.minute !== null && r.endMinute !== null ? { from: r.minute, to: r.endMinute } : null;
}

/** "9:30 am – 11:00 am", or "09:30 – 11:00". */
export const sessionRange = (from: number, to: number) => `${showTime(from)} – ${showTime(to)}`;

/** "1 h 30 min": how long a session is. */
export const sessionLength = (from: number, to: number) => duration(to - from);

/** Whether two sessions on the same day share some time (one ending as the next starts doesn't). */
export const sessionsOverlap = (a: { from: number; to: number }, b: { from: number; to: number }) => a.from < b.to && b.from < a.to;

// --- The days it falls on --------------------------------------------------------------------

type Timing = Pick<CalendarReminder, 'day' | 'repeat' | 'repeatDays' | 'untilDay'>;

/** A weekly reminder's weekdays: those chosen, or the first day's. */
export function weeklyDays(r: Pick<CalendarReminder, 'day' | 'repeatDays'>): number[] {
  return r.repeatDays.length > 0 ? r.repeatDays : [fromDayKey(r.day).getDay()];
}

const lastDateOf = (date: Date) => new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();

/** Whether a reminder falls on `day`. */
export function fallsOn(r: Timing, day: string): boolean {
  if (r.repeat === 'none') return day === r.day;
  if (day < r.day || (r.untilDay !== null && day > r.untilDay)) return false;
  const date = fromDayKey(day);
  if (r.repeat === 'daily') return true;
  if (r.repeat === 'weekly') return weeklyDays(r).includes(date.getDay());
  // Monthly: the same date, or the month's last day when it's shorter (the 31st → 30 April).
  return date.getDate() === Math.min(fromDayKey(r.day).getDate(), lastDateOf(date));
}

/** The days a reminder falls on from `from` to `to` (YYYY-MM-DD, both included), in order. */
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
  return occurrences(r, from, dayKey(addDays(fromDayKey(from), 366)))[0] ?? null;
}

const atMinute = (day: string, minute: number) => {
  const date = fromDayKey(day);
  date.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
  return date;
};

/** When the day's reminder starts: its time, or the start of the day for an all-day one. */
export function startsAt(r: Pick<CalendarReminder, 'minute'>, day: string): Date {
  return atMinute(day, r.minute ?? 0);
}

/**
 * When it reminds for `day`: `alertMinutes` before its time (all-day ones count from
 * ALL_DAY_ALERT_MINUTE). Whole days are counted on the calendar, so "1 day before" is the same
 * time of day even across a change of the clocks. Null when it doesn't remind.
 */
export function alertAt(r: Pick<CalendarReminder, 'minute' | 'alertMinutes'>, day: string): Date | null {
  if (r.alertMinutes === null) return null;
  const days = Math.floor(r.alertMinutes / DAY_MINUTES);
  const rest = r.alertMinutes % DAY_MINUTES;
  const base = atMinute(dayKey(addDays(fromDayKey(day), -days)), r.minute ?? ALL_DAY_ALERT_MINUTE);
  return new Date(base.getTime() - rest * 60_000);
}

export const isDoneOn = (r: Pick<CalendarReminder, 'doneDays'>, day: string) => r.doneDays.includes(day);

// --- Phone notifications ---------------------------------------------------------------------

/** How far ahead reminder notifications are planned; the rest come as the app is used. */
export const REMINDER_ALERT_DAYS = 14;
/** Most reminder notifications planned at once (iOS keeps the soonest 64 for an app, of every kind). */
export const MAX_REMINDER_ALERTS = 20;

const alertId = (r: CalendarReminder, day: string) => `${KINDS.calendarReminder.prefix}${r.id}-${day}`;

/** How a day reads from `now`: "Today 17:00", "Tomorrow", "Wed Dec 9 08:30"; a study session "Today 9:30 am – 11:00 am". */
export function whenWords(r: Pick<CalendarReminder, 'minute'> & Partial<Pick<CalendarReminder, 'kind' | 'endMinute'>>, day: string, now: Date): string {
  const label = dayLabel(day, dayKey(now));
  const span = r.kind && r.endMinute !== undefined ? sessionSpan({ kind: r.kind, minute: r.minute, endMinute: r.endMinute }) : null;
  if (span) return `${label} ${sessionRange(span.from, span.to)}`;
  return r.minute === null ? label : `${label} ${showTime(r.minute)}`;
}

/** "today", "tomorrow" or "in 5 days", from `now` to `day`. */
export function daysAway(day: string, now: Date): string {
  const days = daysBetween(now, fromDayKey(day));
  return days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
}

/**
 * What a study session's notification or banner says on `day`, shown at `at`: "It's time to study"
 * from its start (or a minute before), "Study session in 10 min" before it, "Study session tomorrow"
 * on an earlier day. The body says what and when: "Maths 9:30 am – 11:00 am".
 */
function studyWords(r: CalendarReminder, day: string, at: Date): { title: string; body: string } {
  const span = sessionSpan(r);
  const from = span?.from ?? r.minute ?? 0;
  const start = atMinute(day, from);
  const minutes = Math.round((start.getTime() - at.getTime()) / 60_000);
  const title =
    minutes <= 1
      ? 'It’s time to study'
      : day === dayKey(at)
        ? minutes <= 3 * 60
          ? `Study session in ${duration(minutes)}`
          : 'Study session today'
        : `Study session ${daysAway(day, at)}`;
  const what = [r.title, span ? sessionRange(span.from, span.to) : showTime(from)].filter(Boolean).join(' ');
  // What it opens, when it isn't just the session's own name ("Maths" opening the Maths deck).
  const about = r.link && r.link.title.trim().toLowerCase() !== r.title.trim().toLowerCase() ? r.link.title : '';
  return { title, body: [what, about, r.details.trim()].filter(Boolean).join(' · ') };
}

/** What a notification or banner says for the reminder on `day`, shown at `at`. */
export function reminderWords(r: CalendarReminder, day: string, at: Date): { title: string; body: string } {
  const about = r.link?.title ?? '';
  if (r.kind === 'study') return studyWords(r, day, at);
  if (r.kind === 'exam') {
    const time = r.minute === null ? '' : showTime(r.minute);
    return {
      title: `Exam ${daysAway(day, at)}: ${r.title}`,
      body: [time, about ? `Revise: ${about}` : daysBetween(at, fromDayKey(day)) <= 0 ? 'Good luck!' : 'Plan some revision before it.'].filter(Boolean).join(' · '),
    };
  }
  return { title: r.title, body: [whenWords(r, day, at), about, r.details.trim()].filter(Boolean).join(' · ') };
}

/**
 * The phone notifications to have: each day's reminder in the next REMINDER_ALERT_DAYS that isn't
 * done, at its alert time, and a snoozed one at its new time. The soonest first, at most
 * MAX_REMINDER_ALERTS. Tapping one opens what it's about.
 */
export function reminderAlerts(reminders: CalendarReminder[], now: Date): PhoneAlert[] {
  const today = dayKey(now);
  const until = now.getTime() + REMINDER_ALERT_DAYS * DAY_MS;
  // Alerts come up to a week before their day, so days that far beyond the window count too.
  const last = dayKey(addDays(now, REMINDER_ALERT_DAYS + MAX_LEAD_DAYS));
  const alerts: PhoneAlert[] = [];
  const add = (r: CalendarReminder, day: string, at: Date) => {
    if (at.getTime() <= now.getTime() || at.getTime() > until) return;
    alerts.push({ id: alertId(r, day), at, ...reminderWords(r, day, at), url: reminderUrl(r, day) });
  };
  for (const r of reminders) {
    if (r.alertMinutes === null) continue;
    for (const day of occurrences(r, today, last)) {
      if (isDoneOn(r, day) || r.snooze?.day === day) continue;
      add(r, day, alertAt(r, day)!);
    }
    // Put off from the banner: the same day's reminder, at its new time.
    if (r.snooze && !isDoneOn(r, r.snooze.day)) add(r, r.snooze.day, new Date(r.snooze.at));
  }
  return alerts.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, MAX_REMINDER_ALERTS);
}

// --- While the app is open -------------------------------------------------------------------

/** How long a reminder waits in the app after its time, unless it's done, snoozed or closed. A study session waits until it ends. */
export const RING_HOURS = 12;

/** A day's reminder whose time has come. */
export type Ringing = { reminder: CalendarReminder; day: string; at: Date };

/** Changes when the same reminder should ring again: another day, or snoozed to a new time. */
export const ringKey = (x: Ringing) => `${x.reminder.id}@${x.day}@${x.at.getTime()}`;

/** When each day's reminder near `now` rings: its alert time, or the time it was snoozed to. */
function ringTimes(reminders: CalendarReminder[], now: Date): Ringing[] {
  const from = dayKey(addDays(now, -1));
  const to = dayKey(addDays(now, MAX_LEAD_DAYS + 1));
  const out: Ringing[] = [];
  for (const r of reminders) {
    if (r.alertMinutes === null) continue;
    const days = occurrences(r, from, to);
    if (r.snooze && !days.includes(r.snooze.day)) days.push(r.snooze.day);
    for (const day of days) {
      if (isDoneOn(r, day)) continue;
      const at = r.snooze?.day === day ? new Date(r.snooze.at) : alertAt(r, day)!;
      if (Number.isFinite(at.getTime())) out.push({ reminder: r, day, at });
    }
  }
  return out;
}

/** When a study session on `day` ends; null for anything else. */
export function sessionEndsAt(r: CalendarReminder, day: string): Date | null {
  const span = sessionSpan(r);
  return span ? atMinute(day, span.to) : null;
}

/**
 * The reminders whose time has come in the last RING_HOURS and that aren't done: the oldest first.
 * A study session that has ended is over, so it no longer waits.
 */
export function ringingNow(reminders: CalendarReminder[], now: Date): Ringing[] {
  const since = now.getTime() - RING_HOURS * 60 * 60 * 1000;
  return ringTimes(reminders, now)
    .filter((x) => x.at.getTime() <= now.getTime() && x.at.getTime() > since)
    .filter((x) => {
      const ends = sessionEndsAt(x.reminder, x.day);
      return ends === null || ends.getTime() > now.getTime();
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** The next time a reminder rings after `now`, within a week; null if none does. */
export function nextRing(reminders: CalendarReminder[], now: Date): Date | null {
  const times = ringTimes(reminders, now)
    .map((x) => x.at.getTime())
    .filter((t) => t > now.getTime());
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

// --- Exams -----------------------------------------------------------------------------------

/** Days before an exam that revision can be planned on. */
export const REVISION_OFFSETS = [14, 7, 3, 2, 1] as const;
export const DEFAULT_REVISION_OFFSETS: number[] = [7, 3, 1];
/** When revision days are, unless another time is picked (as for AI apps: backend/src/mcp/reminders.ts). */
export const DEFAULT_REVISION_MINUTE = 17 * 60;

/** The revision days before an exam on `examDay`, `offsets` days before it, from today on, soonest first. */
export function revisionDays(examDay: string, offsets: readonly number[], today: string): string[] {
  const exam = fromDayKey(examDay);
  return [...new Set(offsets.map((n) => dayKey(addDays(exam, -n))))].filter((d) => d >= today && d < examDay).sort();
}

/** A revision day's title, from its exam's. */
export const revisionTitle = (examTitle: string) => `Revise for ${examTitle}`;

// --- Words -----------------------------------------------------------------------------------

/** Weekdays from Monday, as the app's weekday pickers show them. */
const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** "Every day", "Every weekday", "Every Mon, Thu", "Every month on the 5th", or "" for once; with "until Dec 20". */
export function repeatWords(r: Timing): string {
  let words = '';
  if (r.repeat === 'daily') words = 'Every day';
  else if (r.repeat === 'monthly') words = `Every month on the ${ordinal(fromDayKey(r.day).getDate())}`;
  else if (r.repeat === 'weekly') {
    const days = weeklyDays(r);
    words =
      days.length === 7
        ? 'Every day'
        : days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))
          ? 'Every weekday'
          : `Every ${MONDAY_FIRST.filter((d) => days.includes(d))
              .map((d) => WEEKDAYS[d])
              .join(', ')}`;
  }
  if (words && r.untilDay) words += ` until ${shortDate(fromDayKey(r.untilDay))}`;
  return words;
}

export type AlertOption = { minutes: number | null; label: string };

/** Reminder times offered for a reminder at a time of day. */
export const TIMED_ALERTS: AlertOption[] = [
  { minutes: 0, label: 'At the time' },
  { minutes: 10, label: '10 min before' },
  { minutes: 30, label: '30 min before' },
  { minutes: 60, label: '1 hour before' },
  { minutes: DAY_MINUTES, label: '1 day before' },
  { minutes: null, label: 'No reminder' },
];

/** Reminder times offered for an all-day reminder or exam. */
export const ALL_DAY_ALERTS: AlertOption[] = [
  {
    minutes: 0,
    // Read each time: the time format can change.
    get label() {
      return `On the day, ${showTime(ALL_DAY_ALERT_MINUTE)}`;
    },
  },
  { minutes: DAY_MINUTES, label: '1 day before' },
  { minutes: 2 * DAY_MINUTES, label: '2 days before' },
  { minutes: 7 * DAY_MINUTES, label: '1 week before' },
  { minutes: null, label: 'No reminder' },
];

/** Reminder times offered for a study session. */
export const STUDY_ALERTS: AlertOption[] = [
  { minutes: 0, label: 'At the start' },
  { minutes: 5, label: '5 min before' },
  { minutes: 10, label: '10 min before' },
  { minutes: 15, label: '15 min before' },
  { minutes: 30, label: '30 min before' },
  { minutes: null, label: 'No reminder' },
];

/** The reminder times offered for a reminder like `r`. */
export function alertOptions(r: Pick<CalendarReminder, 'minute'> & Partial<Pick<CalendarReminder, 'kind'>>): AlertOption[] {
  if (r.kind === 'study') return STUDY_ALERTS;
  return r.minute === null ? ALL_DAY_ALERTS : TIMED_ALERTS;
}

/** How it reminds, in words: "At the time", "1 day before", "No reminder"… */
export function alertWords(r: Pick<CalendarReminder, 'minute' | 'alertMinutes'> & Partial<Pick<CalendarReminder, 'kind'>>): string {
  const options = alertOptions(r);
  const known = options.find((o) => o.minutes === r.alertMinutes);
  if (known) return known.label;
  const m = r.alertMinutes ?? 0;
  if (m % DAY_MINUTES === 0) return `${m / DAY_MINUTES} days before`;
  return m % 60 === 0 ? `${m / 60} hours before` : `${m} min before`;
}

/** The reminder time a new one starts with: at its time (on the day), or the day before for an exam. */
export const defaultAlert = (kind: ReminderKind): number => (kind === 'exam' ? DAY_MINUTES : 0);

/** What's wrong with a draft before it can be saved; null when it's fine. */
export function draftProblem(d: ReminderDraft): string | null {
  if (!d.title.trim()) return d.kind === 'exam' ? 'Give the exam a name.' : d.kind === 'study' ? 'Say what you’ll study.' : 'Say what to be reminded of.';
  if (!isDayKey(d.day)) return 'Pick a day.';
  if (d.minute !== null && (d.minute < 0 || d.minute >= DAY_MINUTES)) return 'Pick a time in the day.';
  if (d.kind === 'study') {
    if (d.minute === null) return 'Pick when the session starts.';
    if (d.endMinute === null || d.endMinute <= d.minute || d.endMinute > DAY_MINUTES) return 'The session has to end after it starts, on the same day.';
  }
  if (d.link && LINKS[d.link.kind].needsId && !d.link.id) return 'Pick what it opens.';
  if (d.repeat !== 'none' && d.untilDay !== null && d.untilDay < d.day) return 'It has to end after it starts.';
  return null;
}

// --- Reading saved values --------------------------------------------------------------------

export const isDayKey = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dayKey(fromDayKey(value)) === value;

/** Weekdays (0–6), each once, in order. */
export function tidyWeekdays(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [0, 1, 2, 3, 4, 5, 6].filter((d) => value.includes(d));
}

/** Days (YYYY-MM-DD), each once, in order. */
export function tidyDays(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(isDayKey))].sort();
}

export function tidySnooze(value: unknown): CalendarReminder['snooze'] {
  if (!value || typeof value !== 'object') return null;
  const { day, at } = value as { day?: unknown; at?: unknown };
  return isDayKey(day) && typeof at === 'string' && Number.isFinite(Date.parse(at)) ? { day, at } : null;
}

/** Ticked-off days kept: those still to come and the last few months, so the list stays small. */
export const DONE_DAYS_KEPT = 120;

/** `days` with `day` ticked or unticked, forgetting those long past. */
export function withDoneDay(days: string[], day: string, done: boolean, today: string): string[] {
  const since = dayKey(addDays(fromDayKey(today), -DONE_DAYS_KEPT));
  const next = new Set(days.filter((d) => d >= since));
  if (done) next.add(day);
  else next.delete(day);
  return [...next].sort();
}

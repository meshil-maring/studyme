// Planning the Calendar with AI (app/calendar/plan.tsx): the student says in their own words what
// to be reminded of, and StudyMe AI turns it into reminders and exams to check and add (the
// plan_reminders action, backend/src/ai/reminder-actions.ts). Or they ask ChatGPT or Claude, which
// add them through the StudyMeAI connector (backend/src/mcp/reminders.ts): this builds that prompt.
import { DEFAULT_REVISION_MINUTE, revisionDays, type LinkKind, type ReminderDraft } from './calendar-reminders';
import { fromDayKey, shortDate } from './dates';
import { showTime } from './path-view';

/** A reminder StudyMe AI planned, as the app adds it, with an exam's revision days. */
export type PlannedReminder = Omit<ReminderDraft, 'endMinute'> & {
  /** A study session's end; the planner plans reminders and exams, so it's left out. */
  endMinute?: number | null;
  /** Exams: days before it to plan revision on, e.g. [7, 3, 1]. */
  revisionDaysBefore: number[];
  /** Exams: when the revision reminders are; null = DEFAULT_REVISION_MINUTE. */
  revisionMinute: number | null;
};

/** What a reminder can open, as the planner is told about it (by name; it answers with a number). */
export type ReminderTarget = { kind: Exclude<LinkKind, 'due' | 'memories'>; id: string; title: string };

/** Requests to tap, so the student sees what a good one looks like (for StudyMe AI, ChatGPT and Claude). */
export const REMINDER_PROMPT_EXAMPLES: { chip: string; request: string }[] = [
  {
    chip: 'Exam with revision',
    request: 'My chemistry exam is on Friday in three weeks at 9:00. Plan revision 7, 3 and 1 days before it at 17:00.',
  },
  {
    chip: 'Study every weekday',
    request: 'Remind me to study my Biology deck every weekday at 17:00 until the end of next month.',
  },
  {
    chip: 'Due flashcards nightly',
    request: 'Every evening at 20:30, remind me to revise my due flashcards.',
  },
  {
    chip: 'Before class',
    request: 'Tomorrow at 7:30, remind me to read my Photosynthesis note before class.',
  },
  {
    chip: 'Memories on Sundays',
    request: 'Every Sunday at 10:00, remind me to answer my Memories questions.',
  },
];

/** The phone's time zone, e.g. "Asia/Kolkata", so an AI app puts reminders at the student's times; null if unknown. */
export function phoneTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** What to ask ChatGPT or Claude, so the reminders land on this student's Calendar. */
export function calendarPrompt(request: string, timeZone: string | null): string {
  const what = request.trim() || '[what to remind you of]';
  const zone = timeZone ? ` My time zone is ${timeZone}.` : '';
  return (
    `Using StudyMeAI, put this on my StudyMe calendar: ${what}${/[.!?]$/.test(what) ? '' : '.'}${zone} ` +
    'If a reminder is about one of my decks, notes or learning paths, make it open that. Then tell me what you added.'
  );
}

/** The draft the app saves for a planned reminder. */
export function plannedDraft(p: PlannedReminder): ReminderDraft {
  return {
    kind: p.kind,
    title: p.title,
    details: p.details,
    day: p.day,
    minute: p.minute,
    // The planner (backend/src/ai/reminder-actions.ts) plans reminders and exams, which have no end.
    endMinute: p.endMinute ?? null,
    repeat: p.repeat,
    repeatDays: p.repeatDays,
    untilDay: p.untilDay,
    alertMinutes: p.alertMinutes,
    link: p.link,
  };
}

/** An exam's revision days that are still to come, and their time. */
export function plannedRevision(p: PlannedReminder, today: string): { days: string[]; minute: number } {
  if (p.kind !== 'exam' || p.revisionDaysBefore.length === 0) return { days: [], minute: DEFAULT_REVISION_MINUTE };
  return { days: revisionDays(p.day, p.revisionDaysBefore, today), minute: p.revisionMinute ?? DEFAULT_REVISION_MINUTE };
}

/** "Revise on Dec 11, Dec 15 and Dec 17 at 17:00", or "" when there are none. */
export function revisionWords(days: string[], minute: number): string {
  if (days.length === 0) return '';
  const dates = days.map((d) => shortDate(fromDayKey(d)));
  const list = dates.length === 1 ? dates[0] : `${dates.slice(0, -1).join(', ')} and ${dates.at(-1)}`;
  return `Revise on ${list} at ${showTime(minute)}`;
}

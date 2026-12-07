import { z } from 'zod';

import { isDayKey, MAX_ALERT_MINUTES, MAX_REVISION_DAYS_BEFORE, defaultAlert, REPEATS, type Repeat } from '../mcp/reminders.ts';
import { addDays, dayKey, fromDayKey, WEEKDAY_NAMES } from '../paths/dates.ts';
import { readJson, words, type Action } from './actions.ts';

// AI for the Calendar (the app's app/calendar/plan.tsx): the student says in their own words what
// to be reminded of, and the AI turns it into reminders and exams. Like every action it only writes
// them; the app shows them to the student, who adds the ones they want (saved on the device, then
// synced). ChatGPT and Claude add reminders themselves, through the MCP tools (src/mcp/reminders.ts).

/** Most reminders made from one request. */
export const MAX_PLANNED = 20;
/** Days listed for the model with their weekdays, so "next Friday" lands on the right date. */
const DAYS_SHOWN = 28;

/** What the student can link a reminder to (the app sends their names and ids; the model sees numbers). */
const THING_KINDS = ['deck', 'note', 'folder', 'quiz', 'path'] as const;
type ThingKind = (typeof THING_KINDS)[number];
const THING_WORDS: Record<ThingKind, string> = { deck: 'deck', note: 'note', folder: 'folder', quiz: 'quiz', path: 'learning path' };

type LinkKind = ThingKind | 'due' | 'memories';

/** A reminder as the app adds it (its ReminderDraft), with an exam's revision days. */
export type PlannedReminder = {
  kind: 'reminder' | 'exam';
  title: string;
  details: string;
  day: string;
  /** Minutes after midnight; null = all day. */
  minute: number | null;
  repeat: Repeat;
  repeatDays: number[];
  untilDay: string | null;
  /** Minutes before its time that it reminds; null = it doesn't. */
  alertMinutes: number | null;
  link: { kind: LinkKind; id: string | null; title: string } | null;
  /** Exams: days before it to plan revision on, e.g. [7, 3, 1]. */
  revisionDaysBefore: number[];
  /** Exams: when the revision reminders are; null = the app's default. */
  revisionMinute: number | null;
};

type PlanInput = {
  request: string;
  today: string;
  now?: number;
  day?: string;
  things: { kind: ThingKind; id: string; title: string }[];
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const clockOf = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const shift = (day: string, n: number) => dayKey(addDays(fromDayKey(day), n));

/** "17:30" → 1050; anything else → null. */
export function minuteOf(value: unknown): number | null {
  const m = typeof value === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(value.trim()) : null;
  if (!m) return null;
  const [h, min] = [Number(m[1]), Number(m[2])];
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/** Weekdays from names ("monday", "Mon") or numbers (0 = Sunday), each once, in order. */
function weekdaysOf(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const days = value.map((v) => {
    if (typeof v === 'number') return v;
    const name = text(v, 20).toLowerCase();
    return name.length >= 3 ? WEEKDAY_NAMES.findIndex((w) => w.toLowerCase().startsWith(name.slice(0, 3))) : -1;
  });
  return [0, 1, 2, 3, 4, 5, 6].filter((d) => days.includes(d));
}

function wholeNumber(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number.parseFloat(v) : Number.NaN;
  return Number.isFinite(n) ? Math.round(n) : null;
}

/**
 * One reminder from the model's answer, made safe; null when it can't be used (no title, no day, or
 * a one-off that has passed).
 */
export function checkPlanned(raw: unknown, input: PlanInput): PlannedReminder | null {
  if (!isObject(raw)) return null;
  const kind = raw.kind === 'exam' ? 'exam' : 'reminder';
  const title = text(raw.title, 200);
  const day = text(raw.date, 10);
  if (!title || !isDayKey(day)) return null;
  const repeat: Repeat = kind === 'exam' ? 'none' : REPEATS.includes(raw.repeat as Repeat) ? (raw.repeat as Repeat) : 'none';
  if (repeat === 'none' && day < input.today) return null;
  const until = text(raw.until, 10);
  const untilDay = repeat !== 'none' && isDayKey(until) && until >= day ? until : null;
  if (untilDay !== null && untilDay < input.today) return null;

  const minutesBefore = wholeNumber(raw.remind_minutes_before);
  const alertMinutes =
    raw.no_notification === true
      ? null
      : minutesBefore !== null && minutesBefore >= 0 && minutesBefore <= MAX_ALERT_MINUTES
        ? minutesBefore
        : defaultAlert(kind);

  let link: PlannedReminder['link'] = null;
  if (isObject(raw.opens)) {
    const ref = wholeNumber(raw.opens.ref);
    const thing = ref !== null ? input.things[ref - 1] : undefined;
    if (thing) link = { kind: thing.kind, id: thing.id, title: thing.title };
    else if (raw.opens.kind === 'due_flashcards') link = { kind: 'due', id: null, title: '' };
    else if (raw.opens.kind === 'memories') link = { kind: 'memories', id: null, title: '' };
  }

  const offsets =
    kind === 'exam' && Array.isArray(raw.revision_days_before)
      ? [...new Set(raw.revision_days_before.map(wholeNumber).filter((n): n is number => n !== null && n >= 1 && n <= MAX_REVISION_DAYS_BEFORE))]
          .sort((a, b) => b - a)
          .slice(0, 6)
      : [];

  return {
    kind,
    title,
    details: text(raw.details, 2000),
    day,
    minute: minuteOf(raw.time),
    repeat,
    repeatDays: repeat === 'weekly' ? weekdaysOf(raw.weekdays) : [],
    untilDay,
    alertMinutes,
    link,
    revisionDaysBefore: offsets,
    revisionMinute: offsets.length ? minuteOf(raw.revision_time) : null,
  };
}

const planAnswer = z.object({ reminders: z.array(z.unknown()).default([]), message: z.string().default('') });

/** The days ahead, with their weekdays: "Mon 2026-12-07 (today)". */
function dayTable(today: string): string {
  return Array.from({ length: DAYS_SHOWN }, (_, i) => {
    const day = shift(today, i);
    return `${WEEKDAY_NAMES[fromDayKey(day).getDay()].slice(0, 3)} ${day}${i === 0 ? ' (today)' : i === 1 ? ' (tomorrow)' : ''}`;
  }).join('\n');
}

const planReminders: Action<PlanInput> = {
  tier: 'fast',
  json: true,
  input: z.object({
    request: words(1000),
    /** The phone's date, YYYY-MM-DD: reminders are in the student's local days and times. */
    today: z.iso.date(),
    /** The phone's time, in minutes after midnight. */
    now: z.number().int().min(0).max(24 * 60 - 1).optional(),
    /** The day open on the Calendar, for "an exam at 9" with no day said. */
    day: z.iso.date().optional(),
    things: z
      .array(z.object({ kind: z.enum(THING_KINDS), id: z.string().min(1).max(200), title: z.string().trim().max(200) }))
      .max(400)
      .default([]),
  }),
  maxTokens: () => 6000,
  messages: (i) => [
    {
      role: 'system',
      content:
        'You are the planner inside StudyMeAI, a study app with a calendar. You turn what a student asks for into ' +
        'reminders and exams on their calendar. Each reminder is on a day (YYYY-MM-DD), at a time ("HH:MM", 24-hour) or ' +
        'all day (time null), and can repeat. Use the list of days you are given to work out dates: "next Friday", ' +
        '"in two weeks", "every weekday". Never put a one-off reminder on a day that has passed.\n\n' +
        'Rules:\n' +
        '- One reminder for each thing to remember. A repeating one is ONE reminder with repeat "daily", "weekly" (with ' +
        'weekdays, e.g. ["monday","thursday"]; every weekday = monday to friday) or "monthly", and until (the last day) ' +
        'when the student gives an end.\n' +
        '- An exam or test is kind "exam", on its day, never repeating; its time if the student gives one, else all day. ' +
        'When the student wants to prepare or revise for it, add revision_days_before (e.g. [7, 3, 1]) and ' +
        'revision_time (default "17:00"); otherwise leave them out.\n' +
        '- Titles are short and say what to do, e.g. "Study Biology", "Revise chapter 3", "Chemistry exam", in the ' +
        "student's language. Put anything else they said in details.\n" +
        '- opens: what tapping the reminder opens. When it is about one of the student\'s things listed below, ' +
        '{"ref": <its number>}; for revising the flashcards that are due, {"kind": "due_flashcards"}; for the Memories ' +
        'questions, {"kind": "memories"}; otherwise null. Only use a number from the list.\n' +
        '- remind_minutes_before: only when the student says when to be reminded (30 = half an hour before, 1440 = a ' +
        'day before); otherwise null. no_notification: true only when they ask not to be notified.\n' +
        `- At most ${MAX_PLANNED} reminders. If the request is not about reminders, or something you need is missing ` +
        '(like the day of an exam), make none and ask for it in message.\n' +
        '- message: one or two short sentences to the student about what you planned, or what you need to know.\n\n' +
        'Answer with JSON only: {"reminders": [{"kind": "reminder" | "exam", "title": "...", "details": "...", ' +
        '"date": "YYYY-MM-DD", "time": "HH:MM" | null, "repeat": "none" | "daily" | "weekly" | "monthly", ' +
        '"weekdays": [], "until": "YYYY-MM-DD" | null, "remind_minutes_before": null, "no_notification": false, ' +
        '"opens": null, "revision_days_before": [], "revision_time": null}], "message": "..."}',
    },
    {
      role: 'user',
      content:
        `Days (the student's calendar):\n${dayTable(i.today)}\n` +
        (i.now !== undefined ? `\nThe time now: ${clockOf(i.now)}.` : '') +
        (i.day && i.day !== i.today ? `\nThe student has ${i.day} open on the calendar: use it when they don't name a day.` : '') +
        (i.things.length
          ? `\n\nThe student's things:\n${i.things.map((t, n) => `[${n + 1}] ${THING_WORDS[t.kind]}: ${t.title || 'Untitled'}`).join('\n')}`
          : "\n\nThe student's things: none yet.") +
        `\n\nWhat the student asked for:\n"""\n${i.request}\n"""`,
    },
  ],
  parse: (answer, i) => {
    const result = readJson(answer, planAnswer);
    const reminders = result.reminders
      .slice(0, MAX_PLANNED * 2)
      .map((r) => checkPlanned(r, i))
      .filter((r): r is PlannedReminder => r !== null)
      .slice(0, MAX_PLANNED);
    const dropped = Math.min(result.reminders.length, MAX_PLANNED * 2) - reminders.length;
    return { reminders, message: result.message.trim().slice(0, 500), dropped: Math.max(0, dropped) };
  },
};

export const REMINDER_ACTIONS = {
  plan_reminders: planReminders,
} as Record<string, Action<unknown>>;

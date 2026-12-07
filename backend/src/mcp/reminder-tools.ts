import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import type { Db } from '../db/client.ts';
import type { Links } from '../paths/service.ts';
import {
  addReminders,
  DEFAULT_REVISION_MINUTE,
  deleteReminders,
  kindOfName,
  listReminders,
  MAX_ALERT_MINUTES,
  MAX_RANGE_DAYS,
  MAX_REVISION_DAYS_BEFORE,
  OPENS,
  REPEATS,
  updateReminders,
  type OpensInput,
} from './reminders.ts';

// The Calendar's reminders, exams and study sessions, for ChatGPT and Claude. The handlers only check and convert
// what the AI app sent; the work is in reminders.ts. The student comes from the access token.

export const REMINDER_TOOL_NAMES = ['list_reminders', 'add_reminders', 'update_reminders', 'delete_reminders'] as const;

/** Tools that only read: not counted against the write rate limit. */
export const REMINDER_READ_TOOLS = new Set<string>(['list_reminders']);

type Caller = { userId: string; appName: string };
type Run = (work: () => Promise<unknown>) => Promise<CallToolResult>;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const ADDS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
/** Overwrites what is there, so AI apps may ask the user first. */
const CHANGES = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
const REMOVES = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const HHMM = /^(?:[01]?\d|2[0-3]):[0-5]\d$/;
const minuteOf = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};

/** An end time can be the end of the day too. */
const END_HHMM = /^(?:(?:[01]?\d|2[0-3]):[0-5]\d|24:00)$/;

const date = z.iso.date();
const time = z.string().regex(HHMM, 'A time like "17:30" (24-hour).');
const endTime = z
  .string()
  .regex(END_HHMM, 'A time like "11:00" (24-hour), or "24:00" for midnight.')
  .describe('Study sessions only: when it ends, 24-hour, after `time`, e.g. "11:00" for a session from "09:30".');
const timeZone = z
  .string()
  .max(80)
  .optional()
  .describe('The student\'s IANA time zone, e.g. "Asia/Kolkata", so "today" is theirs. Remembered for next time.');

const opens = z
  .object({
    kind: z
      .enum(OPENS)
      .describe(
        'What tapping the reminder opens: one of the student\'s "deck" (starts studying it), "note", "folder" (of notes), ' +
          '"quiz" or "learning_path"; or "due_flashcards" (revise the cards due) or "memories" (answer the Memories questions due), which need no id.',
      ),
    id: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Its id: from list_decks, list_notes, list_folders, or get_user_learning_preferences for learning paths.'),
    name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe('Or its name, e.g. "Biology" (a folder can be a path, e.g. "Class 10 / Physics"), when you have no id. Quizzes are found by name.'),
  })
  .describe('What the reminder opens, e.g. the deck to study. Leave out for a plain reminder.');

const remindBefore = z
  .number()
  .int()
  .min(0)
  .max(MAX_ALERT_MINUTES)
  .nullable()
  .describe(
    'When the phone reminds, in minutes before the time: 0 = at the time, 10, 30, 60 = an hour before, 1440 = a day ' +
      'before, up to 10080 (a week). For an all-day one it counts from 09:00 on the day (0 = 09:00 that day, 1440 = ' +
      '09:00 the day before). null = no notification. Default: at the time, or a day before for an exam.',
  );

const revisionDaysBefore = z
  .array(z.number().int().min(1).max(MAX_REVISION_DAYS_BEFORE))
  .max(10)
  .describe(
    `Exams only: plan a "Revise for <exam>" reminder this many days before it, e.g. [7, 3, 1] (the app offers 14, 7, 3, 2 ` +
      'and 1). Each opens what the exam opens. Days that have passed are skipped.',
  );
const revisionTime = time.describe(`Exams only: the time of the revision reminders, e.g. "17:00" (default ${DEFAULT_REVISION_MINUTE / 60}:00).`);

const newReminder = z.object({
  kind: z
    .enum(['reminder', 'exam', 'study_session'])
    .default('reminder')
    .describe(
      '"study_session" for a time to study a subject, from `time` to `end_time` (the phone says "It\'s time to study" ' +
        'with the subject and times); "exam" for an exam or test (shown with a countdown, and can plan revision days); ' +
        'otherwise "reminder".',
    ),
  title: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe(
      'What to do, short, e.g. "Study Biology" or "Revise chapter 3"; for an exam its name, e.g. "Chemistry exam"; for ' +
        'a study session the subject, e.g. "Maths".',
    ),
  details: z.string().trim().max(2000).optional().describe('Anything else to remember, e.g. "Chapters 3 to 5, bring a calculator".'),
  date: date.describe("The day, YYYY-MM-DD, on the student's calendar; for a repeating reminder, the first day."),
  time: time
    .optional()
    .describe('The local time, 24-hour, e.g. "17:30" (a study session\'s start). Leave out for all day; a study session needs it.'),
  end_time: endTime.optional(),
  repeat: z
    .enum(REPEATS)
    .default('none')
    .describe('"daily", "weekly" (on `weekdays`), "monthly" (the same date each month) or "none" for once. Exams are once.'),
  weekdays: z
    .array(z.enum(WEEKDAYS))
    .max(7)
    .optional()
    .describe('For "weekly": the days, e.g. ["monday", "wednesday", "friday"]. Default: the weekday of `date`.'),
  until: date.optional().describe('For a repeating reminder: the last day, YYYY-MM-DD. Leave out to repeat for good.'),
  remind_minutes_before: remindBefore.optional(),
  opens: opens.optional(),
  revision_days_before: revisionDaysBefore.optional(),
  revision_time: revisionTime.optional(),
});

const change = z.object({
  reminder_id: z.string().min(1).max(200).describe('From list_reminders or add_reminders.'),
  title: z.string().trim().min(1).max(200).optional(),
  details: z.string().trim().max(2000).optional().describe('"" clears it.'),
  date: date.optional().describe('A new day, YYYY-MM-DD (for a repeating one, the first day).'),
  time: time
    .nullable()
    .optional()
    .describe('A new time, e.g. "18:00"; null makes it all day. A study session moved without end_time keeps its length.'),
  end_time: endTime.optional(),
  repeat: z.enum(REPEATS).optional(),
  weekdays: z.array(z.enum(WEEKDAYS)).max(7).optional().describe('For "weekly": the days ([] = the weekday of its date).'),
  until: date.nullable().optional().describe('For a repeating one: the last day; null repeats it for good.'),
  remind_minutes_before: remindBefore.optional(),
  opens: opens.nullable().optional().describe('What it opens; null for nothing.'),
  revision_days_before: revisionDaysBefore
    .optional()
    .describe(
      'Exams only: plan its revision days again, this many days before it, e.g. [7, 3, 1] (do it when the exam moves). ' +
        'Its revision days still to come and not yet done are replaced; [] removes them.',
    ),
  revision_time: revisionTime.optional(),
  done_on: z
    .array(date)
    .max(31)
    .optional()
    .describe('Days to tick off as done, YYYY-MM-DD, e.g. today when the student says they did it. Days it falls on only.'),
  not_done_on: z.array(date).max(31).optional().describe('Days to un-tick.'),
});

const weekdayNumbers = (days: (typeof WEEKDAYS)[number][] | undefined) => days?.map((d) => WEEKDAYS.indexOf(d));
const toOpens = (o: z.infer<typeof opens>): OpensInput => ({ kind: o.kind, id: o.id, name: o.name });

export function registerReminderTools(server: McpServer, db: Db, caller: Caller, links: Links, run: Run) {
  const { userId, appName } = caller;

  server.registerTool(
    'list_reminders',
    {
      title: 'Read the calendar reminders',
      description:
        "The student's reminders, exams and study sessions on the StudyMe Calendar, with ids for update_reminders and " +
        'delete_reminders. Each has its date, time (null = all day; a study session also has endTime), how it repeats, when the phone reminds (remindMinutesBefore), what ' +
        'it opens, and `next`: the next day it falls on. Revision days planned for an exam have revisionFor (the exam\'s ' +
        `id). Without from/to: those still to come. With from/to (up to ${MAX_RANGE_DAYS} days): those on the days between, with ` +
        '`days`. Also gives the student\'s `today`. Learning path sessions are not here (see get_learning_progress).',
      inputSchema: {
        from: date.optional().describe('First day, YYYY-MM-DD (default today).'),
        to: date.optional().describe('Last day, YYYY-MM-DD (default 30 days after from).'),
        include_past: z.boolean().optional().describe('Without from/to: every reminder, past ones too.'),
        time_zone: timeZone,
      },
      annotations: READ_ONLY,
    },
    ({ from, to, include_past, time_zone }) =>
      run(() => listReminders(db, userId, { from, to, includePast: include_past, timeZone: time_zone }, links)),
  );

  server.registerTool(
    'add_reminders',
    {
      title: 'Add calendar reminders',
      description:
        'Puts reminders, exams and study sessions on the student\'s StudyMe Calendar (up to 20 at once): the phone notifies them at the ' +
        'time, even with the app closed, and the reminder opens what it is about (e.g. starts studying a deck). Use it ' +
        'when the student asks to be reminded, to plan study times, or tells you about an exam or test. Dates and ' +
        'times are the student\'s local ones: pass time_zone the first time, and ask for the day or time when they ' +
        'did not say. An exam with revision_days_before also gets "Revise for <exam>" reminders before it. The same ' +
        'reminder sent twice is not added twice. When the student plans when to study ("Maths 9:30 to 11, then ' +
        'Physics"), add a study_session for each, with time and end_time. Tell the student what was added and give ' +
        'them the link it returns.',
      inputSchema: {
        reminders: z.array(newReminder).min(1).max(20),
        time_zone: timeZone,
      },
      annotations: ADDS,
    },
    ({ reminders, time_zone }) =>
      run(() =>
        addReminders(
          db,
          userId,
          reminders.map((r) => ({
            kind: kindOfName(r.kind),
            title: r.title,
            details: r.details,
            day: r.date,
            minute: r.time ? minuteOf(r.time) : null,
            endMinute: r.end_time ? minuteOf(r.end_time) : null,
            repeat: r.repeat,
            repeatDays: weekdayNumbers(r.weekdays),
            untilDay: r.until ?? null,
            alertMinutes: r.remind_minutes_before,
            opens: r.opens ? toOpens(r.opens) : undefined,
            revisionDaysBefore: r.revision_days_before,
            revisionMinute: r.revision_time ? minuteOf(r.revision_time) : undefined,
          })),
          appName,
          time_zone,
          links,
        ),
      ),
  );

  server.registerTool(
    'update_reminders',
    {
      title: 'Change calendar reminders',
      description:
        'Changes reminders, exams or study sessions when the student asks (up to 50 at once): move them to another day or time, ' +
        'change how they repeat, when they remind or what they open, rename them, tick days off as done, or plan an ' +
        "exam's revision days again. Only the fields you pass change. Read list_reminders first for the ids. When an " +
        'exam moves, pass revision_days_before too, or its revision days stay where they were.',
      inputSchema: {
        reminders: z.array(change).min(1).max(50),
        time_zone: timeZone,
      },
      annotations: CHANGES,
    },
    ({ reminders, time_zone }) =>
      run(() =>
        updateReminders(
          db,
          userId,
          reminders.map((c) => ({
            id: c.reminder_id,
            title: c.title,
            details: c.details,
            day: c.date,
            minute: c.time === undefined ? undefined : c.time === null ? null : minuteOf(c.time),
            endMinute: c.end_time === undefined ? undefined : minuteOf(c.end_time),
            repeat: c.repeat,
            repeatDays: weekdayNumbers(c.weekdays),
            untilDay: c.until,
            alertMinutes: c.remind_minutes_before,
            opens: c.opens === undefined ? undefined : c.opens === null ? null : toOpens(c.opens),
            revisionDaysBefore: c.revision_days_before,
            revisionMinute: c.revision_time ? minuteOf(c.revision_time) : undefined,
            doneOn: c.done_on,
            notDoneOn: c.not_done_on,
          })),
          appName,
          time_zone,
          links,
        ),
      ),
  );

  server.registerTool(
    'delete_reminders',
    {
      title: 'Delete calendar reminders',
      description:
        'Deletes reminders, exams or study sessions (a repeating one from every day it repeats on). Deleting an exam deletes its ' +
        'revision days too. Only when the student clearly asks for it: it is removed from all their devices on the ' +
        'next sync and cannot be undone.',
      inputSchema: { reminder_ids: z.array(z.string().min(1)).min(1).max(50).describe('From list_reminders.') },
      annotations: REMOVES,
    },
    ({ reminder_ids }) => run(() => deleteReminders(db, userId, reminder_ids)),
  );
}

import { addDays, clock, dayKey, fromDayKey, WEEKDAY_NAMES } from './dates.ts';
import { studyItems, type Availability, type PathNode, type PathSession, type SessionKind } from './model.ts';
import { sessionRow, type NewSession, type RowData } from './rows.ts';
import { findOverlaps, pastPlanned, remainingWork, schedule, type Busy, type Placed } from './schedule.ts';
import { skippedSessions } from './skip.ts';

// A path's study calendar, made the way the app makes it (mobile/src/data/path-calendar.ts
// planCalendar): planned sessions whose time has passed are marked missed (kept as history), the
// planned sessions still to come are made again from what is left to do, and sessions that are
// done, missed, skipped, under way or moved by the student are never touched. New sessions keep
// clear of the student's other active paths and of each other, with the student's break between.

/** Minutes of a path's sessions on each day (kept ones count against the daily time). */
export function dayLoad(sessions: PathSession[]): Map<string, number> {
  const load = new Map<string, number>();
  for (const s of sessions) if (s.status === 'planned' || s.status === 'done') load.set(s.day, (load.get(s.day) ?? 0) + s.minutes);
  return load;
}

export type CalendarPlan = {
  /** Rows to save: sessions marked missed, sessions removed (soft-deleted), new sessions. */
  writes: RowData[];
  added: Placed[];
  missed: number;
  removed: number;
  lastDay: string | null;
  late: boolean;
  unplaced: number;
};

export type CalendarInput = {
  pathId: string;
  availability: Availability;
  practiceShare: number;
  endDate: string | null;
  nodes: PathNode[];
  sessionRows: RowData[];
  sessions: PathSession[];
  /** Sessions of the student's other active paths. */
  others: PathSession[];
  /** The student's date and minute now, in their time zone. */
  today: string;
  nowMinute: number;
  /** Don't plan anything before this day (a start date in the future). */
  startDay?: string;
  at: string;
};

export function planCalendar(input: CalendarInput): CalendarPlan {
  const { today, nowMinute, at } = input;
  const rowOf = new Map(input.sessionRows.map((r) => [r.id, r]));
  const writes: RowData[] = [];

  const missed = pastPlanned(input.sessions, today, nowMinute);
  for (const s of missed) writes.push({ ...rowOf.get(s.id)!, status: 'missed', updated_at: at });
  const missedIds = new Set(missed.map((s) => s.id));

  const underWay = (s: PathSession) => s.day === today && s.startMinute <= nowMinute && nowMinute < s.startMinute + s.minutes;
  const replace = input.sessions.filter((s) => s.status === 'planned' && !s.edited && !missedIds.has(s.id) && !underWay(s));
  for (const s of replace) writes.push({ ...rowOf.get(s.id)!, deleted_at: at, updated_at: at });
  const replaced = new Set(replace.map((s) => s.id));

  // The calendar as it will be once those are saved.
  const sessions = input.sessions
    .filter((s) => !replaced.has(s.id))
    .map((s) => (missedIds.has(s.id) ? { ...s, status: 'missed' as const } : s));
  const items = studyItems(input.nodes);
  // Steps the student skipped in the app aren't planned.
  const known = [...sessions, ...skippedSessions(items, input.availability, input.practiceShare)];
  const work = remainingWork(items, known, input.availability, input.practiceShare);
  const kept = sessions.filter((s) => s.status !== 'missed' && s.day >= today);
  const busy: Busy[] = [...input.others.filter((s) => s.day >= today), ...kept].filter((s) => s.status === 'planned' || s.status === 'done');

  const later = input.startDay && input.startDay > today;
  const result = schedule({
    ...work,
    availability: input.availability,
    startDay: later ? input.startDay! : today,
    notBefore: later ? undefined : nowMinute,
    busy,
    load: dayLoad(kept),
    endDay: input.endDate,
  });
  for (const placed of result.sessions) writes.push(sessionRow(input.pathId, placed as NewSession, at));
  return {
    writes,
    added: result.sessions,
    missed: missed.length,
    removed: replace.length,
    lastDay: result.lastDay,
    late: result.late,
    unplaced: result.unplaced,
  };
}

/** Pairs of sessions (planned or done) that overlap; there should be none. */
export function overlapsIn(sessions: PathSession[]): number {
  return findOverlaps(sessions.filter((s) => s.status === 'planned' || s.status === 'done')).length;
}

const KIND_LABEL: Record<SessionKind, string> = { learn: 'Learn', practice: 'Practice', quiz: 'Quiz', revision: 'Revision', project: 'Project' };

/** A readable day-by-day agenda of the first `days` study days, for previews and confirmations. */
export function agenda(sessions: Placed[], titleOf: (nodeId: string | null) => string, days = 7) {
  const byDay = new Map<string, Placed[]>();
  for (const s of [...sessions].sort((a, b) => a.day.localeCompare(b.day) || a.startMinute - b.startMinute)) {
    byDay.set(s.day, [...(byDay.get(s.day) ?? []), s]);
  }
  return [...byDay.entries()].slice(0, days).map(([day, list]) => ({
    day,
    weekday: WEEKDAY_NAMES[fromDayKey(day).getDay()],
    sessions: list.map((s) => ({
      start: clock(s.startMinute),
      end: clock(s.startMinute + s.minutes),
      minutes: s.minutes,
      kind: KIND_LABEL[s.kind],
      topic: titleOf(s.nodeId),
    })),
  }));
}

/** How many sessions of each kind, and their minutes. */
export function kindTotals(sessions: { kind: SessionKind; minutes: number }[]) {
  const totals: Record<SessionKind, { sessions: number; minutes: number }> = {
    learn: { sessions: 0, minutes: 0 },
    practice: { sessions: 0, minutes: 0 },
    quiz: { sessions: 0, minutes: 0 },
    revision: { sessions: 0, minutes: 0 },
    project: { sessions: 0, minutes: 0 },
  };
  for (const s of sessions) {
    totals[s.kind].sessions++;
    totals[s.kind].minutes += s.minutes;
  }
  return totals;
}

/** The student's study days and times, in words. */
export function availabilityText(a: Availability) {
  return {
    studyDays: [...a.days].sort().map((d) => WEEKDAY_NAMES[d]),
    studyTimes: a.windows.map((w) => `${clock(w.from)}–${clock(w.to)}`),
    minutesPerDay: a.minutesPerDay,
    breakMinutes: a.breakMinutes,
    longestSessionMinutes: a.maxSessionMinutes,
  };
}

/** Study days between two dates (inclusive) for an availability. */
export function studyDaysBetween(a: Availability, from: string, to: string): number {
  let count = 0;
  for (let d = fromDayKey(from); dayKey(d) <= to; d = addDays(d, 1)) if (a.days.includes(d.getDay())) count++;
  return count;
}

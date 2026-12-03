import type { SQLiteDatabase } from 'expo-sqlite';

import { addDays, dayKey } from '@/lib/dates';
import { findOverlaps, overlaps, pastPlanned, remainingWork, schedule, type Busy, type ScheduleResult } from '@/lib/path-schedule';
import { studyItems, type PathSession } from '@/lib/paths';

import {
  addSessions,
  getPath,
  getSession,
  listActiveSessions,
  listNodes,
  listPaths,
  listSessions,
  markSession,
  moveSession,
  removePlannedSessions,
  setPathStatus,
} from './paths';

// A learning path's calendar kept up to date (rules in lib/path-schedule.ts):
// - planCalendar: missed sessions are marked missed (kept as history); the planned sessions still
//   to come are made again from what is left to do. Sessions done, missed, skipped, under way or
//   moved by the student are never touched.
// - catchUp: on opening the app, does that for each active path that has missed something.

const minuteOf = (date: Date) => date.getHours() * 60 + date.getMinutes();
/** How far ahead other paths' sessions are read, to keep clear of them. */
const LOOKAHEAD_DAYS = 3 * 365;

/** Minutes of a path's sessions on each day (kept ones count against the daily time). */
export function dayLoad(sessions: PathSession[]): Map<string, number> {
  const load = new Map<string, number>();
  for (const s of sessions) if (s.status === 'planned' || s.status === 'done') load.set(s.day, (load.get(s.day) ?? 0) + s.minutes);
  return load;
}

export type CalendarResult = Omit<ScheduleResult, 'sessions'> & { added: number; missed: number };

const NOTHING: CalendarResult = { added: 0, missed: 0, lastDay: null, late: false, unplaced: 0 };

/**
 * Marks sessions whose time passed as missed, then makes the rest of the calendar again from the
 * work still to do. Only for active paths; a paused one keeps its calendar as it is.
 */
export async function planCalendar(db: SQLiteDatabase, pathId: string, now: Date = new Date()): Promise<CalendarResult> {
  const path = await getPath(db, pathId);
  if (!path || path.status !== 'active') return NOTHING;
  const today = dayKey(now);
  const nowMinute = minuteOf(now);

  let sessions = await listSessions(db, pathId);
  const missed = pastPlanned(sessions, today, nowMinute);
  for (const s of missed) await markSession(db, s.id, 'missed');

  // Planned sessions still to come and not placed by the student are made again. One under way
  // right now stays.
  const underWay = (s: PathSession) => s.day === today && s.startMinute <= nowMinute && nowMinute < s.startMinute + s.minutes;
  const replace = sessions.filter((s) => s.status === 'planned' && !s.edited && !missed.includes(s) && !underWay(s));
  await removePlannedSessions(db, replace.map((s) => s.id));

  sessions = await listSessions(db, pathId);
  const work = remainingWork(studyItems(await listNodes(db, pathId)), sessions, path.availability, path.preferences.practiceShare);
  const others = (await listActiveSessions(db, today, dayKey(addDays(now, LOOKAHEAD_DAYS)))).filter((s) => s.pathId !== pathId);
  const kept = sessions.filter((s) => s.status !== 'missed' && s.day >= today);
  const busy: Busy[] = [...others, ...kept].filter((s) => s.status === 'planned' || s.status === 'done');

  const result = schedule({ ...work, availability: path.availability, startDay: today, notBefore: nowMinute, busy, load: dayLoad(kept), endDay: path.endDate });
  await addSessions(db, pathId, result.sessions);
  return { added: result.sessions.length, missed: missed.length, lastDay: result.lastDay, late: result.late, unplaced: result.unplaced };
}

/** Starts a path (after the student accepted its roadmap) and makes its calendar. */
export async function startPath(db: SQLiteDatabase, pathId: string, now: Date = new Date()): Promise<CalendarResult> {
  await setPathStatus(db, pathId, 'active');
  return planCalendar(db, pathId, now);
}

/** Pauses a path: its calendar stays as it is and nothing in it counts as missed while paused. */
export async function pausePath(db: SQLiteDatabase, pathId: string): Promise<void> {
  await setPathStatus(db, pathId, 'paused');
}

/**
 * Resumes a paused path. Sessions that fell in the pause weren't missed (the student said they'd
 * be away), so they are removed rather than marked missed; then the calendar is made again.
 */
export async function resumePath(db: SQLiteDatabase, pathId: string, now: Date = new Date()): Promise<CalendarResult> {
  const path = await getPath(db, pathId);
  if (!path || path.status !== 'paused') return NOTHING;
  const pausedDay = path.pausedAt ? dayKey(new Date(path.pausedAt)) : '0000-00-00';
  const inPause = pastPlanned(await listSessions(db, pathId), dayKey(now), minuteOf(now)).filter((s) => s.day >= pausedDay);
  await removePlannedSessions(db, inPause.map((s) => s.id));
  await setPathStatus(db, pathId, 'active');
  return planCalendar(db, pathId, now);
}

/**
 * On opening the app: each active path with a planned session whose time has passed gets its
 * calendar made again. Paths with nothing missed are left alone, so opening the app doesn't
 * rewrite (and sync) every calendar.
 */
export async function catchUp(db: SQLiteDatabase, now: Date = new Date()): Promise<{ pathId: string; result: CalendarResult }[]> {
  const today = dayKey(now);
  const done: { pathId: string; result: CalendarResult }[] = [];
  for (const path of (await listPaths(db)).filter((p) => p.status === 'active')) {
    const sessions = await listSessions(db, path.id, { from: '0000-00-00', to: today });
    if (pastPlanned(sessions, today, minuteOf(now)).length === 0) continue;
    done.push({ pathId: path.id, result: await planCalendar(db, path.id, now) });
  }
  return done;
}

export type MoveResult = { ok: true } | { ok: false; reason: 'gone' | 'not_planned' | 'past'; conflict?: undefined } | { ok: false; reason: 'overlap'; conflict: PathSession };

/**
 * The student moves a session still to come. Refused if it would overlap another session on any
 * active path, or be in the past. A moved session stays where it was put when the calendar is made again.
 */
export async function moveSessionChecked(
  db: SQLiteDatabase,
  id: string,
  to: { day: string; startMinute: number; minutes?: number },
  now: Date = new Date(),
): Promise<MoveResult> {
  const session = await getSession(db, id);
  if (!session) return { ok: false, reason: 'gone' };
  if (session.status !== 'planned') return { ok: false, reason: 'not_planned' };
  const target = { day: to.day, startMinute: to.startMinute, minutes: to.minutes ?? session.minutes };
  if (to.day < dayKey(now) || (to.day === dayKey(now) && to.startMinute < minuteOf(now))) return { ok: false, reason: 'past' };
  const sameDay = await listActiveSessions(db, to.day, to.day);
  const own = await listSessions(db, session.pathId, { from: to.day, to: to.day });
  const conflict = [...sameDay, ...own].find(
    (s) => s.id !== id && (s.status === 'planned' || s.status === 'done') && overlaps(target, s),
  );
  if (conflict) return { ok: false, reason: 'overlap', conflict };
  await moveSession(db, id, to);
  return { ok: true };
}

/** Overlapping sessions across every active path (should be none; for checks and tests). */
export async function calendarOverlaps(db: SQLiteDatabase, from: string, to: string): Promise<[PathSession, PathSession][]> {
  const live = (await listActiveSessions(db, from, to)).filter((s) => s.status === 'planned' || s.status === 'done');
  return findOverlaps(live);
}

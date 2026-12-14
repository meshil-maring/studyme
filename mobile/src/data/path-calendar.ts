import type { SQLiteDatabase } from 'expo-sqlite';

import { addDays, dayKey } from '@/lib/dates';
import { AUTO_PAUSE_DAYS, findOverlaps, missedDaysInARow, overlaps, pastPlanned, remainingWork, schedule, type Busy, type ScheduleResult } from '@/lib/path-schedule';
import { skippedSessions } from '@/lib/path-skip';
import { studyItems, type PathSession, type PathStatus } from '@/lib/paths';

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
import { getSetting, setSetting } from './settings';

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

// Calendar changes run one at a time. Two at once (the app opening on the paths screen starts a
// catch-up there and one in PathCalendarKeeper) would both clear the calendar and both add it
// again, leaving every session twice.
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
}

/** Same day, time, topic and kind: one is a copy of the other. */
const sameSlot = (a: PathSession, b: PathSession) => a.day === b.day && a.startMinute === b.startMinute && a.nodeId === b.nodeId && a.kind === b.kind;

/** Planned sessions that copy an earlier one in the same slot (left by two plannings at once). */
export function duplicatePlanned(sessions: PathSession[]): PathSession[] {
  const seen: PathSession[] = [];
  const copies: PathSession[] = [];
  for (const s of sessions) {
    if (s.status !== 'planned') continue;
    if (seen.some((t) => sameSlot(s, t))) copies.push(s);
    else seen.push(s);
  }
  return copies;
}

/**
 * Marks sessions whose time passed as missed, then makes the rest of the calendar again from the
 * work still to do. Only for active paths; a paused one keeps its calendar as it is.
 */
export function planCalendar(db: SQLiteDatabase, pathId: string, now: Date = new Date()): Promise<CalendarResult> {
  return oneAtATime(() => plan(db, pathId, now));
}

async function plan(db: SQLiteDatabase, pathId: string, now: Date): Promise<CalendarResult> {
  const path = await getPath(db, pathId);
  if (!path || path.status !== 'active') return NOTHING;
  const today = dayKey(now);
  const nowMinute = minuteOf(now);

  // Copies left by an earlier double planning go first, so they aren't kept as missed history.
  const copies = duplicatePlanned(await listSessions(db, pathId));
  if (copies.length > 0) await removePlannedSessions(db, copies.map((s) => s.id));

  let sessions = await listSessions(db, pathId);
  const missed = pastPlanned(sessions, today, nowMinute);
  for (const s of missed) await markSession(db, s.id, 'missed');

  // Planned sessions still to come and not placed by the student are made again. One under way
  // right now stays.
  const underWay = (s: PathSession) => s.day === today && s.startMinute <= nowMinute && nowMinute < s.startMinute + s.minutes;
  const replace = sessions.filter((s) => s.status === 'planned' && !s.edited && !missed.includes(s) && !underWay(s));
  await removePlannedSessions(db, replace.map((s) => s.id));

  sessions = await listSessions(db, pathId);
  const items = studyItems(await listNodes(db, pathId));
  const { availability, preferences } = path;
  // Steps the student skipped aren't planned.
  const known = [...sessions, ...skippedSessions(items, availability, preferences.practiceShare)];
  const work = remainingWork(items, known, availability, preferences.practiceShare);
  const others = (await listActiveSessions(db, today, dayKey(addDays(now, LOOKAHEAD_DAYS)))).filter((s) => s.pathId !== pathId);
  const kept = sessions.filter((s) => s.status !== 'missed' && s.day >= today);
  const busy: Busy[] = [...others, ...kept].filter((s) => s.status === 'planned' || s.status === 'done');

  const result = schedule({ ...work, availability: path.availability, startDay: today, notBefore: nowMinute, busy, load: dayLoad(kept), endDay: path.endDate });
  await addSessions(db, pathId, result.sessions);
  return { added: result.sessions.length, missed: missed.length, lastDay: result.lastDay, late: result.late, unplaced: result.unplaced };
}

/**
 * Starts a path (after the student accepted its roadmap) and makes its calendar.
 * `takeTimeFrom`: paths whose study times it shares and that give way to it (the student chose
 * that). Their sessions still to come are cleared first, so the new path is planned in the time
 * they shared; then they are planned again around it. Sessions done, under way or moved by the
 * student stay where they are.
 */
export function startPath(db: SQLiteDatabase, pathId: string, now: Date = new Date(), takeTimeFrom: string[] = []): Promise<CalendarResult> {
  return oneAtATime(async () => {
    const giving = (await Promise.all(takeTimeFrom.map((id) => getPath(db, id)))).filter((p) => p && p.id !== pathId && p.status === 'active');
    for (const other of giving) await clearComing(db, other!.id, now);
    await setPathStatus(db, pathId, 'active', now);
    const result = await plan(db, pathId, now);
    for (const other of giving) await plan(db, other!.id, now);
    return result;
  });
}

/** Removes a path's planned sessions that haven't started yet (and weren't moved by the student). */
async function clearComing(db: SQLiteDatabase, pathId: string, now: Date): Promise<void> {
  const today = dayKey(now);
  const nowMinute = minuteOf(now);
  const coming = (await listSessions(db, pathId)).filter(
    (s) => s.status === 'planned' && !s.edited && (s.day > today || (s.day === today && s.startMinute >= nowMinute)),
  );
  await removePlannedSessions(db, coming.map((s) => s.id));
}

/** Pauses a path: its calendar stays as it is and nothing in it counts as missed while paused. */
export async function pausePath(db: SQLiteDatabase, pathId: string, now: Date = new Date()): Promise<void> {
  await setPathStatus(db, pathId, 'paused', now);
}

/** Put away: nothing in the calendar counts as missed until the path is resumed. */
const PUT_AWAY: readonly PathStatus[] = ['paused', 'archived', 'completed'];

/**
 * Resumes a path that was paused, archived or finished. Sessions that fell while it was put away
 * weren't missed (the student said they'd be away, or done), so they are removed rather than
 * marked missed; then the calendar is made again.
 */
export function resumePath(db: SQLiteDatabase, pathId: string, now: Date = new Date()): Promise<CalendarResult> {
  return oneAtATime(async () => {
    const path = await getPath(db, pathId);
    if (!path || !PUT_AWAY.includes(path.status)) return NOTHING;
    // Missed days before today no longer count towards pausing it again.
    await setSetting(db, `pathResumed:${pathId}`, dayKey(now));
    await setSetting(db, `autoPaused:${pathId}`, '');
    // A pause notes the day it began. An archived or finished path doesn't, so every session still
    // planned in the past goes: those due while it was active were marked missed back then.
    const awayDay = path.status === 'paused' && path.pausedAt ? dayKey(new Date(path.pausedAt)) : '0000-00-00';
    const away = pastPlanned(await listSessions(db, pathId), dayKey(now), minuteOf(now)).filter((s) => s.day >= awayDay);
    await removePlannedSessions(db, away.map((s) => s.id));
    await setPathStatus(db, pathId, 'active', now);
    return plan(db, pathId, now);
  });
}

/** The day a path paused itself after missed days, or null if it didn't (or was resumed since). */
export async function autoPausedOn(db: SQLiteDatabase, pathId: string): Promise<string | null> {
  return (await getSetting(db, `autoPaused:${pathId}`)) || null;
}

/** Forgets that a path paused itself (it stays paused); the student has seen the note. */
export async function dismissAutoPause(db: SQLiteDatabase, pathId: string): Promise<void> {
  await setSetting(db, `autoPaused:${pathId}`, '');
}

export type CatchUp = { pathId: string; result: CalendarResult; paused: boolean };

/**
 * On opening the app: each active path with a planned session whose time has passed gets its
 * calendar made again. Paths with nothing missed are left alone, so opening the app doesn't
 * rewrite (and sync) every calendar. A path missed on AUTO_PAUSE_DAYS study days in a row (since
 * it was last resumed) is paused, so the work doesn't keep piling up while the student is away.
 */
export function catchUp(db: SQLiteDatabase, now: Date = new Date()): Promise<CatchUp[]> {
  return oneAtATime(async () => {
    const today = dayKey(now);
    const done: CatchUp[] = [];
    for (const path of (await listPaths(db)).filter((p) => p.status === 'active')) {
      const sessions = await listSessions(db, path.id, { from: '0000-00-00', to: today });
      if (pastPlanned(sessions, today, minuteOf(now)).length === 0) continue;
      const result = await plan(db, path.id, now);
      const since = (await getSetting(db, `pathResumed:${path.id}`)) || '0000-00-00';
      const paused = missedDaysInARow(await listSessions(db, path.id, { from: since, to: today }), today, since) >= AUTO_PAUSE_DAYS;
      if (paused) {
        await pausePath(db, path.id, now);
        await setSetting(db, `autoPaused:${path.id}`, today);
      }
      done.push({ pathId: path.id, result, paused });
    }
    return done;
  });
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

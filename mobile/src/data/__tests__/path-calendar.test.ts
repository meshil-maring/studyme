import type { SQLiteDatabase } from 'expo-sqlite';

import { autoPausedOn, calendarOverlaps, catchUp, moveSessionChecked, pausePath, planCalendar, resumePath, startPath } from '@/data/path-calendar';
import { addNodes, addSessions, createPath, finishSession, getPath, listSessions, markSession, setNodeState, setPathStatus } from '@/data/paths';
import { dayKey } from '@/lib/dates';
import type { PathSession } from '@/lib/paths';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

// Monday 7 December 2026, 5 pm (before the 6-9 pm study window).
const MONDAY_5PM = new Date(2026, 11, 7, 17, 0);
const at = (days: number, hour = 17, minute = 0) => new Date(2026, 11, 7 + days, hour, minute);
const AVAIL = { days: [1, 3, 5], windows: [{ from: 18 * 60, to: 21 * 60 }], minutesPerDay: 90, breakMinutes: 10, maxSessionMinutes: 45 };

async function path(title = 'Python', availability = AVAIL) {
  const id = await createPath(db, { title, goal: 'Learn', availability, preferences: { practiceShare: 0.5 } });
  await addNodes(db, id, [
    { id: `${id}-m`, kind: 'module', title: 'Basics' },
    { id: `${id}-a`, parentId: `${id}-m`, kind: 'topic', title: 'Variables', estMinutes: 120 },
    { id: `${id}-b`, parentId: `${id}-m`, kind: 'topic', title: 'Loops', estMinutes: 120, prereqIds: [`${id}-a`] },
    { id: `${id}-p`, parentId: `${id}-m`, kind: 'project', title: 'Calculator', estMinutes: 90, prereqIds: [`${id}-a`, `${id}-b`] },
  ]);
  return id;
}

const live = (sessions: PathSession[]) => sessions.filter((s) => s.status === 'planned' || s.status === 'done');
const summary = (sessions: PathSession[]) => sessions.map((s) => `${s.day} ${s.startMinute} ${s.kind} ${s.status}`);

describe('making a calendar', () => {
  it('starts a path and plans every topic and project, in order, without overlaps', async () => {
    const id = await path();
    const result = await startPath(db, id, MONDAY_5PM);
    expect(result).toMatchObject({ missed: 0, late: false, unplaced: 0 });
    const sessions = await listSessions(db, id);
    expect(sessions.length).toBe(result.added);
    expect(sessions[0]).toMatchObject({ day: '2026-12-07', startMinute: 18 * 60, kind: 'learn', nodeId: `${id}-a` });
    // Topic a's work, then b's, then the project (revisions fit in between).
    const main = sessions.filter((s) => s.kind !== 'revision').map((s) => s.nodeId);
    expect(main.lastIndexOf(`${id}-a`)).toBeLessThan(main.indexOf(`${id}-b`));
    expect(main.lastIndexOf(`${id}-b`)).toBeLessThan(main.indexOf(`${id}-p`));
    expect(sessions.filter((s) => s.kind === 'project').length).toBeGreaterThan(0);
    expect(await calendarOverlaps(db, '2026-12-01', '2027-12-31')).toEqual([]);
    expect((await getPath(db, id))!.status).toBe('active');
  });

  it("keeps two paths' sessions apart", async () => {
    const a = await path('A');
    const b = await path('B');
    await startPath(db, a, MONDAY_5PM);
    await startPath(db, b, MONDAY_5PM);
    expect((await listSessions(db, b)).length).toBeGreaterThan(0);
    expect(await calendarOverlaps(db, '2026-12-01', '2027-12-31')).toEqual([]);
  });

  it('gives a new path the time another path used, when the student chose that', async () => {
    const a = await path('A');
    await startPath(db, a, MONDAY_5PM);
    expect((await listSessions(db, a))[0]).toMatchObject({ day: '2026-12-07', startMinute: 18 * 60 });
    const b = await path('B');
    await startPath(db, b, MONDAY_5PM, [a]);
    expect((await listSessions(db, b))[0]).toMatchObject({ day: '2026-12-07', startMinute: 18 * 60 });
    expect((await listSessions(db, a)).length).toBeGreaterThan(0);
    expect(await calendarOverlaps(db, '2026-12-01', '2029-12-31')).toEqual([]);
  });

  it('does not plan before now on the first day', async () => {
    const id = await path();
    await startPath(db, id, at(0, 19, 2));
    const today = (await listSessions(db, id)).filter((s) => s.day === '2026-12-07');
    expect(today.every((s) => s.startMinute >= 19 * 60 + 5)).toBe(true);
  });

  it('says when the target finish day is too soon', async () => {
    const id = await createPath(db, { title: 'Rushed', goal: 'Learn', availability: AVAIL, endDate: '2026-12-09' });
    await addNodes(db, id, [{ kind: 'topic', title: 'A', estMinutes: 300 }, { kind: 'topic', title: 'B', estMinutes: 300 }]);
    expect((await startPath(db, id, MONDAY_5PM)).late).toBe(true);
  });
});

describe('rescheduling', () => {
  it('marks missed sessions, keeps them as history, and makes them up later', async () => {
    const id = await path();
    await startPath(db, id, MONDAY_5PM);
    const before = await listSessions(db, id);
    const monday = before.filter((s) => s.day === '2026-12-07');

    // Nothing was studied on Monday; it's Tuesday now.
    const result = await planCalendar(db, id, at(1, 9));
    expect(result.missed).toBe(monday.length);
    const after = await listSessions(db, id);
    const missed = after.filter((s) => s.status === 'missed');
    expect(missed.map((s) => s.id).sort()).toEqual(monday.map((s) => s.id).sort());
    // Each missed session is made up by a new one that says so.
    for (const m of missed) expect(after.filter((s) => s.replacesId === m.id)).toHaveLength(1);
    expect(after.filter((s) => s.status === 'planned').every((s) => s.day >= '2026-12-08')).toBe(true);
    expect(findOverlapsIn(after)).toEqual([]);
  });

  it('never changes what was studied, and leaves out finished topics', async () => {
    const id = await path();
    await startPath(db, id, MONDAY_5PM);
    const [first] = await listSessions(db, id);
    await finishSession(db, first.id, 2400);
    await setNodeState(db, `${id}-a`, 'completed');
    await planCalendar(db, id, at(2, 9));
    const after = await listSessions(db, id);
    expect(after.find((s) => s.id === first.id)).toMatchObject({ status: 'done', seconds: 2400, day: first.day, startMinute: first.startMinute });
    expect(after.filter((s) => s.status === 'planned' && s.nodeId === `${id}-a` && s.kind !== 'revision')).toEqual([]);
  });

  it("keeps a session the student moved, and a session they skipped isn't planned again", async () => {
    const id = await path();
    await startPath(db, id, MONDAY_5PM);
    const sessions = await listSessions(db, id);
    const later = sessions.filter((s) => s.day > '2026-12-07');
    const toMove = later[0];
    expect(await moveSessionChecked(db, toMove.id, { day: '2026-12-12', startMinute: 600 }, MONDAY_5PM)).toEqual({ ok: true });
    const toSkip = later[1];
    await markSession(db, toSkip.id, 'skipped');

    await planCalendar(db, id, at(0, 17, 30));
    const after = await listSessions(db, id);
    expect(after.find((s) => s.id === toMove.id)).toMatchObject({ day: '2026-12-12', startMinute: 600, edited: true, status: 'planned' });
    expect(after.find((s) => s.id === toSkip.id)).toMatchObject({ status: 'skipped' });
    expect(after.filter((s) => s.status === 'planned' && s.nodeId === toSkip.nodeId && s.kind === toSkip.kind && s.replacesId === toSkip.id)).toEqual([]);
    expect(findOverlapsIn(after)).toEqual([]);
  });

  it('never doubles the calendar when two catch-ups start at once', async () => {
    const id = await path();
    await startPath(db, id, MONDAY_5PM);
    await Promise.all([catchUp(db, at(1, 9)), catchUp(db, at(1, 9)), planCalendar(db, id, at(1, 9))]);
    expect(findOverlapsIn(await listSessions(db, id))).toEqual([]);
  });

  it('clears copies an earlier double planning left behind', async () => {
    const id = await path();
    await startPath(db, id, MONDAY_5PM);
    const sessions = await listSessions(db, id);
    const later = sessions.filter((s) => s.day > '2026-12-08');
    await addSessions(db, id, later.map((s) => ({ nodeId: s.nodeId, kind: s.kind, day: s.day, startMinute: s.startMinute, minutes: s.minutes, replacesId: null })));
    expect(findOverlapsIn(await listSessions(db, id)).length).toBeGreaterThan(0);
    await planCalendar(db, id, at(1, 9));
    expect(findOverlapsIn(await listSessions(db, id))).toEqual([]);
  });

  it('catches up only paths that missed something', async () => {
    const a = await path('A');
    const b = await path('B', { ...AVAIL, days: [2, 4] });
    await startPath(db, a, MONDAY_5PM);
    await startPath(db, b, MONDAY_5PM);
    const bBefore = summary(await listSessions(db, b));
    // Monday evening has passed for A; B studies only on Tuesdays and Thursdays.
    const caught = await catchUp(db, at(1, 9));
    expect(caught.map((c) => c.pathId)).toEqual([a]);
    expect(summary(await listSessions(db, b))).toEqual(bBefore);
  });
});

describe('pausing', () => {
  it("doesn't count paused time as missed, and plans again from the day it resumes", async () => {
    const id = await path();
    await startPath(db, id, MONDAY_5PM);
    await pausePath(db, id, MONDAY_5PM);
    expect(await catchUp(db, at(10))).toEqual([]);

    const result = await resumePath(db, id, at(14, 9));
    expect(result.missed).toBe(0);
    const sessions = await listSessions(db, id);
    expect(sessions.filter((s) => s.status === 'missed')).toEqual([]);
    expect(sessions.every((s) => s.day >= dayKey(at(14)))).toBe(true);
    expect((await getPath(db, id))!.status).toBe('active');
  });

  it("doesn't count the time an archived or finished path was put away as missed either", async () => {
    for (const status of ['archived', 'completed'] as const) {
      const id = await path(status);
      await startPath(db, id, MONDAY_5PM);
      await setPathStatus(db, id, status, MONDAY_5PM);

      const result = await resumePath(db, id, at(14, 9));
      expect(result.missed).toBe(0);
      const sessions = await listSessions(db, id);
      expect(sessions.filter((s) => s.status === 'missed')).toEqual([]);
      expect(sessions.every((s) => s.day >= dayKey(at(14)))).toBe(true);
      expect((await getPath(db, id))!.status).toBe('active');
    }
  });
});

describe('pausing by itself', () => {
  it('pauses a path after three study days missed in a row, and not again right after resuming', async () => {
    const id = await path();
    await startPath(db, id, MONDAY_5PM);
    // Mon, Wed and Fri pass with nothing done; it's Saturday now.
    expect((await catchUp(db, at(5, 9))).map((c) => c.paused)).toEqual([true]);
    expect((await getPath(db, id))!.status).toBe('paused');
    expect(await autoPausedOn(db, id)).toBe('2026-12-12');

    await resumePath(db, id, at(5, 10));
    expect(await autoPausedOn(db, id)).toBeNull();
    // One more missed day (Monday) after resuming doesn't pause it again.
    expect((await catchUp(db, at(8, 9))).map((c) => c.paused)).toEqual([false]);
    expect((await getPath(db, id))!.status).toBe('active');
  });

  it('keeps going when fewer than three days were missed', async () => {
    const id = await path();
    await startPath(db, id, MONDAY_5PM);
    expect((await catchUp(db, at(3, 9))).map((c) => c.paused)).toEqual([false]);
    expect((await getPath(db, id))!.status).toBe('active');
  });
});

describe('moving a session', () => {
  it('refuses an overlap with any active path, a time in the past, and a session already done', async () => {
    const a = await path('A');
    await startPath(db, a, MONDAY_5PM);
    const [first, second] = await listSessions(db, a);
    const overlap = await moveSessionChecked(db, second.id, { day: first.day, startMinute: first.startMinute + 10 }, MONDAY_5PM);
    expect(overlap).toMatchObject({ ok: false, reason: 'overlap', conflict: { id: first.id } });
    expect(await moveSessionChecked(db, second.id, { day: '2026-12-01', startMinute: 600 }, MONDAY_5PM)).toEqual({ ok: false, reason: 'past' });
    await finishSession(db, first.id, 60);
    expect(await moveSessionChecked(db, first.id, { day: '2026-12-20', startMinute: 600 }, MONDAY_5PM)).toEqual({ ok: false, reason: 'not_planned' });
    expect(await moveSessionChecked(db, 'nope', { day: '2026-12-20', startMinute: 600 }, MONDAY_5PM)).toEqual({ ok: false, reason: 'gone' });
  });
});

function findOverlapsIn(sessions: PathSession[]) {
  const list = live(sessions);
  const pairs: [string, string][] = [];
  for (const x of list) for (const y of list) if (x.id < y.id && x.day === y.day && x.startMinute < y.startMinute + y.minutes && y.startMinute < x.startMinute + x.minutes) pairs.push([x.id, y.id]);
  return pairs;
}


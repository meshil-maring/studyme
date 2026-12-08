import type { SQLiteDatabase } from 'expo-sqlite';

import { listActivity } from '@/data/activity';
import { pathProgress } from '@/data/path-adapt';
import { pathDeck } from '@/data/path-integration';
import { saveLesson } from '@/data/path-lessons';
import { loadStudyData } from '@/data/analytics';
import { addNodes, addSessions, createPath, deletePath, finishSession, markSession, setNodeState, setPathStatus, updatePath } from '@/data/paths';
import { pathXp } from '@/lib/achievements';
import { pathTimeOutsideSessions, recordTime, studyTags } from '@/data/study-time';
import { endPathSession, liveSeconds, resetStudyClock, setRunning, startPathSession } from '@/services/study-clock';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
let pathId: string;
beforeEach(async () => {
  db = await createTestDb();
  resetStudyClock();
  pathId = await createPath(db, { title: 'Python', goal: 'Learn Python' });
  await addNodes(db, pathId, [
    { id: 'a', kind: 'topic', title: 'Variables' },
    { id: 'b', kind: 'topic', title: 'Loops' },
  ]);
});

const NOON = new Date(2026, 11, 7, 12, 0);
const today = async () => (await listActivity(db)).reduce((sum, d) => sum + d.seconds, 0);

describe('where study time belongs', () => {
  it("finds the path and topic from a lesson note, and the path from its deck", async () => {
    const noteId = await saveLesson(db, 'a', { body: 'x', keyPoints: [] });
    expect(await studyTags(db, { kind: 'reading', noteId })).toEqual({ pathId, nodeId: 'a' });
    expect(await studyTags(db, { kind: 'flashcards', deckId: await pathDeck(db, pathId) })).toEqual({ pathId, nodeId: null });
    expect(await studyTags(db, { kind: 'quiz' })).toEqual({ pathId: null, nodeId: null });
  });
});

describe('recording study time', () => {
  it("counts in the day's total once, and in the topic's minutes outside a session", async () => {
    await recordTime(db, 'v1', { kind: 'quiz', pathId, nodeId: 'a' }, { pathId, nodeId: 'a' }, 120, NOON);
    await recordTime(db, 'v2', { kind: 'quiz' }, { pathId: null, nodeId: null }, 60, NOON);
    expect(await today()).toBe(180);
    expect(await pathTimeOutsideSessions(db, pathId)).toEqual([{ day: '2026-12-07', nodeId: 'a', seconds: 120 }]);
    expect((await pathProgress(db, pathId)).mastery.topics.get('a')!.minutes).toBe(2);
  });

  it('adds study on the same path to the running session, and nothing on another path', async () => {
    startPathSession({ id: 's1', pathId });
    expect(await recordTime(db, 'v1', { kind: 'exercise', pathId, nodeId: 'a' }, { pathId, nodeId: 'a' }, 90, NOON)).toBe('s1');
    expect(await recordTime(db, 'v2', { kind: 'quiz' }, { pathId: 'other', nodeId: null }, 30, NOON)).toBeNull();
    // Session time isn't counted again as time outside it.
    expect(await pathTimeOutsideSessions(db, pathId)).toEqual([]);
    expect(await today()).toBe(120);
    expect(endPathSession('s1')).toBe(90);
  });

  it('shows time screens are still counting while the session runs', () => {
    startPathSession({ id: 's1', pathId });
    setRunning('screen', pathId, Date.now() - 20_000);
    setRunning('elsewhere', 'other', Date.now() - 50_000);
    expect(liveSeconds()).toBe(20);
  });
});

describe("a path's XP", () => {
  it('adds up its topics, sessions and time, less missed sessions, and leaves other paths out', async () => {
    const other = await createPath(db, { title: 'Maths', goal: 'Maths' });
    await setNodeState(db, 'a', 'completed');
    // Finished on the day it was studied (below): a topic ticked off without study earns nothing.
    await db.runAsync("UPDATE path_nodes SET completed_at = ? WHERE id = 'a'", NOON.toISOString());
    const [done, missed] = await addSessions(db, pathId, [
      { kind: 'learn', day: '2026-12-01', startMinute: 600, minutes: 30 },
      { kind: 'learn', day: '2026-12-02', startMinute: 600, minutes: 30 },
    ]);
    await finishSession(db, done, 600);
    await markSession(db, missed, 'missed');
    await recordTime(db, 'v1', { kind: 'quiz', pathId, nodeId: 'a' }, { pathId, nodeId: 'a' }, 300, NOON);
    await recordTime(db, 'v2', { kind: 'quiz', pathId: other }, { pathId: other, nodeId: null }, 600, NOON);

    const xp = pathXp(await loadStudyData(db), pathId, new Date(2026, 11, 8));
    expect(xp.parts).toMatchObject({ topics: 20, sessions: 10, missed: -5, time: 5 });
    expect(xp.total).toBe(30);
  });

  it('gives a finished path XP only when most of its topics are done', async () => {
    const kinds = async () => (await loadStudyData(db)).wins.map((w) => w.kind);
    await setPathStatus(db, pathId, 'completed');
    expect(await kinds()).not.toContain('path');
    await setNodeState(db, 'a', 'completed');
    await setNodeState(db, 'b', 'completed');
    expect(await kinds()).toContain('path');
  });

  it('counts a past planned session as missed only while the path is active', async () => {
    await addSessions(db, pathId, [{ kind: 'learn', day: '2026-01-05', startMinute: 600, minutes: 30 }]);
    const missed = async () => (await loadStudyData(db)).wins.filter((w) => w.kind === 'missed').length;
    expect(await missed()).toBe(0); // a draft path: nothing was expected of the student yet
    await setPathStatus(db, pathId, 'active');
    expect(await missed()).toBe(1);
    await setPathStatus(db, pathId, 'paused');
    expect(await missed()).toBe(0);
  });

  it("takes no XP for a deleted path's missed sessions, even ones a sync brings back", async () => {
    await setPathStatus(db, pathId, 'active');
    const [first] = await addSessions(db, pathId, [
      { kind: 'learn', day: '2026-01-05', startMinute: 600, minutes: 30 },
      { kind: 'learn', day: '2026-01-07', startMinute: 600, minutes: 30 },
    ]);
    await markSession(db, first, 'missed');
    const missed = async () => (await loadStudyData(db)).wins.filter((w) => w.kind === 'missed').length;
    expect(await missed()).toBe(2);

    await deletePath(db, pathId);
    expect(await missed()).toBe(0);
    // Another device, which hadn't heard of the delete yet, sends them back undeleted.
    await db.runAsync('UPDATE path_sessions SET deleted_at = NULL');
    expect(await missed()).toBe(0);
  });

  it("keeps a finished path's XP on the day it was finished, through later changes and its delete", async () => {
    const noon = (day: number) => new Date(2026, 0, day, 12, 0);
    const finished = async () => (await loadStudyData(db)).wins.filter((w) => w.kind === 'path').map((w) => w.day);
    await setNodeState(db, 'a', 'completed');
    await setNodeState(db, 'b', 'completed');
    await db.runAsync('UPDATE path_nodes SET completed_at = ?', noon(3).toISOString());
    await setPathStatus(db, pathId, 'completed', noon(5));
    expect(await finished()).toEqual(['2026-01-05']);

    // A new name, or its deck made the first time its cards are studied, doesn't move it.
    await updatePath(db, pathId, { title: 'Python 3' });
    expect(await finished()).toEqual(['2026-01-05']);
    await deletePath(db, pathId);
    expect(await finished()).toEqual(['2026-01-05']);

    // Finished before the day was kept: the day its last topic was finished.
    await db.runAsync('UPDATE learning_paths SET completed_at = NULL');
    expect(await finished()).toEqual(['2026-01-03']);
  });
});

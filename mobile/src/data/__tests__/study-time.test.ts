import type { SQLiteDatabase } from 'expo-sqlite';

import { listActivity } from '@/data/activity';
import { pathProgress } from '@/data/path-adapt';
import { pathDeck } from '@/data/path-integration';
import { saveLesson } from '@/data/path-lessons';
import { addNodes, createPath } from '@/data/paths';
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

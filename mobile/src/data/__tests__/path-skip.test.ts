import type { SQLiteDatabase } from 'expo-sqlite';

import { loadStudyData } from '@/data/analytics';
import { planCalendar, startPath } from '@/data/path-calendar';
import { saveLesson } from '@/data/path-lessons';
import { doneSinceSkipped, skipStep, unskipSteps } from '@/data/path-skip';
import { addNodes, addSessions, createPath, deletePath, getNode, getPath, listSessions, moveSession, updateNode, updatePath } from '@/data/paths';
import { achievements, lossLines, pathXp, XP } from '@/lib/achievements';
import type { TopicMastery } from '@/lib/path-mastery';
import { isSkipped, skippedSteps } from '@/lib/path-skip';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

// Monday 7 December 2026, 5 pm (before the 6-9 pm study window).
const at = (days: number, hour = 17) => new Date(2026, 11, 7 + days, hour, 0);
const AVAIL = { days: [1, 2, 3, 4, 5], windows: [{ from: 18 * 60, to: 21 * 60 }], minutesPerDay: 90, breakMinutes: 10, maxSessionMinutes: 45 };

async function path() {
  const id = await createPath(db, { title: 'Python', goal: 'Learn', availability: AVAIL });
  await addNodes(db, id, [
    { id: 'a', kind: 'topic', title: 'Variables', estMinutes: 120, details: { material: ['names'], activities: [] } },
    { id: 'b', kind: 'topic', title: 'Loops', estMinutes: 120 },
  ]);
  await startPath(db, id, at(0));
  return id;
}

const planned = async (id: string, nodeId: string) => (await listSessions(db, id)).filter((s) => s.nodeId === nodeId && s.status === 'planned');
const kinds = async (id: string, nodeId: string) => [...new Set((await planned(id, nodeId)).map((s) => s.kind))].sort();

describe('skipping a step', () => {
  it('takes only its sessions off the calendar, keeps them off, and puts them back when undone', async () => {
    const id = await path();
    expect(await kinds(id, 'a')).toEqual(['learn', 'practice', 'quiz', 'revision']);
    const other = (await planned(id, 'b')).length;

    await skipStep(db, 'a', 'learn', { now: at(0) });
    expect(await kinds(id, 'a')).toEqual(['practice', 'quiz', 'revision']);
    expect((await planned(id, 'b')).length).toBe(other);
    expect((await getNode(db, 'a'))!.details).toEqual({ material: ['names'], activities: [], skipped: { learn: at(0).toISOString() } });

    await planCalendar(db, id, at(1));
    expect(await kinds(id, 'a')).toEqual(['practice', 'quiz', 'revision']);

    await unskipSteps(db, 'a', ['learn'], at(1));
    expect(await kinds(id, 'a')).toEqual(['learn', 'practice', 'quiz', 'revision']);
    expect((await getNode(db, 'a'))!.details).toEqual({ material: ['names'], activities: [] });
  });

  it('takes the later revision with the quiz or the practice: it only opens once both are passed', async () => {
    const id = await path();
    await skipStep(db, 'a', 'quiz', { now: at(0) });
    expect(await kinds(id, 'a')).toEqual(['learn', 'practice']);
    expect(skippedSteps((await getNode(db, 'a'))!)).toEqual(['quiz', 'revise']);
    await skipStep(db, 'a', 'practise', { now: at(0) });
    expect(await kinds(id, 'a')).toEqual(['learn']);
  });

  it('never leaves its sessions to be missed: not one moved by hand, nor the one under way', async () => {
    const id = await path();
    const [first] = await planned(id, 'a');
    await moveSession(db, first.id, { day: '2026-12-11', startMinute: 18 * 60 });
    // Opened late: its time has passed, but the student is on it now.
    const [late] = await addSessions(db, id, [{ nodeId: 'a', kind: 'learn', day: '2026-12-07', startMinute: 8 * 60, minutes: 30 }]);
    await skipStep(db, 'a', 'learn', { now: at(0), sessionId: late });
    await planCalendar(db, id, at(14));
    expect((await listSessions(db, id)).filter((s) => s.nodeId === 'a' && s.kind === 'learn')).toEqual([]);
  });

  it('is kept when the topic or the path is edited', async () => {
    const id = await path();
    await skipStep(db, 'a', 'quiz', { now: at(0) });
    await updateNode(db, 'a', { title: 'Names', details: { material: ['more'] } });
    expect(isSkipped((await getNode(db, 'a'))!, 'quiz')).toBe(true);
    expect((await getPath(db, id))!.preferences.allowSkip).toBe(true);
    await updatePath(db, id, { preferences: { allowSkip: false } });
    expect((await getPath(db, id))!.preferences).toMatchObject({ allowSkip: false, notify: true });
  });

  it('is over once the step is done', async () => {
    await path();
    await skipStep(db, 'a', 'learn', { now: at(0) });
    await skipStep(db, 'a', 'quiz', { now: at(0) });
    const mastery = (quiz: string | null) => ({ exercises: { solvedAt: null }, quiz: { passedAt: quiz } }) as unknown as TopicMastery;
    expect(doneSinceSkipped((await getNode(db, 'a'))!, mastery(null))).toEqual([]);
    await saveLesson(db, 'a', { body: 'A variable is a name.', keyPoints: [] });
    const node = (await getNode(db, 'a'))!;
    expect(isSkipped(node, 'learn')).toBe(false);
    expect(doneSinceSkipped(node, mastery(null))).toEqual(['learn']);
    expect(doneSinceSkipped(node, mastery('2026-12-08T10:00:00.000Z'))).toEqual(['learn', 'quiz']);
  });
});

describe('the XP a skipped step costs', () => {
  it('is taken on the day, shown for the path, and given back when undone', async () => {
    const id = await path();
    const now = at(2, 20);
    const xp = async () => {
      // XP to lose: a perfect quiz the day before. Sessions missed by the real today are left out.
      const data = await loadStudyData(db);
      return { ...data, wins: [{ kind: 'quiz' as const, id: 'q', day: '2026-12-07', percent: 100 }, ...data.wins.filter((w) => w.kind === 'skipped')] };
    };
    const points = achievements(await xp(), now).level.points;

    await skipStep(db, 'a', 'learn', { now: at(1) });
    await skipStep(db, 'a', 'quiz', { now: at(1) });
    const { level, losses } = achievements(await xp(), now);
    expect(level.points).toBe(points + XP.skippedStep.learn + XP.skippedStep.quiz);
    expect(level.bySource.skipped).toBe(-15);
    expect(losses.map((l) => [l.day, l.source])).toEqual([['2026-12-08', 'skipped'], ['2026-12-08', 'skipped']]);
    expect(lossLines(level)).toEqual(['−15 XP: 2 learning path steps skipped.']);
    expect(pathXp(await xp(), id, now).parts.skipped).toBe(-15);

    await unskipSteps(db, 'a', ['quiz'], at(1));
    expect(achievements(await xp(), now).level.bySource.skipped).toBe(-5);
    // Making the lesson after all gives that back too, before the topic is even opened again.
    await saveLesson(db, 'a', { body: 'A variable is a name.', keyPoints: [] });
    expect(achievements(await xp(), now).level.points).toBe(points);
  });

  it('is not taken for a path that was deleted', async () => {
    const id = await path();
    await skipStep(db, 'a', 'quiz', { now: at(0) });
    expect((await loadStudyData(db)).wins.filter((w) => w.kind === 'skipped')).toHaveLength(1);
    await deletePath(db, id);
    expect((await loadStudyData(db)).wins.filter((w) => w.kind === 'skipped')).toEqual([]);
  });
});

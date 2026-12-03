import type { SQLiteDatabase } from 'expo-sqlite';

import { pathProgress } from '@/data/path-adapt';
import { startPath } from '@/data/path-calendar';
import { addExercises, addNodes, createPath, getPath, listNodes, listSessions, saveExerciseAttempt, setNodeState } from '@/data/paths';
import { JOURNEY_CHARS, journeyContext } from '@/lib/path-assistant';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const MONDAY_5PM = new Date(2026, 11, 7, 17, 0);

describe('the journey the assistant is told', () => {
  it('says where the student is: stage, topic, lessons done, what needs work and what comes next', async () => {
    const pathId = await createPath(db, { title: 'Python', goal: 'Analyse data', level: 'beginner', target: 'advanced', preferences: { codeLanguage: 'python' } });
    await addNodes(db, pathId, [
      { id: 's', kind: 'stage', title: 'Basics' },
      { id: 'a', parentId: 's', kind: 'topic', title: 'Variables', position: 0 },
      { id: 'b', parentId: 's', kind: 'topic', title: 'Loops', position: 1, objectives: ['Write a for loop'] },
      { id: 'c', parentId: 's', kind: 'topic', title: 'Functions', position: 2 },
    ]);
    await startPath(db, pathId, MONDAY_5PM);
    await setNodeState(db, 'a', 'completed');
    const [ex] = await addExercises(db, pathId, 'b', [{ kind: 'problem', title: 'Count down', prompt: 'p', spec: { rubric: ['x', 'y'] } }]);
    for (let i = 0; i < 3; i++) await saveExerciseAttempt(db, { exerciseId: ex, submission: '', result: {}, score: 0, passed: false });

    const text = journeyContext({
      path: (await getPath(db, pathId))!,
      nodes: await listNodes(db, pathId),
      sessions: await listSessions(db, pathId),
      mastery: (await pathProgress(db, pathId, MONDAY_5PM)).mastery,
      today: '2026-12-07',
    });
    expect(text.split('\n')).toEqual([
      'Learning path: Python. Goal: Analyse data.',
      'Started as beginner; aiming for advanced. Programming language: python.',
      'Current stage: Basics.',
      'Current topic: Loops (needs work).',
      'Its objectives: Write a for loop.',
      'Lessons completed: Variables.',
      'Topics that need work: Loops (stuck on exercise "Count down").',
      // Variables is completed: its leftover practice (today's hour) isn't listed, but its revision is.
      'Coming sessions: Tomorrow 18:00–18:10 Revise Variables; Tomorrow 18:20–18:30 Learn Loops; Tomorrow 18:40–18:50 Practise Loops; Wed Dec 9 18:00–18:10 Quiz Loops.',
      'Next topic after that: Functions.',
    ]);
  });

  it('stays within the size the server takes', async () => {
    const pathId = await createPath(db, { title: 'Big', goal: 'x'.repeat(4000) });
    await addNodes(db, pathId, Array.from({ length: 30 }, (_, i) => ({ kind: 'topic' as const, title: `Topic ${i} ${'y'.repeat(150)}`, objectives: ['z'.repeat(250)] })));
    const text = journeyContext({
      path: (await getPath(db, pathId))!,
      nodes: await listNodes(db, pathId),
      sessions: [],
      mastery: (await pathProgress(db, pathId)).mastery,
      today: '2026-12-07',
    });
    expect(text.length).toBeLessThanOrEqual(JOURNEY_CHARS);
  });
});

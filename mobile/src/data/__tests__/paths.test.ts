import type { SQLiteDatabase } from 'expo-sqlite';

import {
  addExercises,
  addNodes,
  addSessions,
  clearPlannedSessions,
  createPath,
  decide,
  deleteNode,
  deletePath,
  finishSession,
  getExercise,
  getNode,
  getPath,
  listActiveSessions,
  listDecisions,
  listExerciseAttempts,
  listExercises,
  listNodes,
  listPaths,
  listSessions,
  markSession,
  moveSession,
  saveExerciseAttempt,
  setNodeState,
  setPathStatus,
  updateNode,
  updatePath,
} from '@/data/paths';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const newPath = () => createPath(db, { title: 'Python', goal: 'Learn Python from scratch', subject: 'Python', availability: { days: [1, 3], minutesPerDay: 45 } });

/** stage → module → two topics (b needs a), plus a project. */
async function roadmap(pathId: string) {
  await addNodes(db, pathId, [
    { id: 's1', kind: 'stage', title: 'Basics' },
    { id: 'm1', parentId: 's1', kind: 'module', title: 'Syntax' },
    { id: 'a', parentId: 'm1', kind: 'topic', title: 'Variables', estMinutes: 30 },
    { id: 'b', parentId: 'm1', kind: 'topic', title: 'Loops', prereqIds: ['a'], estMinutes: 40 },
    { id: 'p', parentId: 's1', kind: 'project', title: 'Calculator', prereqIds: ['a', 'b'] },
  ]);
}

describe('learning paths', () => {
  it('creates a draft path with tidy availability and defaults', async () => {
    const id = await newPath();
    const path = await getPath(db, id);
    expect(path).toMatchObject({ title: 'Python', status: 'draft', level: 'beginner', target: 'intermediate' });
    expect(path!.availability).toMatchObject({ days: [1, 3], minutesPerDay: 45, windows: [{ from: 18 * 60, to: 19 * 60 }] });
    expect(path!.preferences).toMatchObject({ practiceShare: 0.5, notify: true });
  });

  it('edits goal and availability, keeping what was not changed', async () => {
    const id = await newPath();
    await updatePath(db, id, { goal: 'Become a backend developer', availability: { days: [6] } });
    const path = await getPath(db, id);
    expect(path).toMatchObject({ goal: 'Become a backend developer', title: 'Python' });
    expect(path!.availability).toMatchObject({ days: [6], minutesPerDay: 45 });
  });

  it('pauses and resumes, remembering when it was paused and when it started', async () => {
    const id = await newPath();
    await setPathStatus(db, id, 'active');
    const started = (await getPath(db, id))!.startDate;
    expect(started).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await setPathStatus(db, id, 'paused');
    expect((await getPath(db, id))!.pausedAt).not.toBeNull();
    await setPathStatus(db, id, 'active');
    expect(await getPath(db, id)).toMatchObject({ status: 'active', pausedAt: null, startDate: started });
  });

  it('lists paths with completion that leaves skipped topics out', async () => {
    const id = await newPath();
    await roadmap(id);
    await setNodeState(db, 'a', 'completed');
    await setNodeState(db, 'b', 'skipped');
    expect((await listPaths(db))[0]).toMatchObject({ topics: 3, done: 1, skipped: 1, percent: 50 });
  });

  it('reads a broken row safely', async () => {
    const id = await newPath();
    await db.runAsync("UPDATE learning_paths SET availability = '{x', status = 'odd', level = 'guru' WHERE id = ?", id);
    expect(await getPath(db, id)).toMatchObject({ status: 'draft', level: 'beginner', availability: { days: [1, 2, 3, 4, 5] } });
  });
});

describe('roadmap nodes', () => {
  it('saves a roadmap with parents and prerequisites', async () => {
    const id = await newPath();
    await roadmap(id);
    const nodes = await listNodes(db, id);
    expect(nodes.map((n) => n.id)).toEqual(['s1', 'm1', 'a', 'b', 'p']);
    expect(await getNode(db, 'b')).toMatchObject({ parentId: 'm1', prereqIds: ['a'], estMinutes: 40, state: 'not_started' });
    expect((await getNode(db, 'b'))!.criteria).toMatchObject({ quizPercent: 80, exercisesPassed: true });
  });

  it('keeps the first start time and clears completion when a topic is revisited', async () => {
    const id = await newPath();
    await roadmap(id);
    await setNodeState(db, 'a', 'in_progress');
    const started = (await getNode(db, 'a'))!.startedAt;
    await setNodeState(db, 'a', 'completed');
    expect(await getNode(db, 'a')).toMatchObject({ state: 'completed', startedAt: started });
    expect((await getNode(db, 'a'))!.completedAt).not.toBeNull();
    await setNodeState(db, 'a', 'not_started');
    expect(await getNode(db, 'a')).toMatchObject({ state: 'not_started', startedAt: started, completedAt: null });
  });

  it('edits a node without touching its progress, and never makes it its own prerequisite', async () => {
    const id = await newPath();
    await roadmap(id);
    await setNodeState(db, 'b', 'completed');
    await updateNode(db, 'b', { title: 'For and while loops', prereqIds: ['a', 'b'], criteria: { quizPercent: 90 } });
    expect(await getNode(db, 'b')).toMatchObject({ title: 'For and while loops', prereqIds: ['a'], state: 'completed' });
    expect((await getNode(db, 'b'))!.criteria).toMatchObject({ quizPercent: 90, revisionPercent: 70 });
  });

  it('deletes a module with its topics, their exercises and planned sessions, but keeps history', async () => {
    const id = await newPath();
    await roadmap(id);
    const [ex] = await addExercises(db, id, 'a', [{ kind: 'problem', title: 'Swap', prompt: 'Swap two variables' }]);
    await saveExerciseAttempt(db, { exerciseId: ex, submission: 'a, b = b, a', result: {}, score: 1, passed: true });
    const [done, planned] = await addSessions(db, id, [
      { nodeId: 'a', kind: 'learn', day: '2026-12-01', startMinute: 1080, minutes: 30 },
      { nodeId: 'a', kind: 'practice', day: '2026-12-10', startMinute: 1080, minutes: 30 },
    ]);
    await finishSession(db, done, 1500);

    await deleteNode(db, 'm1');
    expect((await listNodes(db, id)).map((n) => n.id).sort()).toEqual(['p', 's1']);
    // The project no longer waits for deleted topics.
    expect((await getNode(db, 'p'))!.prereqIds).toEqual([]);
    expect(await listExercises(db, { nodeId: 'a' })).toEqual([]);
    const sessions = await listSessions(db, id);
    expect(sessions.map((s) => s.id)).toEqual([done]);
    expect(sessions.some((s) => s.id === planned)).toBe(false);
    expect(await listExerciseAttempts(db, { nodeId: 'a' })).toHaveLength(1);
  });

  it('deleting a path deletes its roadmap, calendar, exercises and attempts', async () => {
    const id = await newPath();
    await roadmap(id);
    const [ex] = await addExercises(db, id, 'a', [{ kind: 'mcq', title: 'Q', prompt: '?', spec: { options: ['x', 'y'], answer: 0 } }]);
    await saveExerciseAttempt(db, { exerciseId: ex, submission: '0', result: {}, score: 1, passed: true });
    await addSessions(db, id, [{ nodeId: 'a', kind: 'learn', day: '2026-12-01', startMinute: 1080, minutes: 30 }]);
    await decide(db, id, 'extra:b', 'accepted');

    await deletePath(db, id);
    expect(await getPath(db, id)).toBeNull();
    expect(await listPaths(db)).toEqual([]);
    expect(await listNodes(db, id)).toEqual([]);
    expect(await listSessions(db, id)).toEqual([]);
    expect(await listExercises(db, { pathId: id })).toEqual([]);
    expect(await listExerciseAttempts(db, { pathId: id })).toEqual([]);
    expect((await listDecisions(db, id)).size).toBe(0);
  });
});

describe('calendar sessions', () => {
  it('lists sessions in time order, and only active paths in the shared calendar', async () => {
    const id = await newPath();
    await addSessions(db, id, [
      { kind: 'practice', day: '2026-12-02', startMinute: 1140, minutes: 30 },
      { kind: 'learn', day: '2026-12-02', startMinute: 1080, minutes: 30 },
      { kind: 'quiz', day: '2026-12-01', startMinute: 1200, minutes: 15 },
    ]);
    expect((await listSessions(db, id)).map((s) => `${s.day} ${s.kind}`)).toEqual(['2026-12-01 quiz', '2026-12-02 learn', '2026-12-02 practice']);
    expect(await listSessions(db, id, { from: '2026-12-02', to: '2026-12-02' })).toHaveLength(2);

    expect(await listActiveSessions(db, '2026-12-01', '2026-12-31')).toEqual([]);
    await setPathStatus(db, id, 'active');
    expect(await listActiveSessions(db, '2026-12-01', '2026-12-31')).toHaveLength(3);
    await setPathStatus(db, id, 'paused');
    expect(await listActiveSessions(db, '2026-12-01', '2026-12-31')).toEqual([]);
  });

  it('moves a planned session and marks it as moved by the student; done sessions stay put', async () => {
    const id = await newPath();
    const [a, b] = await addSessions(db, id, [
      { kind: 'learn', day: '2026-12-02', startMinute: 1080, minutes: 30 },
      { kind: 'learn', day: '2026-12-03', startMinute: 1080, minutes: 30 },
    ]);
    await moveSession(db, a, { day: '2026-12-05', startMinute: 600, minutes: 45 });
    await finishSession(db, b, 600);
    await moveSession(db, b, { day: '2026-12-09', startMinute: 600 });
    const [first, second] = await listSessions(db, id);
    expect(first).toMatchObject({ id: b, day: '2026-12-03', status: 'done', seconds: 600 });
    expect(second).toMatchObject({ id: a, day: '2026-12-05', startMinute: 600, minutes: 45, edited: true });
  });

  it('never turns a done session into a missed one, and adds up time studied in several goes', async () => {
    const id = await newPath();
    const [s] = await addSessions(db, id, [{ kind: 'learn', day: '2026-12-02', startMinute: 1080, minutes: 30 }]);
    await finishSession(db, s, 600);
    await finishSession(db, s, 300);
    await markSession(db, s, 'missed');
    expect((await listSessions(db, id))[0]).toMatchObject({ status: 'done', seconds: 900 });
  });

  it('clears planned sessions for a new schedule, keeping history and hand-moved ones', async () => {
    const id = await newPath();
    const [done, missed, moved, planned, earlier] = await addSessions(db, id, [
      { kind: 'learn', day: '2026-12-10', startMinute: 1080, minutes: 30 },
      { kind: 'learn', day: '2026-12-11', startMinute: 1080, minutes: 30 },
      { kind: 'learn', day: '2026-12-12', startMinute: 1080, minutes: 30 },
      { kind: 'learn', day: '2026-12-13', startMinute: 1080, minutes: 30 },
      { kind: 'learn', day: '2026-12-01', startMinute: 1080, minutes: 30 },
    ]);
    await finishSession(db, done, 100);
    await markSession(db, missed, 'missed');
    await moveSession(db, moved, { day: '2026-12-12', startMinute: 600 });
    expect(await clearPlannedSessions(db, id, '2026-12-05')).toBe(1);
    expect((await listSessions(db, id)).map((s) => s.id)).toEqual([earlier, done, missed, moved]);
    expect(planned).toBeDefined();
    expect(await clearPlannedSessions(db, id, '2026-12-05', true)).toBe(1);
  });
});

describe('exercises and attempts', () => {
  it('saves exercises in order and keeps every attempt', async () => {
    const id = await newPath();
    await roadmap(id);
    const [e1] = await addExercises(db, id, 'a', [
      {
        kind: 'coding',
        title: 'Add',
        prompt: 'Write add(a, b)',
        language: 'Python',
        spec: { entry: 'add', starterCode: 'def add(a, b):\n    pass', tests: [{ visible: true, input: 'add(1, 2)', expected: '3' }], solution: 'return a + b' },
      },
    ]);
    const [e2] = await addExercises(db, id, 'a', [{ kind: 'problem', title: 'Explain', prompt: 'Why?' }]);
    expect((await listExercises(db, { nodeId: 'a' })).map((e) => e.id)).toEqual([e1, e2]);
    expect(await getExercise(db, e1)).toMatchObject({ language: 'python', spec: { entry: 'add', tests: [{ visible: true, input: 'add(1, 2)', expected: '3' }] } });

    await saveExerciseAttempt(db, { exerciseId: e1, submission: 'x', result: { ran: true, testsRun: 1, testsPassed: 0 }, score: 0, passed: false });
    await new Promise((r) => setTimeout(r, 5));
    await saveExerciseAttempt(db, { exerciseId: e1, submission: 'y', result: { ran: true, testsRun: 1, testsPassed: 1 }, score: 1, passed: true, hintsUsed: 1 });
    const attempts = await listExerciseAttempts(db, { exerciseId: e1 });
    expect(attempts.map((a) => [a.submission, a.passed, a.hintsUsed])).toEqual([
      ['y', true, 1],
      ['x', false, 0],
    ]);
    expect(attempts[0]).toMatchObject({ pathId: id, nodeId: 'a', result: { testsPassed: 1 } });
  });

  it('refuses an attempt at an exercise that is gone', async () => {
    await expect(saveExerciseAttempt(db, { exerciseId: 'nope', submission: '', result: {}, score: 0, passed: false })).rejects.toThrow();
  });

  it('remembers the latest answer to a recommendation', async () => {
    const id = await newPath();
    await decide(db, id, 'skip:a', 'dismissed');
    await decide(db, id, 'skip:a', 'accepted');
    expect(await listDecisions(db, id)).toEqual(new Map([['skip:a', 'accepted']]));
  });
});

describe('sync', () => {
  it('queues every learning path table for sync', async () => {
    const id = await newPath();
    await roadmap(id);
    await addSessions(db, id, [{ nodeId: 'a', kind: 'learn', day: '2026-12-01', startMinute: 1080, minutes: 30 }]);
    const [ex] = await addExercises(db, id, 'a', [{ kind: 'problem', title: 'E', prompt: 'P' }]);
    await saveExerciseAttempt(db, { exerciseId: ex, submission: 's', result: {}, score: 0, passed: false });
    await decide(db, id, 'k', 'dismissed');
    const queued = await db.getAllAsync<{ table_name: string }>('SELECT DISTINCT table_name FROM sync_outbox ORDER BY table_name');
    expect(queued.map((r) => r.table_name)).toEqual(['exercise_attempts', 'learning_paths', 'path_decisions', 'path_exercises', 'path_nodes', 'path_sessions']);
  });
});

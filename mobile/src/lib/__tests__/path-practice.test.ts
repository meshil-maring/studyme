import type { SQLiteDatabase } from 'expo-sqlite';

import { createFolder, getFolder, getFolderPath } from '@/data/folders';
import { listNoteTabs } from '@/data/note-tabs';
import { getNote } from '@/data/notes';
import { createPathFolder, movePathFolder, pathFolder, saveGeneratedExercises, saveLesson } from '@/data/path-lessons';
import { addNodes, createPath, getNode, getPath, listExerciseAttempts, listExercises, recordReveal, retryExercise, saveExerciseAttempt, setNodeState } from '@/data/paths';
import {
  codeReviewRequest,
  defaultKinds,
  exercisesRequest,
  hasMoreHints,
  hintsShown,
  lessonRequest,
  markChoice,
  markCode,
  reviewText,
  studentView,
  verifyExercises,
  type GeneratedExercise,
} from '@/lib/path-practice';
import type { LearningPath, PathExercise, PathNode } from '@/lib/paths';
import { inProcessRunner } from '@/test-utils/js-runner';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const runner = inProcessRunner();

const twice: GeneratedExercise = {
  kind: 'coding',
  title: 'Double each',
  prompt: 'Write twice(xs) returning each number doubled.',
  language: 'javascript',
  difficulty: 'easy',
  spec: {
    entry: 'twice',
    starterCode: 'function twice(xs) {\n}',
    tests: [
      { visible: true, input: 'twice([1, 2])', expected: '[2, 4]' },
      { visible: true, input: 'twice([])', expected: '[]', label: 'empty list' },
      { visible: false, input: 'twice([-3])', expected: '[-6]', label: 'negatives' },
    ],
    solution: 'function twice(xs) { return xs.map((x) => x * 2); }',
    hints: ['Look at Array.map', 'Multiply each item by 2'],
  },
};

async function setup() {
  const pathId = await createPath(db, { title: 'JavaScript', goal: 'Web development', preferences: { codeLanguage: 'javascript', style: 'examples first' } });
  await addNodes(db, pathId, [
    { id: 'a', kind: 'topic', title: 'Arrays', description: 'Lists of values', objectives: ['Make an array'], details: { material: ['MDN Arrays'] } },
    { id: 'b', kind: 'topic', title: 'Array methods', prereqIds: ['a'] },
    { id: 'p', kind: 'project', title: 'Todo list', prereqIds: ['a', 'b'] },
  ]);
  return pathId;
}

const asExercise = (e: GeneratedExercise, id = 'e1'): PathExercise => ({ ...e, id, pathId: 'p', nodeId: 'b', position: 0, origin: 'ai', createdAt: '', updatedAt: '' });

describe('requests', () => {
  it('builds on the prerequisites the student finished, in the path language and style', async () => {
    const pathId = await setup();
    const path = (await getPath(db, pathId)) as LearningPath;
    await setNodeState(db, 'a', 'completed');
    const nodes = [(await getNode(db, 'a'))!, (await getNode(db, 'b'))!];
    expect(lessonRequest(path, nodes[1], nodes, 'simpler')).toEqual({
      path: { title: 'JavaScript', goal: 'Web development', level: 'beginner' },
      topic: { title: 'Array methods', description: '', objectives: [], material: [] },
      prerequisites: ['Arrays'],
      language: 'javascript',
      depth: 'simpler',
      style: 'examples first',
    });
  });

  it('asks for code practice on programming paths, a project for a project, and different exercises each time', async () => {
    const pathId = await setup();
    const path = (await getPath(db, pathId)) as LearningPath;
    const topic = (await getNode(db, 'b')) as PathNode;
    const project = (await getNode(db, 'p')) as PathNode;
    expect(defaultKinds(path, topic)).toEqual(['coding', 'mcq', 'mini_project']);
    expect(defaultKinds({ ...path, preferences: { ...path.preferences, codeLanguage: null } }, topic)).toEqual(['mcq', 'problem', 'assignment']);
    expect(exercisesRequest(path, project, { existing: [] })).toMatchObject({ kinds: ['project'], count: 1 });
    const request = exercisesRequest(path, topic, { existing: [asExercise(twice)], focus: 'Forgets empty lists', lesson: 'x'.repeat(30_000) });
    expect(request).toMatchObject({ avoid: ['Double each'], focus: 'Forgets empty lists', language: 'javascript' });
    expect(request.lesson).toHaveLength(18_000);
  });
});

describe('checking AI exercises', () => {
  it('keeps a coding exercise only if its own solution passes every test', async () => {
    const wrongTest = { ...twice, title: 'Wrong test', spec: { ...twice.spec, tests: [...twice.spec.tests!, { visible: false, input: 'twice([5])', expected: '[11]' }] } };
    const noSolution = { ...twice, title: 'No solution', spec: { ...twice.spec, solution: '' } };
    const java: GeneratedExercise = { ...twice, title: 'Java one', language: 'java' };
    const mcq: GeneratedExercise = { kind: 'mcq', title: 'Q', prompt: '?', language: null, difficulty: 'easy', spec: { options: ['a', 'b', 'c', 'd'], answer: 1 } };

    const { kept, dropped } = await verifyExercises([twice, wrongTest, noSolution, java, mcq], runner);
    expect(kept.map((e) => [e.title, e.spec.verified])).toEqual([
      ['Double each', true],
      ['Java one', false],
      ['Q', undefined],
    ]);
    expect(dropped).toBe(2);
  });
});

describe('marking', () => {
  it('marks code by running every test, without showing hidden ones', async () => {
    const exercise = asExercise(twice);
    expect(await markCode(exercise, 'function twice(xs) { return xs.map((x) => x + x); }', runner)).toMatchObject({ passed: true, score: 1 });

    const wrong = await markCode(exercise, 'function twice(xs) { return xs.length ? xs.map((x) => Math.abs(x) * 2) : null; }', runner);
    expect(wrong.passed).toBe(false);
    expect(wrong.score).toBeCloseTo(1 / 3);
    expect(wrong.result.failures).toEqual([
      { label: 'empty list', expected: '[]', got: 'null' },
      { label: 'Hidden test 3 (negatives)', expected: '', got: '' },
    ]);
  });

  it("says when the language can't be run here", async () => {
    expect(await markCode(asExercise({ ...twice, language: 'rust' }), 'fn main() {}', runner)).toMatchObject({ passed: false, result: { ran: false } });
  });

  it('marks multiple choice', () => {
    const q = asExercise({ kind: 'mcq', title: 'Q', prompt: '?', language: null, difficulty: 'easy', spec: { options: ['a', 'b'], answer: 1, explanation: 'Because b.' } });
    expect(markChoice(q, 1)).toEqual({ result: { feedback: 'Because b.' }, score: 1, passed: true });
    expect(markChoice(q, 0).passed).toBe(false);
  });

  it('sends the run results for AI feedback, and keeps the feedback as text', () => {
    const request = codeReviewRequest(asExercise(twice), 'code', { ran: true, testsRun: 3, testsPassed: 1, failures: [{ label: 'empty list', expected: '[]', got: 'null' }] }, 2);
    expect(request).toEqual({
      exercise: { title: 'Double each', prompt: twice.prompt, language: 'javascript' },
      code: 'code',
      run: { ran: true, testsRun: 3, testsPassed: 1, failures: [{ label: 'empty list', expected: '[]', got: 'null' }] },
      attempt: 2,
    });
    expect(reviewText({ summary: 'Nearly.', issues: [{ line: 1, problem: 'Returns null', why: 'for an empty list.' }], improvements: ['Use map'] })).toBe(
      'Nearly.\nWhat to fix:\n- Line 1: Returns null for an empty list.\nTo improve:\n- Use map',
    );
  });
});

describe('hints and the solution', () => {
  it('gives hints one at a time, and shows no answer, solution or hidden test before an attempt', () => {
    expect(hintsShown(twice.spec, 0)).toEqual([]);
    expect(hintsShown(twice.spec, 1)).toEqual(['Look at Array.map']);
    expect(hasMoreHints(twice.spec, 1)).toBe(true);
    expect(hasMoreHints(twice.spec, 2)).toBe(false);
    const view = studentView(asExercise(twice));
    expect(view.spec).not.toHaveProperty('solution');
    expect(view.spec.tests!.map((t) => t.input)).toEqual(['twice([1, 2])', 'twice([])']);
    expect(JSON.stringify(view)).not.toContain('xs.map');
  });
});

describe('saving lessons and exercises', () => {
  it("saves a lesson as a note in the path's folder, with its key points, and only starts the topic", async () => {
    await setup();
    const noteId = await saveLesson(db, 'a', { body: '## In simple words\nArrays hold values.', keyPoints: ['Zero-based', 'Ordered'] });
    const note = await getNote(db, noteId);
    expect(note).toMatchObject({ title: 'Arrays', createdBy: 'StudyMeAI AI' });
    expect((await listNoteTabs(db, noteId)).map((t) => [t.kind, t.body])).toEqual([['key_points', '- Zero-based\n- Ordered']]);
    expect(await getNode(db, 'a')).toMatchObject({ noteId, state: 'in_progress', completedAt: null });

    const folder = await getFolder(db, note!.folderId!);
    expect(folder!.name).toBe('JavaScript');
    expect((await getFolder(db, folder!.parentId!))!.name).toBe('Learning paths');
    // The next path's folder goes in the same "Learning paths" folder.
    const other = await createPath(db, { title: 'SQL', goal: 'Databases' });
    expect((await getFolder(db, await pathFolder(db, other)))!.parentId).toBe(folder!.parentId);
  });

  it('keeps lessons like files: the chosen folder › the path › a folder per stage', async () => {
    const school = await createFolder(db, { parentId: null, name: 'School' });
    const pathId = await createPath(db, { title: 'Python', goal: 'Learn Python' });
    await addNodes(db, pathId, [
      { id: 's1', kind: 'stage', title: 'Basics' },
      { id: 'm1', parentId: 's1', kind: 'module', title: 'Setup' },
      { id: 't1', parentId: 'm1', kind: 'topic', title: 'Installing Python' },
      { id: 's2', kind: 'stage', title: 'Data' },
      { id: 't2', parentId: 's2', kind: 'topic', title: 'Lists' },
    ]);
    await createPathFolder(db, pathId, school);
    const names = async (noteId: string) => (await getFolderPath(db, (await getNote(db, noteId))!.folderId)).map((f) => f.name);
    expect(await names(await saveLesson(db, 't1', { body: 'x', keyPoints: [] }))).toEqual(['School', 'Python', '1. Basics']);
    expect(await names(await saveLesson(db, 't2', { body: 'y', keyPoints: [] }))).toEqual(['School', 'Python', '2. Data']);

    // The whole folder moves, and new lessons still go in it.
    await movePathFolder(db, pathId, null);
    expect(await names((await getNode(db, 't1'))!.noteId!)).toEqual(['Python', '1. Basics']);
  });

  it("gives a second path with the same name its own folder", async () => {
    const a = await createPath(db, { title: 'Python', goal: 'One' });
    const b = await createPath(db, { title: 'Python', goal: 'Two' });
    const fa = await getFolder(db, await pathFolder(db, a));
    const fb = await getFolder(db, await pathFolder(db, b));
    expect([fa!.name, fb!.name]).toEqual(['Python', 'Python (2)']);
  });

  it('rewrites the same note when the lesson is made again, and never moves a finished topic back', async () => {
    await setup();
    const first = await saveLesson(db, 'a', { body: 'v1', keyPoints: ['one'] });
    await setNodeState(db, 'a', 'completed');
    const second = await saveLesson(db, 'a', { body: 'v2 simpler', keyPoints: ['uno'] });
    expect(second).toBe(first);
    expect((await getNote(db, first))!.body).toBe('v2 simpler');
    expect((await listNoteTabs(db, first)).map((t) => t.body)).toEqual(['- uno']);
    expect((await getNode(db, 'a'))!.state).toBe('completed');
  });

  it('counts a solve on their own again after "try again", but not before', async () => {
    await setup();
    const [id] = await saveGeneratedExercises(db, 'a', [{ ...twice, kind: 'problem', title: 'Explain', prompt: 'Why?' }]);
    const attempt = (passed: boolean) => saveExerciseAttempt(db, { exerciseId: id, submission: 'x', result: {}, score: passed ? 1 : 0, passed, seconds: 5 });
    await recordReveal(db, id, { solution: true });
    await attempt(true);
    await retryExercise(db, id);
    await attempt(true);
    expect((await listExerciseAttempts(db, { exerciseId: id })).map((a) => a.solutionSeen).sort()).toEqual([false, true]);
  });

  it('saves checked exercises on the topic', async () => {
    await setup();
    const { kept } = await verifyExercises([twice], runner);
    await saveGeneratedExercises(db, 'b', kept);
    expect(await listExercises(db, { nodeId: 'b' })).toEqual([expect.objectContaining({ title: 'Double each', language: 'javascript', spec: expect.objectContaining({ verified: true }) })]);

    // The same answer again (asked twice while it was being written) adds nothing; a new one does.
    await saveGeneratedExercises(db, 'b', [...kept, { ...kept[0], title: 'Another' }]);
    expect((await listExercises(db, { nodeId: 'b' })).map((x) => x.title)).toEqual(['Double each', 'Another']);
  });
});

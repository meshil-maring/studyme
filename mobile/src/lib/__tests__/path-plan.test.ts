import type { SQLiteDatabase } from 'expo-sqlite';

import { createPath, getPath, listNodes, savePlan, setNodeState } from '@/data/paths';
import { blockedBy, checkOrder, minutesPerWeek, planRequest, planToNodes, planTotals, removeTopic, weeksBetween, type PathPlan, type PlanTopic } from '@/lib/path-plan';
import { buildTree, DEFAULT_AVAILABILITY, inOrder, studyItems, tidyCriteria, type PathNode } from '@/lib/paths';
import { createTestDb } from '@/test-utils/test-db';

const topic = (key: string, title: string, prerequisites: string[] = [], kind: PlanTopic['kind'] = 'topic'): PlanTopic => ({
  key,
  kind,
  title,
  description: '',
  objectives: ['Use it'],
  prerequisites,
  minutes: 60,
  difficulty: 'easy',
  material: ['Docs'],
  activities: ['Exercises'],
});

const PLAN: PathPlan = {
  title: 'Python for data',
  summary: '',
  language: 'python',
  stages: [
    {
      title: 'Basics',
      description: '',
      milestone: 'Write a script that counts words',
      modules: [{ title: 'Syntax', description: '', topics: [topic('t1', 'Variables'), topic('t2', 'Loops', ['t1']), topic('t3', 'Word counter', ['t1', 't2'], 'project')] }],
    },
    { title: 'Data', description: '', milestone: '', modules: [{ title: 'pandas', description: '', topics: [topic('t4', 'DataFrames', ['t2'])] }] },
  ],
  fixes: { droppedTopics: 0, droppedPrereqs: 0, reordered: 0 },
};

describe('asking for a plan', () => {
  it('works out study time a week from the availability', () => {
    expect(minutesPerWeek({ ...DEFAULT_AVAILABILITY, days: [1, 3, 5], minutesPerDay: 60 })).toBe(180);
    // The daily time can't be more than the study times add up to.
    expect(minutesPerWeek({ ...DEFAULT_AVAILABILITY, days: [6], windows: [{ from: 600, to: 630 }], minutesPerDay: 90 })).toBe(30);
    // Two study times a day: an hour in the morning and an hour in the evening.
    expect(minutesPerWeek({ ...DEFAULT_AVAILABILITY, days: [1, 2], windows: [{ from: 660, to: 720 }, { from: 1140, to: 1200 }], minutesPerDay: 120 })).toBe(240);
  });

  it('counts whole weeks to the target date', () => {
    expect(weeksBetween('2026-12-01', '2026-12-07')).toBe(1);
    expect(weeksBetween('2026-12-01', '2026-12-08')).toBe(2);
    expect(weeksBetween('2026-12-01', null)).toBeUndefined();
    expect(weeksBetween('2026-12-01', '2025-01-01')).toBe(1);
  });

  it('builds the request, leaving out what the student left empty', () => {
    expect(
      planRequest({ goal: '  Learn SQL ', level: 'beginner', target: 'advanced', availability: { ...DEFAULT_AVAILABILITY, days: [1, 2] }, startDate: '2026-12-01', endDate: '2027-01-25', subject: ' ', syllabus: 'Joins' }),
    ).toEqual({ goal: 'Learn SQL', level: 'beginner', target: 'advanced', minutesPerWeek: 120, weeks: 8, syllabus: 'Joins' });
  });
});

describe('a plan as roadmap rows', () => {
  it('makes stages, modules, topics, projects and milestones, with prerequisites as row ids', () => {
    let n = 0;
    const nodes = planToNodes(PLAN, () => `id${++n}`);
    expect(nodes.map((x) => [x.kind, x.title])).toEqual([
      ['stage', 'Basics'],
      ['module', 'Syntax'],
      ['topic', 'Variables'],
      ['topic', 'Loops'],
      ['project', 'Word counter'],
      ['milestone', 'Write a script that counts words'],
      ['stage', 'Data'],
      ['module', 'pandas'],
      ['topic', 'DataFrames'],
    ]);
    const byTitle = new Map(nodes.map((x) => [x.title, x]));
    expect(byTitle.get('Word counter')!.prereqIds).toEqual([byTitle.get('Variables')!.id, byTitle.get('Loops')!.id]);
    expect(byTitle.get('DataFrames')!.prereqIds).toEqual([byTitle.get('Loops')!.id]);
    expect(byTitle.get('Variables')).toMatchObject({ estMinutes: 60, difficulty: 'easy', details: { material: ['Docs'], activities: ['Exercises'] } });
  });

  it('removes a topic from the preview, and with it what only it filled', () => {
    const without = removeTopic(PLAN, 't2');
    const topics = without.stages.flatMap((s) => s.modules.flatMap((m) => m.topics));
    expect(topics.map((t) => [t.key, t.prerequisites])).toEqual([
      ['t1', []],
      ['t3', ['t1']],
      ['t4', []],
    ]);
    expect(removeTopic(PLAN, 't4').stages.map((s) => s.title)).toEqual(['Basics']);
  });

  it('counts topics, projects and minutes', () => {
    expect(planTotals(PLAN)).toEqual({ topics: 3, projects: 1, minutes: 240 });
  });
});

describe('saving a plan', () => {
  let db: SQLiteDatabase;
  beforeEach(async () => {
    db = await createTestDb();
  });

  it('saves the roadmap in order, names the path and remembers the language', async () => {
    const id = await createPath(db, { title: 'Learning path', goal: 'Data analysis' });
    await savePlan(db, id, PLAN);
    const nodes = await listNodes(db, id);
    expect(studyItems(nodes).map((x) => x.title)).toEqual(['Variables', 'Loops', 'Word counter', 'DataFrames']);
    expect(checkOrder(nodes)).toEqual([]);
    expect(await getPath(db, id)).toMatchObject({ title: 'Python for data', preferences: { codeLanguage: 'python' } });
  });

  it("keeps the student's own name for the path", async () => {
    const id = await createPath(db, { title: 'My data course', goal: 'Data analysis' });
    await savePlan(db, id, PLAN);
    expect((await getPath(db, id))!.title).toBe('My data course');
  });

  it('never replaces a roadmap that is already there', async () => {
    const id = await createPath(db, { title: 'P', goal: 'G' });
    await savePlan(db, id, PLAN);
    const first = await listNodes(db, id);
    await setNodeState(db, first[2].id, 'completed');
    await expect(savePlan(db, id, PLAN)).rejects.toThrow(/already has a roadmap/);
    expect((await listNodes(db, id)).length).toBe(first.length);
  });
});

describe('order rules', () => {
  const node = (id: string, parentId: string | null, position: number, prereqIds: string[] = [], state: PathNode['state'] = 'not_started'): PathNode => ({
    id,
    pathId: 'p',
    parentId,
    kind: parentId ? 'topic' : 'module',
    position,
    title: id,
    description: '',
    objectives: [],
    prereqIds,
    details: { material: [], activities: [] },
    criteria: tidyCriteria({}),
    estMinutes: 30,
    difficulty: 'medium',
    state,
    noteId: null,
    origin: 'student',
    startedAt: null,
    completedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  });

  it('finds a prerequisite that is gone, one moved after the topic, and topics that need each other', () => {
    const nodes = [node('m', null, 0), node('a', 'm', 0, ['b']), node('b', 'm', 1, ['a']), node('c', 'm', 2, ['ghost'])];
    expect(inOrder(buildTree(nodes)).map((n) => n.id)).toEqual(['m', 'a', 'b', 'c']);
    expect(checkOrder(nodes)).toEqual([
      { kind: 'later', nodeId: 'a', prereqId: 'b' },
      { kind: 'missing', nodeId: 'c', prereqId: 'ghost' },
      { kind: 'loop', nodeIds: ['a', 'b'] },
    ]);
  });

  it('says what still comes first, counting skipped topics as out of the way', () => {
    const nodes = [node('a', null, 0, [], 'completed'), node('b', null, 1, [], 'skipped'), node('c', null, 2), node('d', null, 3, ['a', 'b', 'c'])];
    expect(blockedBy(nodes[3], nodes).map((n) => n.id)).toEqual(['c']);
  });
});

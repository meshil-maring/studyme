import {
  buildTree,
  completion,
  inOrder,
  studyItems,
  tidyAvailability,
  tidyCriteria,
  tidyPreferences,
  tidySpec,
  type PathNode,
} from '@/lib/paths';

const node = (id: string, parentId: string | null, position: number, kind: PathNode['kind'] = 'topic', state: PathNode['state'] = 'not_started'): PathNode => ({
  id,
  pathId: 'p',
  parentId,
  kind,
  position,
  title: id,
  description: '',
  objectives: [],
  prereqIds: [],
  details: { material: [], activities: [] },
  criteria: tidyCriteria({}),
  estMinutes: 30,
  difficulty: 'medium',
  state,
  noteId: null,
  origin: 'ai',
  startedAt: null,
  completedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});

describe('roadmap tree', () => {
  it('orders each level by position, parents before children', () => {
    const nodes = [node('t2', 'm1', 1), node('s1', null, 0, 'stage'), node('t1', 'm1', 0), node('m1', 's1', 0, 'module'), node('s2', null, 1, 'stage')];
    expect(inOrder(buildTree(nodes)).map((n) => n.id)).toEqual(['s1', 'm1', 't1', 't2', 's2']);
    expect(studyItems(nodes).map((n) => n.id)).toEqual(['t1', 't2']);
  });

  it('shows a node whose parent is missing, or in a loop, at the top instead of losing it', () => {
    const nodes = [node('orphan', 'gone', 0), node('x', 'y', 1), node('y', 'x', 2), node('self', 'self', 3)];
    expect(inOrder(buildTree(nodes)).map((n) => n.id).sort()).toEqual(['orphan', 'self', 'x', 'y']);
  });
});

describe('completion', () => {
  it('counts topics and projects done, leaving skipped ones out of the total', () => {
    const nodes = [
      node('s', null, 0, 'stage', 'completed'),
      node('a', 's', 0, 'topic', 'completed'),
      node('b', 's', 1, 'topic', 'skipped'),
      node('c', 's', 2, 'topic', 'in_progress'),
      node('p', 's', 3, 'project'),
    ];
    expect(completion(nodes)).toEqual({ done: 1, skipped: 1, total: 4, percent: 33 });
    expect(completion([]).percent).toBe(0);
  });
});

describe('tidying stored values', () => {
  it('keeps availability sensible', () => {
    expect(tidyAvailability({ days: [9, 1, 1, 0], from: 600, to: 500, minutesPerDay: 999 })).toMatchObject({
      days: [0, 1],
      from: 600,
      to: 660,
      minutesPerDay: 60,
    });
    expect(tidyAvailability('nonsense')).toMatchObject({ days: [1, 2, 3, 4, 5], minutesPerDay: 60 });
  });

  it('keeps practice a large share of the time', () => {
    expect(tidyPreferences({ practiceShare: 0 }).practiceShare).toBe(0.2);
    expect(tidyPreferences({ practiceShare: 0.6, sourceNoteIds: ['n1', 4, ''] })).toMatchObject({ practiceShare: 0.6, sourceNoteIds: ['n1'] });
  });

  it('keeps mastery criteria strict enough to mean something', () => {
    expect(tidyCriteria({ quizPercent: 10, revisionPercent: 101 })).toMatchObject({ quizPercent: 50, revisionPercent: 100 });
  });

  it('drops malformed tests from an exercise', () => {
    expect(tidySpec({ tests: [{ input: 'f(1)', expected: '2' }, { input: 3 }, 'x'], options: 'no' })).toEqual({
      tests: [{ visible: false, input: 'f(1)', expected: '2' }],
    });
  });
});

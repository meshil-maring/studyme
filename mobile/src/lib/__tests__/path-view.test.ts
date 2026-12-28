import type { SQLiteDatabase } from 'expo-sqlite';

import { addExercises, addNodes, createPath, getExercise, listExerciseAttempts, recordReveal, saveExerciseAttempt, setAttemptFeedback } from '@/data/paths';
import { pathMastery } from '@/lib/path-mastery';
import { clashWhen, clock, dayLabel, dayOptions, duration, missedRecap, nextItem, parseClock, pastDayLabel, pathStats, showTime, timeRange } from '@/lib/path-view';
import { setUses24Hour } from '@/lib/time-format';
import { missedDaysInARow } from '@/lib/path-schedule';
import { tidyCriteria, type ExerciseAttempt, type PathNode, type PathSession } from '@/lib/paths';
import { createTestDb } from '@/test-utils/test-db';

describe('typed times', () => {
  it('reads the ways people write a time', () => {
    const cases: [string, number][] = [
      ['17:30', 17 * 60 + 30],
      ['1730', 17 * 60 + 30],
      ['17.30', 17 * 60 + 30],
      ['17', 17 * 60],
      ['9:05', 9 * 60 + 5],
      ['930', 9 * 60 + 30],
      ['5:30 pm', 17 * 60 + 30],
      ['5pm', 17 * 60],
      ['7 am', 7 * 60],
      ['7AM', 7 * 60],
      ['12am', 0],
      ['12 pm', 12 * 60],
      ['11:00 a.m.', 11 * 60],
      ['24:00', 24 * 60],
      ['  08:15  ', 8 * 60 + 15],
    ];
    for (const [text, minutes] of cases) expect([text, parseClock(text)]).toEqual([text, minutes]);
  });

  it('refuses what is not a time', () => {
    for (const text of ['', 'abc', '25:00', '24:30', '17:60', '13pm', '0am', '17:5', '1:2:3', '-1']) {
      expect([text, parseClock(text)]).toEqual([text, null]);
    }
  });
});

describe('labels', () => {
  it('writes times, days and durations', () => {
    expect(clock(18 * 60 + 5)).toBe('18:05');
    expect(timeRange({ startMinute: 1080, minutes: 45 })).toBe('6:00 pm–6:45 pm');
    setUses24Hour(true);
    expect(timeRange({ startMinute: 1080, minutes: 45 })).toBe('18:00–18:45');
    expect(showTime(24 * 60)).toBe('24:00');
    setUses24Hour(false);
    expect(showTime(24 * 60)).toBe('12:00 am');
    expect(dayLabel('2026-12-07', '2026-12-07')).toBe('Today');
    expect(dayLabel('2026-12-08', '2026-12-07')).toBe('Tomorrow');
    expect(dayLabel('2026-12-06', '2026-12-07')).toBe('Yesterday');
    expect(dayLabel('2026-12-10', '2026-12-07')).toBe('Thu Dec 10');
    expect([duration(45), duration(60), duration(80)]).toEqual(['45 min', '1 h', '1 h 20 min']);
    expect(dayOptions('2026-12-07', 3).map((d) => d.label)).toEqual(['Today', 'Tomorrow', 'Wed Dec 9']);
  });
});

const node = (id: string, extra: Partial<PathNode> = {}): PathNode => ({
  id,
  pathId: 'p',
  parentId: null,
  kind: 'topic',
  position: 0,
  title: id,
  description: '',
  objectives: [],
  prereqIds: [],
  details: { material: [], activities: [] },
  criteria: tidyCriteria({}),
  estMinutes: 60,
  difficulty: 'medium',
  state: 'not_started',
  noteId: null,
  origin: 'ai',
  startedAt: null,
  completedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...extra,
});

let n = 0;
const session = (day: string, status: PathSession['status'], extra: Partial<PathSession> = {}): PathSession => ({
  id: `s${++n}`,
  pathId: 'p',
  nodeId: 'a',
  kind: 'learn',
  day,
  startMinute: 1080,
  minutes: 30,
  status,
  replacesId: null,
  edited: false,
  seconds: status === 'done' ? 1500 : 0,
  doneAt: null,
  createdAt: '',
  updatedAt: '',
  ...extra,
});

describe('path statistics', () => {
  const nodes = [
    node('s1', { kind: 'stage', position: 0 }),
    node('m1', { kind: 'module', parentId: 's1' }),
    node('a', { parentId: 'm1', state: 'completed', position: 0 }),
    node('b', { parentId: 'm1', state: 'skipped', position: 1 }),
    node('ms', { kind: 'milestone', parentId: 's1', position: 1 }),
    node('s2', { kind: 'stage', position: 1, title: 'Stage two' }),
    node('m2', { kind: 'module', parentId: 's2' }),
    node('c', { parentId: 'm2', position: 0 }),
    node('ms2', { kind: 'milestone', parentId: 's2', title: 'Build a scraper', position: 1 }),
  ];
  const attempt = (exerciseId: string, passed: boolean, solutionSeen = false) => ({ exerciseId, passed, solutionSeen }) as ExerciseAttempt;

  it('keeps completion apart from mastery, and counts the week honestly', () => {
    const sessions = [
      session('2026-12-01', 'done'),
      session('2026-12-02', 'missed'),
      session('2026-12-03', 'done'),
      session('2026-12-07', 'done', { seconds: 600 }),
      session('2026-12-07', 'planned', { startMinute: 1140 }),
      session('2026-12-08', 'planned'),
    ];
    const stats = pathStats({
      nodes,
      sessions,
      mastery: pathMastery([], new Date('2026-12-07')),
      attempts: [attempt('e1', false), attempt('e1', true), attempt('e2', true, true)],
      today: '2026-12-07',
    });
    // a done, b skipped (left out of the total), c open.
    expect(stats.completion).toMatchObject({ done: 1, skipped: 1, total: 3, percent: 50 });
    expect(stats.mastery).toMatchObject({ mastered: 0, percent: 0 });
    expect(stats.currentStage).toBe('Stage two');
    expect(stats.modules).toEqual({ done: 1, total: 2 });
    expect(stats.today).toEqual({ minutesStudied: 10, minutesPlanned: 60, sessionsDone: 1, sessionsPlanned: 2 });
    expect(stats.week).toEqual({ daysPlanned: 4, daysStudied: 3, minutes: 60, missed: 1 });
    // Solved after seeing the solution doesn't count as solved.
    expect(stats.exercises).toEqual({ attempted: 2, solved: 1, attempts: 3, passRate: 67 });
    expect(stats.upcoming.map((s) => s.day)).toEqual(['2026-12-07', '2026-12-08']);
    expect(stats.milestones.map((m) => m.title)).toEqual(['Build a scraper']);
    expect(nextItem(nodes)?.id).toBe('c');
  });
});

describe('hints, solutions and feedback', () => {
  let db: SQLiteDatabase;
  beforeEach(async () => {
    db = await createTestDb();
  });

  async function exercise() {
    const pathId = await createPath(db, { title: 'P', goal: 'G' });
    await addNodes(db, pathId, [{ id: 'a', kind: 'topic', title: 'A' }]);
    const [id] = await addExercises(db, pathId, 'a', [{ kind: 'problem', title: 'E', prompt: 'P', spec: { hints: ['h1', 'h2'], solution: 'S', rubric: ['x', 'y'] } }]);
    return id;
  }

  it('remembers hints and the solution being shown, and attempts after that never count as solved alone', async () => {
    const id = await exercise();
    await recordReveal(db, id, { hint: true });
    await saveExerciseAttempt(db, { exerciseId: id, submission: '1', result: {}, score: 0, passed: false });
    await recordReveal(db, id, { hint: true });
    await recordReveal(db, id, { hint: true }); // only two hints exist
    await recordReveal(db, id, { solution: true });
    await saveExerciseAttempt(db, { exerciseId: id, submission: '2', result: {}, score: 1, passed: true });
    expect((await getExercise(db, id))!.spec.revealed).toEqual({ hints: 2, solution: true });
    const [after, before] = await listExerciseAttempts(db, { exerciseId: id });
    expect([before.hintsUsed, before.solutionSeen]).toEqual([1, false]);
    expect([after.hintsUsed, after.solutionSeen]).toEqual([2, true]);
  });

  it('lists attempts saved in the same millisecond newest first, as they were saved', async () => {
    const id = await exercise();
    // A clock that stands still: every attempt is saved at the same time, so only the order they were
    // saved in can say which is newest.
    jest.useFakeTimers({
      now: new Date('2026-12-17T10:00:00.000Z'),
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    try {
      for (const n of ['1', '2', '3', '4', '5']) await saveExerciseAttempt(db, { exerciseId: id, submission: n, result: {}, score: 0, passed: false });
      const attempts = await listExerciseAttempts(db, { exerciseId: id });
      expect(new Set(attempts.map((a) => a.createdAt)).size).toBe(1);
      expect(attempts.map((a) => a.submission)).toEqual(['5', '4', '3', '2', '1']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('adds feedback to an attempt without changing its score', async () => {
    const id = await exercise();
    const attemptId = await saveExerciseAttempt(db, { exerciseId: id, submission: 's', result: { testsRun: 3, testsPassed: 1 }, score: 1 / 3, passed: false });
    await setAttemptFeedback(db, attemptId, 'Check the empty list.');
    const [a] = await listExerciseAttempts(db, { exerciseId: id });
    expect(a).toMatchObject({ passed: false, result: { testsRun: 3, testsPassed: 1, feedback: 'Check the empty list.' } });
    expect(a.score).toBeCloseTo(1 / 3);
  });
});

describe('missed sessions on Today', () => {
  const session = (id: string, day: string, status: PathSession['status'], nodeId: string | null, kind: PathSession['kind'] = 'learn', startMinute = 18 * 60): PathSession => ({
    id,
    pathId: 'p',
    nodeId,
    kind,
    day,
    startMinute,
    minutes: 30,
    status,
    replacesId: null,
    edited: false,
    seconds: 0,
    doneAt: null,
    createdAt: '',
    updatedAt: '',
  } as PathSession);

  it('is nothing when nothing was missed', () => {
    expect(missedRecap([session('a', '2026-12-03', 'done', 'x')], '2026-12-04')).toBeNull();
  });

  it('says where each missed session went: the same topic and kind first', () => {
    const recap = missedRecap(
      [
        session('m1', '2026-12-03', 'missed', 'x', 'learn'),
        session('m2', '2026-12-03', 'missed', 'y', 'quiz', 19 * 60),
        session('p1', '2026-12-04', 'planned', 'x', 'practice'),
        session('p2', '2026-12-05', 'planned', 'x', 'learn'),
        session('old', '2026-11-20', 'missed', 'z'),
      ],
      '2026-12-04',
    )!;
    expect(recap.yesterday).toBe(true);
    expect(recap.items.map((i) => [i.missed.id, i.movedTo?.id ?? null])).toEqual([
      ['m2', null],
      ['m1', 'p2'],
    ]);
  });

  it('groups them by day, newest first, then by path', () => {
    const other = (s: PathSession): PathSession => ({ ...s, pathId: 'q' });
    const recap = missedRecap(
      [
        session('a', '2026-12-02', 'missed', 'x'),
        other(session('b', '2026-12-03', 'missed', 'y', 'learn', 19 * 60)),
        session('c', '2026-12-03', 'missed', 'x'),
      ],
      '2026-12-04',
    )!;
    expect(recap.days.map((d) => [d.day, d.paths.map((p) => [p.pathId, p.items.map((i) => i.missed.id)])])).toEqual([
      ['2026-12-03', [['q', ['b']], ['p', ['c']]]],
      ['2026-12-02', [['p', ['a']]]],
    ]);
  });

  it('names recent days: yesterday, then the weekday, then the date a week back', () => {
    expect(pastDayLabel('2026-12-03', '2026-12-04')).toBe('Yesterday');
    expect(pastDayLabel('2026-12-02', '2026-12-04')).toBe('Wednesday');
    expect(pastDayLabel('2026-11-27', '2026-12-04')).toBe('Friday, Nov 27');
  });

  it('counts study days missed in a row, skipping days with nothing planned', () => {
    const days = [
      session('1', '2026-11-27', 'done', 'x'),
      session('2', '2026-11-30', 'missed', 'x'),
      session('3', '2026-12-02', 'missed', 'x'),
      session('4', '2026-12-02', 'skipped', 'x'),
      session('5', '2026-12-03', 'missed', 'x'),
    ];
    expect(missedDaysInARow(days, '2026-12-04')).toBe(3);
    expect(missedDaysInARow(days, '2026-12-04', '2026-12-01')).toBe(2);
    expect(missedDaysInARow([...days, session('6', '2026-12-02', 'done', 'x')], '2026-12-04')).toBe(1);
    expect(missedDaysInARow([...days, session('7', '2026-12-04', 'done', 'x')], '2026-12-04')).toBe(0);
  });

  it('knows when they were not all yesterday', () => {
    expect(missedRecap([session('m', '2026-12-01', 'missed', 'x')], '2026-12-04')!.yesterday).toBe(false);
  });
});

describe('clashWhen', () => {
  it('says the shared days (Monday first) and times', () => {
    expect(clashWhen({ days: [0, 3, 1], windows: [{ from: 19 * 60, to: 20 * 60 }] })).toBe('Mon, Wed, Sun · 7:00 pm–8:00 pm');
    expect(clashWhen({ days: [0, 1, 2, 3, 4, 5, 6], windows: [{ from: 7 * 60, to: 8 * 60 }, { from: 19 * 60, to: 20 * 60 }] })).toBe('Every day · 7:00 am–8:00 am, 7:00 pm–8:00 pm');
  });
});

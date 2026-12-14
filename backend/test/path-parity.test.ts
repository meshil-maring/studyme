import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import * as serverMastery from '../src/paths/mastery.ts';
import { planCalendar } from '../src/paths/calendar.ts';
import * as serverSchedule from '../src/paths/schedule.ts';
import * as serverSkip from '../src/paths/skip.ts';
import type { Availability, ExerciseAttempt, PathExercise, PathNode, PathSession, SessionKind } from '../src/paths/model.ts';

// The server's learning path rules are ports of the app's (src/paths/schedule.ts and mastery.ts).
// This runs the app's own code (mobile/src/lib) and the port on the same inputs, many of them
// made at random, and fails if they ever give different answers, so a change to one without the
// other is caught. (The app's files are loaded by path: the server never ships them.)

const appFile = (name: string) => fileURLToPath(new URL(`../../mobile/src/lib/${name}.ts`, import.meta.url));
type ScheduleModule = typeof serverSchedule;
type MasteryModule = typeof serverMastery;
type SkipModule = typeof serverSkip;
let app: { schedule: ScheduleModule; mastery: MasteryModule; skip: SkipModule };
beforeAll(async () => {
  app = {
    schedule: (await import(/* @vite-ignore */ appFile('path-schedule'))) as ScheduleModule,
    mastery: (await import(/* @vite-ignore */ appFile('path-mastery'))) as MasteryModule,
    skip: (await import(/* @vite-ignore */ appFile('path-skip'))) as SkipModule,
  };
});

/** A small seeded random number generator (mulberry32), so a failure can be repeated. */
function random(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(r: () => number, list: readonly T[]) => list[Math.floor(r() * list.length)];
const int = (r: () => number, min: number, max: number) => min + Math.floor(r() * (max - min + 1));
const KINDS: SessionKind[] = ['learn', 'practice', 'quiz', 'revision', 'project'];

function availability(r: () => number): Availability {
  const days = [0, 1, 2, 3, 4, 5, 6].filter(() => r() < 0.6);
  const from = int(r, 6, 18) * 60;
  const windows = r() < 0.5 ? [{ from, to: from + int(r, 3, 24) * 10 }] : [{ from: 7 * 60, to: 8 * 60 }, { from: from + 120, to: from + 120 + int(r, 6, 18) * 10 }];
  return { days: days.length ? days : [1], windows, minutesPerDay: int(r, 3, 24) * 10, breakMinutes: pick(r, [0, 5, 10, 15]), maxSessionMinutes: pick(r, [25, 45, 60, 90]) };
}

function node(r: () => number, i: number): PathNode {
  const state = pick(r, ['not_started', 'not_started', 'in_progress', 'completed', 'skipped'] as const);
  return {
    id: `n${i}`,
    pathId: 'p',
    parentId: null,
    kind: r() < 0.2 ? 'project' : 'topic',
    position: i,
    title: `Topic ${i}`,
    description: '',
    objectives: [],
    prereqIds: [],
    details: { material: [], activities: [] },
    criteria: { quizPercent: pick(r, [60, 80, 90]), exercisesPassed: r() < 0.8, revisionAfterDays: pick(r, [0, 3, 7]), revisionPercent: 70 },
    estMinutes: int(r, 1, 30) * 10,
    difficulty: 'medium',
    state,
    noteId: null,
    origin: 'ai',
    startedAt: null,
    completedAt: state === 'completed' ? '2026-11-20T10:00:00.000Z' : null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };
}

function sessionsFor(r: () => number, nodes: PathNode[]): PathSession[] {
  return nodes.flatMap((n, i) =>
    Array.from({ length: int(r, 0, 3) }, (_, j) => ({
      id: `s${i}-${j}`,
      pathId: 'p',
      nodeId: n.id,
      kind: pick(r, KINDS),
      day: `2026-11-${String(int(r, 10, 30)).padStart(2, '0')}`,
      startMinute: int(r, 36, 40) * 30,
      minutes: int(r, 2, 9) * 5,
      status: pick(r, ['planned', 'done', 'missed', 'skipped'] as const),
      replacesId: null,
      edited: r() < 0.2,
      seconds: int(r, 0, 3600),
      doneAt: null,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    })),
  );
}

describe('the server\'s scheduler matches the app\'s', () => {
  it('splits time the same way', () => {
    for (const [minutes, max] of [[0, 45], [7, 45], [90, 45], [125, 40], [480, 25], [61, 60]]) {
      expect(serverSchedule.chunk(minutes, max)).toEqual(app.schedule.chunk(minutes, max));
    }
  });

  it('plans the same calendar for 200 random paths', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = random(seed);
      const a = availability(r);
      const nodes = Array.from({ length: int(r, 1, 15) }, (_, i) => node(r, i));
      const sessions = sessionsFor(r, nodes);
      const share = pick(r, [0.2, 0.5, 0.8]);
      const work = serverSchedule.remainingWork(nodes, sessions, a, share);
      expect(work, `seed ${seed}`).toEqual(app.schedule.remainingWork(nodes, sessions, a, share));
      const input = {
        ...work,
        availability: a,
        startDay: '2026-12-01',
        notBefore: r() < 0.5 ? int(r, 0, 23) * 60 : undefined,
        busy: sessions.filter((s) => s.status === 'planned').map((s) => ({ ...s, day: `2026-12-0${int(r, 1, 9)}` })),
        load: new Map([['2026-12-02', int(r, 0, 60)]]),
        endDay: r() < 0.5 ? '2027-01-15' : null,
      };
      expect(serverSchedule.schedule(input), `seed ${seed}`).toEqual(app.schedule.schedule(input));
      expect(serverSchedule.pastPlanned(sessions, '2026-11-20', 600)).toEqual(app.schedule.pastPlanned(sessions, '2026-11-20', 600));
      expect(serverSchedule.findOverlaps(sessions)).toEqual(app.schedule.findOverlaps(sessions));
    }
  });
});

describe('steps the student skipped', () => {
  const at = '2026-11-20T10:00:00.000Z';

  it('leave out the same sessions as in the app', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = random(seed * 31);
      const a = availability(r);
      const share = pick(r, [0.2, 0.5, 0.8]);
      const nodes = Array.from({ length: int(r, 1, 10) }, (_, i) => {
        const skipped = { ...(r() < 0.4 ? { learn: at } : {}), ...(r() < 0.4 ? { practise: at } : {}), ...(r() < 0.4 ? { quiz: at } : {}) };
        return { ...node(r, i), noteId: r() < 0.3 ? 'note' : null, details: { material: [], activities: [], skipped } };
      });
      for (const n of nodes) expect(serverSkip.skippedSteps(n), `seed ${seed}`).toEqual(app.skip.skippedSteps(n));
      expect(serverSkip.skippedSessions(nodes, a, share), `seed ${seed}`).toEqual(app.skip.skippedSessions(nodes, a, share));
    }
  });

  it('are not planned again by the server', () => {
    const r = random(5);
    const topic = { ...node(r, 0), kind: 'topic' as const, state: 'not_started' as const, estMinutes: 120, completedAt: null };
    const kinds = (details: PathNode['details']) =>
      new Set(
        planCalendar({
          pathId: 'p',
          availability: { days: [0, 1, 2, 3, 4, 5, 6], windows: [{ from: 18 * 60, to: 20 * 60 }], minutesPerDay: 120, breakMinutes: 10, maxSessionMinutes: 45 },
          practiceShare: 0.5,
          endDate: null,
          nodes: [{ ...topic, details }],
          sessionRows: [],
          sessions: [],
          others: [],
          today: '2026-12-01',
          nowMinute: 600,
          at,
        }).added.map((s) => s.kind),
      );
    expect(kinds({ material: [], activities: [] })).toEqual(new Set(['learn', 'practice', 'quiz', 'revision']));
    expect(kinds({ material: [], activities: [], skipped: { learn: at } })).toEqual(new Set(['practice', 'quiz', 'revision']));
    expect(kinds({ material: [], activities: [], skipped: { quiz: at } })).toEqual(new Set(['learn', 'practice']));
  });
});

describe('the server\'s mastery rules match the app\'s', () => {
  it('judges the same for 300 random topics', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    for (let seed = 1; seed <= 300; seed++) {
      const r = random(seed * 7919);
      const n = node(r, 0);
      const exercises: PathExercise[] = Array.from({ length: int(r, 0, 4) }, (_, i) => ({
        id: `x${i}`,
        pathId: 'p',
        nodeId: n.id,
        kind: pick(r, ['mcq', 'coding', 'problem', 'assignment', 'mini_project', 'project'] as const),
        title: `Exercise ${i}`,
        prompt: '',
        language: 'python',
        spec: r() < 0.2 ? { verified: false } : {},
        difficulty: 'medium',
        position: i,
        origin: 'ai',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      }));
      const attempts: ExerciseAttempt[] = exercises.flatMap((x) =>
        Array.from({ length: int(r, 0, 4) }, (_, j) => ({
          id: `${x.id}-${j}`,
          exerciseId: x.id,
          pathId: 'p',
          nodeId: n.id,
          score: r(),
          passed: r() < 0.5,
          hintsUsed: int(r, 0, 2),
          solutionSeen: r() < 0.2,
          seconds: 60,
          createdAt: `2026-11-${String(int(r, 10, 28)).padStart(2, '0')}T10:00:00.000Z`,
        })),
      );
      const quizAttempts = Array.from({ length: int(r, 0, 4) }, (_, i) => {
        const total = int(r, 4, 10);
        return {
          id: `qa${i}`,
          quizId: 'q1',
          mode: (r() < 0.8 ? 'all' : 'wrong') as 'all' | 'wrong',
          responses: Array.from({ length: total }, (_, k) => ({ questionId: `q${k}`, mark: pick(r, ['correct', 'partial', 'wrong'] as const) })),
          score: int(r, 0, total),
          total,
          startedAt: `2026-11-${String(10 + i * 3).padStart(2, '0')}T09:00:00.000Z`,
          finishedAt: `2026-11-${String(10 + i * 3).padStart(2, '0')}T09:30:00.000Z`,
        };
      });
      const evidence = {
        node: n,
        quizzes: [{ id: 'q1', questions: Array.from({ length: 10 }, (_, k) => ({ id: `q${k}`, question: `Question ${k}` })) }],
        quizAttempts,
        exercises,
        attempts,
        sessions: sessionsFor(r, [n]),
        reviews: Array.from({ length: int(r, 0, 8) }, () => ({ day: `2026-11-${String(int(r, 10, 30)).padStart(2, '0')}`, rating: pick(r, ['hard', 'ok', 'easy'] as const) })),
        // Time on the topic outside its sessions: sometimes none given, as from an app before study time.
        ...(r() < 0.3 ? {} : { outsideSeconds: int(r, 0, 5400) }),
      };
      expect(serverMastery.topicMastery(evidence, now), `seed ${seed}`).toEqual(app.mastery.topicMastery(evidence, now));
    }
  });
});

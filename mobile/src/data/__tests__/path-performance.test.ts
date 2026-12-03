// A big learning path with a long history: 80 topics over 8 stages, a calendar of a few hundred
// sessions with half of them studied, hundreds of quiz and exercise attempts, and a thousand card
// reviews. The work done when a path screen opens, the app comes to the front, or a calendar is
// planned again must stay quick on a phone; the limits here are generous for a test machine.
import type { SQLiteDatabase } from 'expo-sqlite';

import { createCard } from '@/data/cards';
import { saveReview } from '@/data/events';
import { pathProgress } from '@/data/path-adapt';
import { catchUp, planCalendar, startPath } from '@/data/path-calendar';
import { pathDeck } from '@/data/path-integration';
import { addExercises, addNodes, createPath, finishSession, getPath, listExerciseAttempts, listNodes, listSessions, saveExerciseAttempt, setNodeState, updateNode, type NewNode } from '@/data/paths';
import { createNote } from '@/data/notes';
import { createQuiz, saveAttempt } from '@/data/quizzes';
import { dayKey } from '@/lib/dates';
import { journeyContext, pathSnapshot } from '@/lib/path-assistant';
import { findOverlaps } from '@/lib/path-schedule';
import { pathStats } from '@/lib/path-view';
import type { QuizQuestion } from '@/lib/quiz';
import { createTestDb } from '@/test-utils/test-db';

jest.setTimeout(120_000);

const START = new Date(2026, 0, 5, 17, 0); // a Monday
const AVAIL = { days: [1, 2, 3, 4, 5, 6], windows: [{ from: 17 * 60, to: 22 * 60 }], minutesPerDay: 120, breakMinutes: 10, maxSessionMinutes: 45 };
const QUESTIONS: QuizQuestion[] = Array.from({ length: 10 }, (_, i) => ({ id: `q${i + 1}`, type: 'true_false', question: `Statement ${i + 1}`, answer: true, explanation: '' }));

let db: SQLiteDatabase;
let pathId: string;

async function timed<T>(label: string, limitMs: number, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const result = await work();
  const ms = performance.now() - started;
  // Printed so a slow-down shows before it fails.
  console.log(`${label}: ${Math.round(ms)} ms (limit ${limitMs})`);
  expect(ms).toBeLessThan(limitMs);
  return result;
}

beforeAll(async () => {
  db = await createTestDb();
  pathId = await createPath(db, { title: 'Big path', goal: 'Everything', availability: AVAIL, preferences: { practiceShare: 0.5 } });
  const nodes: NewNode[] = [];
  for (let s = 0; s < 8; s++) {
    nodes.push({ id: `s${s}`, kind: 'stage', title: `Stage ${s}`, position: s });
    for (let m = 0; m < 2; m++) {
      nodes.push({ id: `m${s}.${m}`, parentId: `s${s}`, kind: 'module', title: `Module ${s}.${m}`, position: m });
      for (let t = 0; t < 5; t++) {
        const id = `t${s}.${m}.${t}`;
        nodes.push({ id, parentId: `m${s}.${m}`, kind: t === 4 ? 'project' : 'topic', title: `Topic ${id}`, position: t, estMinutes: 90, prereqIds: t > 0 ? [`t${s}.${m}.${t - 1}`] : [] });
      }
    }
  }
  await addNodes(db, pathId, nodes);
  await startPath(db, pathId, START);

  // Half the calendar studied; lessons, quizzes, exercises and cards for the first 40 topics.
  const sessions = await listSessions(db, pathId);
  for (const s of sessions.slice(0, Math.floor(sessions.length / 2))) await finishSession(db, s.id, s.minutes * 60);
  const deckId = await pathDeck(db, pathId);
  const topics = (await listNodes(db, pathId)).filter((n) => n.kind === 'topic' || n.kind === 'project').slice(0, 40);
  for (const [i, topic] of topics.entries()) {
    await setNodeState(db, topic.id, 'completed');
    const noteId = await createNote(db, null, { title: topic.title, style: 'plain', body: 'Lesson text. '.repeat(50) });
    await updateNode(db, topic.id, { noteId });
    const quizId = await createQuiz(db, { title: topic.title, source: { kind: 'path_topic', pathId, nodeId: topic.id, noteId, title: topic.title }, difficulty: 'medium', questions: QUESTIONS });
    for (let a = 0; a < 7; a++) {
      await saveAttempt(db, {
        quizId,
        mode: 'all',
        responses: QUESTIONS.map((q, k) => ({ questionId: q.id, given: true, mark: (k + a + i) % 4 === 0 ? 'wrong' : 'correct' })),
        score: 7,
        total: 10,
        startedAt: new Date().toISOString(),
      });
    }
    const ids = await addExercises(db, pathId, topic.id, Array.from({ length: 3 }, (_, k) => ({ kind: 'problem' as const, title: `Exercise ${k}`, prompt: 'p', spec: { rubric: ['a', 'b'] } })));
    for (const id of ids) for (let a = 0; a < 3; a++) await saveExerciseAttempt(db, { exerciseId: id, submission: 's', result: {}, score: a === 2 ? 1 : 0, passed: a === 2 });
    for (let c = 0; c < 2; c++) {
      const cardId = await createCard(db, deckId, { front: `${topic.title} ${c}`, back: 'b', noteId });
      for (let r = 0; r < 12; r++) await saveReview(db, { id: `${cardId}:${r}`, cardId, deckId, rating: r % 3 === 0 ? 'hard' : 'ok' }, new Date(2026, 0, 6 + r));
    }
  }
});

describe('a big learning path', () => {
  it('has the history the checks below are about', async () => {
    expect((await listNodes(db, pathId)).length).toBe(8 + 16 + 80);
    expect((await listSessions(db, pathId)).length).toBeGreaterThan(400);
    expect((await listExerciseAttempts(db, { pathId })).length).toBe(40 * 3 * 3);
  });

  it('works out mastery and suggestions quickly', async () => {
    const { mastery, recommendations } = await timed('pathProgress', 3000, () => pathProgress(db, pathId, START));
    expect(mastery.topics.size).toBe(80);
    expect(recommendations.length).toBeLessThanOrEqual(5);
  });

  it('works out the screen numbers and what the AI is told quickly', async () => {
    const [path, nodes, sessions, attempts, { mastery }] = await Promise.all([
      getPath(db, pathId),
      listNodes(db, pathId),
      listSessions(db, pathId),
      listExerciseAttempts(db, { pathId }),
      pathProgress(db, pathId, START),
    ]);
    const stats = await timed('pathStats', 500, async () => pathStats({ nodes, sessions, mastery, attempts, today: dayKey(START) }));
    expect(stats.completion.total).toBe(80);
    const journey = await timed('journeyContext', 200, async () => journeyContext({ path: path!, nodes, sessions, mastery, today: dayKey(START) }));
    expect(journey.length).toBeLessThanOrEqual(5500);
    const snapshot = await timed('pathSnapshot', 200, async () => pathSnapshot({ path: path!, nodes, stats, mastery }));
    expect(JSON.stringify(snapshot).length).toBeLessThanOrEqual(20_000);
  });

  it('plans the calendar again quickly, without overlaps, keeping history', async () => {
    const before = await listSessions(db, pathId);
    const done = before.filter((s) => s.status === 'done').length;
    // Two weeks after it started, with nothing studied since: many sessions were missed.
    await timed('planCalendar after missed sessions', 5000, () => planCalendar(db, pathId, new Date(2026, 0, 19, 9, 0)));
    const after = await listSessions(db, pathId);
    expect(after.filter((s) => s.status === 'done').length).toBe(done);
    expect(findOverlaps(after.filter((s) => s.status === 'planned' || s.status === 'done'))).toEqual([]);
  });

  it('catches up on opening the app quickly when nothing was missed', async () => {
    await timed('catchUp with nothing missed', 1000, () => catchUp(db, new Date(2026, 0, 19, 9, 5)));
  });
});

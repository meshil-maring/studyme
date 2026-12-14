import type { SQLiteDatabase } from 'expo-sqlite';

import { createCard } from '@/data/cards';
import { createDeck } from '@/data/decks';
import { saveReview } from '@/data/events';
import { applyRecommendation, completeRecommendation, dismissRecommendation, pathProgress } from '@/data/path-adapt';
import { calendarOverlaps, planCalendar, startPath } from '@/data/path-calendar';
import { saveLesson } from '@/data/path-lessons';
import { skipStep } from '@/data/path-skip';
import { addExercises, addNodes, createPath, getNode, listDecisions, listSessions, saveExerciseAttempt, setNodeState } from '@/data/paths';
import { createQuiz, saveAttempt } from '@/data/quizzes';
import type { Recommendation } from '@/lib/path-adapt';
import type { QuizQuestion } from '@/lib/quiz';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

// Monday 7 December 2026, 5 pm.
const MONDAY_5PM = new Date(2026, 11, 7, 17, 0);
const at = (days: number, hour = 17) => new Date(2026, 11, 7 + days, hour, 0);
const AVAIL = { days: [1, 2, 3, 4, 5], windows: [{ from: 18 * 60, to: 21 * 60 }], minutesPerDay: 90, breakMinutes: 10, maxSessionMinutes: 45 };

const QUESTIONS: QuizQuestion[] = [
  { id: 'q1', type: 'true_false', question: 'range(3) gives 0, 1, 2', answer: true, explanation: '' },
  { id: 'q2', type: 'true_false', question: 'while loops never end', answer: false, explanation: '' },
];

async function setup() {
  const pathId = await createPath(db, { title: 'Python', goal: 'Learn Python', availability: AVAIL });
  await addNodes(db, pathId, [
    { id: 'a', kind: 'topic', title: 'Loops', estMinutes: 120 },
    { id: 'b', kind: 'topic', title: 'Functions', estMinutes: 120, prereqIds: ['a'] },
  ]);
  await startPath(db, pathId, MONDAY_5PM);
  await saveLesson(db, 'a', { body: '## In simple words\nLoops repeat.', keyPoints: ['Repeat'] });
  const quizId = await createQuiz(db, { title: 'Loops quiz', source: { kind: 'path_topic', pathId, nodeId: 'a', noteId: null, title: 'Loops' }, difficulty: 'medium', questions: QUESTIONS });
  const [exerciseId] = await addExercises(db, pathId, 'a', [{ kind: 'problem', title: 'Count down', prompt: 'Explain a countdown loop', spec: { rubric: ['Uses a loop', 'Stops at 0'] } }]);
  return { pathId, quizId, exerciseId };
}

const takeQuiz = (quizId: string, marks: ('correct' | 'wrong')[]) =>
  saveAttempt(db, {
    quizId,
    mode: 'all',
    responses: marks.map((mark, i) => ({ questionId: `q${i + 1}`, given: true, mark })),
    score: marks.filter((m) => m === 'correct').length,
    total: marks.length,
    startedAt: new Date().toISOString(),
  });

describe('progress from real data', () => {
  it("reads quizzes, exercises and the lesson's cards for each topic", async () => {
    const { pathId, quizId, exerciseId } = await setup();
    await takeQuiz(quizId, ['correct', 'correct']);
    await saveExerciseAttempt(db, { exerciseId, submission: 'for i in range(3, 0, -1)', result: {}, score: 1, passed: true });
    const lesson = (await getNode(db, 'a'))!.noteId!;
    const deckId = await createDeck(db, { name: 'Python' });
    const cardId = await createCard(db, deckId, { front: 'range(3)?', back: '0, 1, 2', noteId: lesson });
    await saveReview(db, { id: 'r1', cardId, deckId, rating: 'hard' });

    const { mastery } = await pathProgress(db, pathId);
    expect(mastery.topics.get('a')).toMatchObject({ level: 'passed', quiz: { best: 100 }, exercises: { required: 1, solved: 1 }, cards: { reviews: 1, hard: 1 } });
    expect(mastery.topics.get('b')).toMatchObject({ level: 'not_started' });
    // Only quizzes on this path's topics count.
    const other = await createQuiz(db, { title: 'Other', source: { kind: 'note', id: lesson, title: 'Loops' }, difficulty: 'easy', questions: QUESTIONS });
    await takeQuiz(other, ['wrong', 'wrong']);
    expect((await pathProgress(db, pathId)).mastery.topics.get('a')!.quiz.attempts).toBe(1);
  });

  it('recommends help from struggling results, and stops once answered', async () => {
    const { pathId, quizId } = await setup();
    await takeQuiz(quizId, ['wrong', 'correct']);
    await takeQuiz(quizId, ['wrong', 'wrong']);
    // Monday evening: topic A's first revision is planned for Tuesday, so none is offered.
    const { recommendations } = await pathProgress(db, pathId, MONDAY_5PM);
    expect(recommendations.map((r) => r.type)).toEqual(['extra_practice', 'explain_simpler', 'ease_next']);
    expect(recommendations[0].focus).toContain('range(3) gives 0, 1, 2');

    await dismissRecommendation(db, pathId, recommendations[1].key);
    await completeRecommendation(db, pathId, recommendations[0].key);
    expect((await pathProgress(db, pathId, MONDAY_5PM)).recommendations.map((r) => r.type)).toEqual(['ease_next']);
    expect([...(await listDecisions(db, pathId)).values()].sort()).toEqual(['accepted', 'dismissed']);
  });
});

describe('carrying out recommendations', () => {
  const rec = (type: Recommendation['type'], nodeId: string | null = 'a'): Recommendation => ({ key: `${type}:${nodeId}:test`, type, nodeId, title: '', reason: '' });

  it('adds a revision session in the next free slot, clear of everything else', async () => {
    const { pathId } = await setup();
    const before = await listSessions(db, pathId);
    expect(await applyRecommendation(db, pathId, rec('schedule_revision'), at(1, 9))).toEqual({ done: true, calendar: undefined });
    const added = (await listSessions(db, pathId)).filter((s) => !before.some((b) => b.id === s.id));
    // Tuesday is already full (topic B's work and A's first revision), so it goes on Wednesday.
    expect(added).toEqual([expect.objectContaining({ nodeId: 'a', kind: 'revision', day: '2026-12-09', status: 'planned' })]);
    expect(await calendarOverlaps(db, '2026-12-01', '2027-12-31')).toEqual([]);
    // No day goes over the daily time.
    const perDay = new Map<string, number>();
    for (const s of await listSessions(db, pathId)) perDay.set(s.day, (perDay.get(s.day) ?? 0) + s.minutes);
    expect(Math.max(...perDay.values())).toBeLessThanOrEqual(AVAIL.minutesPerDay);
    expect((await listDecisions(db, pathId)).get('schedule_revision:a:test')).toBe('accepted');
  });

  it("moves on from a topic: its practice is skipped (kept as history), it's completed, and its revisions stay", async () => {
    const { pathId } = await setup();
    const practice = (await listSessions(db, pathId)).filter((s) => s.nodeId === 'a' && s.kind !== 'revision' && s.status === 'planned');
    expect(practice.length).toBeGreaterThan(0);
    await applyRecommendation(db, pathId, rec('skip_ahead'), MONDAY_5PM);
    const after = await listSessions(db, pathId);
    for (const s of practice) expect(after.find((x) => x.id === s.id)!.status).toBe('skipped');
    expect((await getNode(db, 'a'))!.state).toBe('completed');
    expect(after.filter((s) => s.nodeId === 'a' && s.kind === 'revision' && s.status === 'planned').length).toBeGreaterThan(0);
    expect(after.filter((s) => s.nodeId === 'a' && s.status === 'planned' && s.kind !== 'revision')).toEqual([]);
  });

  it('drops extra revisions of a mastered topic, keeping the first', async () => {
    const { pathId } = await setup();
    const revisions = () => listSessions(db, pathId).then((all) => all.filter((s) => s.nodeId === 'a' && s.kind === 'revision'));
    expect((await revisions()).filter((s) => s.status === 'planned')).toHaveLength(3);
    await applyRecommendation(db, pathId, rec('trim_revision'), MONDAY_5PM);
    expect((await revisions()).map((s) => s.status)).toEqual(['planned', 'skipped', 'skipped']);
    // Planning again later doesn't bring them back.
    await planCalendar(db, pathId, at(1, 9));
    expect((await revisions()).filter((s) => s.status === 'planned')).toHaveLength(1);
  });

  it('leaves AI recommendations to the screen', async () => {
    const { pathId } = await setup();
    expect(await applyRecommendation(db, pathId, rec('extra_practice'))).toEqual({ done: false, needsAi: 'extra_practice' });
    expect((await listDecisions(db, pathId)).size).toBe(0);
  });
});

describe('steps the student skipped', () => {
  it('are not suggested again', async () => {
    const { pathId } = await setup();
    await setNodeState(db, 'b', 'completed');
    const about = async () => (await pathProgress(db, pathId)).recommendations.filter((r) => r.nodeId === 'b').map((r) => r.type);
    expect(await about()).toEqual(['take_quiz', 'try_exercises']);
    await skipStep(db, 'b', 'quiz', { now: MONDAY_5PM });
    expect(await about()).toEqual(['try_exercises']);
    await skipStep(db, 'b', 'practise', { now: MONDAY_5PM });
    expect(await about()).toEqual([]);
  });
});

describe('finished topics keep their revision', () => {
  it('keeps planning revision for a topic marked completed when the calendar is made again', async () => {
    const { pathId } = await setup();
    await setNodeState(db, 'a', 'completed');
    await planCalendar(db, pathId, at(1, 9));
    const planned = (await listSessions(db, pathId)).filter((s) => s.nodeId === 'a' && s.status === 'planned');
    expect(planned.map((s) => s.kind)).toEqual(['revision', 'revision', 'revision']);
  });
});

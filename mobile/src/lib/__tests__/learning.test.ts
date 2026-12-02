import type { Quiz } from '@/data/quizzes';
import { addDays, dayKey } from '@/lib/dates';
import { change, learningSnapshot, nextActions } from '@/lib/learning';
import type { QuizAttempt, QuizQuestion } from '@/lib/quiz';
import { quizOverview, quizTopics, quizzesInDays, quizzesToRetry, scorePercent } from '@/lib/quiz-stats';
import { activity, card, deck, review, studyData } from '@/test-utils/study-data';

const today = new Date(2026, 11, 2, 12);
const key = (offset: number) => dayKey(addDays(today, offset));
const at = (offset: number) => addDays(today, offset).toISOString();

const questions = (n: number): QuizQuestion[] =>
  Array.from({ length: n }, (_, i) => ({ id: `q${i + 1}`, type: 'true_false' as const, question: `Q${i}`, answer: true, explanation: '' }));

const quiz = (id: string, title: string, n = 10): Quiz => ({
  id,
  title: `${title} quiz`,
  source: { kind: 'note', id: `n-${id}`, title },
  difficulty: 'medium',
  questions: questions(n),
  createdBy: null,
  createdAt: at(-30),
  updatedAt: at(-30),
});

const attempt = (quizId: string, finishedAt: string, right: number, total = 10, mode: 'all' | 'wrong' = 'all'): QuizAttempt => ({
  id: `${quizId}-${finishedAt}-${mode}`,
  quizId,
  mode,
  responses: Array.from({ length: total }, (_, i) => ({ questionId: `q${i + 1}`, given: true, mark: i < right ? 'correct' : 'wrong' })),
  score: right,
  total,
  startedAt: finishedAt,
  finishedAt,
});

describe('quiz statistics', () => {
  const data = {
    quizzes: [quiz('a', 'Cells'), quiz('b', 'Atoms')],
    attempts: [
      attempt('a', at(-10), 4),
      attempt('a', at(-1), 9),
      // A retry of 3 missed questions, all right: not a score.
      attempt('a', at(0), 3, 3, 'wrong'),
      attempt('b', at(-2), 2, 5),
    ],
  };

  it('scores full attempts only', () => {
    expect(quizOverview(data)).toEqual({ quizzes: 2, attempts: 3, retries: 1, questionsAnswered: 25, percent: 60, best: 90 });
    expect(scorePercent([])).toBeNull();
  });

  it('gives each topic its score, standing and improvement', () => {
    expect(quizTopics(data)).toEqual([
      { name: 'Cells', quizIds: ['a'], attempts: 2, questionsAnswered: 20, percent: 65, standing: 'steady', first: 40, latest: 90 },
      // Only 5 answers: too few to call it weak.
      { name: 'Atoms', quizIds: ['b'], attempts: 1, questionsAnswered: 5, percent: 40, standing: 'not-enough', first: null, latest: null },
    ]);
  });

  it('counts the last 7 days and the 7 before', () => {
    expect(quizzesInDays(data, today, 7)).toEqual({ attempts: 2, percent: 73 });
    expect(quizzesInDays(data, today, 7, 7)).toEqual({ attempts: 1, percent: 40 });
  });

  it('lists quizzes with questions still to get right', () => {
    // Cells: the last full attempt missed q10, and the retry didn't ask it. Atoms: q3 to q5 missed.
    expect(quizzesToRetry(data).map((q) => [q.quiz.id, q.questions])).toEqual([
      ['b', 3],
      ['a', 1],
    ]);
  });
});

describe('learningSnapshot', () => {
  const study = studyData({
    activity: activity([key(0), 10, 1200], [key(-1), 5, 600], [key(-8), 5, 900]),
    decks: [deck('d1', 'Biology'), deck('d2', 'Physics')],
    cards: [card('c1', 'd1'), card('c2', 'd2')],
    reviews: [
      // Biology: 10 of 10 remembered → strong.
      ...Array.from({ length: 10 }, (_, i) => review(key(-i), 'easy', 'c1', 'd1')),
      // Physics: 2 of 10 → needs work.
      ...Array.from({ length: 10 }, (_, i) => review(key(-i), i < 2 ? 'ok' : 'hard', 'c2', 'd2')),
    ],
  });
  const quizzes = { quizzes: [quiz('a', 'Cells')], attempts: [attempt('a', at(-1), 3), attempt('a', at(-9), 1)] };
  const snapshot = learningSnapshot(study, quizzes, today);

  it('sorts subjects and quiz topics into strong and weak by the fixed thresholds', () => {
    expect(snapshot.strong.map((t) => [t.kind, t.name, t.percent])).toEqual([['subject', 'Biology', 100]]);
    expect(snapshot.weak.map((t) => [t.kind, t.name, t.percent, t.basis])).toEqual([
      ['subject', 'Physics', 20, '10 card reviews'],
      ['quiz', 'Cells', 20, '20 quiz questions'],
    ]);
  });

  it('compares the last 7 days with the 7 before', () => {
    expect(snapshot.thisWeek).toMatchObject({ daysStudied: 2, minutes: 30, quizzes: 1, quizPercent: 30 });
    expect(snapshot.lastWeek).toMatchObject({ daysStudied: 1, minutes: 15, quizzes: 1, quizPercent: 10 });
    expect(snapshot.quizProgress).toEqual([{ name: 'Cells', first: 10, latest: 30 }]);
    expect(snapshot.consistency.daysStudiedLast14).toBe(3);
  });

  it('suggests retrying quiz questions and the weak quiz topic', () => {
    const titles = nextActions(study, snapshot, today).map((t) => t.title);
    expect(titles).toContain('Retry 7 questions in Cells quiz');
    expect(titles).toContain('Test yourself on Cells again');
  });
});

describe('change', () => {
  it('says how a number moved since last week', () => {
    expect(change(5, 3)).toBe('up 2 from 3');
    expect(change(60, 75, '%')).toBe('down 15% from 75%');
    expect(change(4, 4)).toBe('same as last week');
    expect(change(null, 4)).toBeNull();
  });
});

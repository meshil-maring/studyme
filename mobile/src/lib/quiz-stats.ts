// Quiz statistics, from the attempts the student made (data/quizzes.ts). Only full attempts count
// towards scores: a retry of missed questions only asks the hard ones, so its score isn't
// comparable. A topic is what a quiz was made from (a note, a folder, or notes).
import type { Quiz } from '@/data/quizzes';

import { MIN_STANDING_REVIEWS, standing, type Standing } from './card-stats';
import { addDays, dayKey, weekStart } from './dates';
import { questionsToRetry, type QuizAttempt } from './quiz';

export type QuizData = { quizzes: Quiz[]; attempts: QuizAttempt[] };

/** The local day an attempt finished. */
const dayOf = (attempt: QuizAttempt) => dayKey(new Date(attempt.finishedAt));

/** Percent of the questions answered right over these attempts (partly right counts half), or null. */
export function scorePercent(attempts: QuizAttempt[]): number | null {
  const total = attempts.reduce((sum, a) => sum + a.total, 0);
  return total === 0 ? null : Math.round((attempts.reduce((sum, a) => sum + a.score, 0) / total) * 100);
}

export type QuizOverview = {
  quizzes: number;
  /** Full attempts (not retries). */
  attempts: number;
  retries: number;
  questionsAnswered: number;
  /** Of full attempts; null if none. */
  percent: number | null;
  best: number | null;
};

export function quizOverview(data: QuizData): QuizOverview {
  const full = data.attempts.filter((a) => a.mode === 'all');
  const percents = full.map((a) => (a.total ? Math.round((a.score / a.total) * 100) : 0));
  return {
    quizzes: data.quizzes.length,
    attempts: full.length,
    retries: data.attempts.length - full.length,
    questionsAnswered: full.reduce((sum, a) => sum + a.total, 0),
    percent: scorePercent(full),
    best: percents.length ? Math.max(...percents) : null,
  };
}

export type QuizTopic = {
  /** What the quizzes were made from, e.g. a note's title. */
  name: string;
  quizIds: string[];
  attempts: number;
  questionsAnswered: number;
  percent: number | null;
  /** Same thresholds as subjects: at least 10 questions; 80%+ strong, under 60% needs work. */
  standing: Standing;
  /** First full attempt's percent to the latest's, when there are two or more. */
  first: number | null;
  latest: number | null;
};

/** Each topic's results, most answered first. */
export function quizTopics(data: QuizData): QuizTopic[] {
  const byName = new Map<string, { quizIds: string[]; attempts: QuizAttempt[] }>();
  for (const quiz of data.quizzes) {
    const name = quiz.source?.title || quiz.title;
    const entry = byName.get(name) ?? { quizIds: [], attempts: [] };
    entry.quizIds.push(quiz.id);
    entry.attempts.push(...data.attempts.filter((a) => a.quizId === quiz.id && a.mode === 'all'));
    byName.set(name, entry);
  }
  return [...byName.entries()]
    .map(([name, { quizIds, attempts }]) => {
      const ordered = [...attempts].sort((a, b) => a.finishedAt.localeCompare(b.finishedAt));
      const pct = (a: QuizAttempt) => (a.total ? Math.round((a.score / a.total) * 100) : 0);
      const answered = attempts.reduce((sum, a) => sum + a.total, 0);
      const percent = scorePercent(attempts);
      return {
        name,
        quizIds,
        attempts: attempts.length,
        questionsAnswered: answered,
        percent,
        standing: standing(answered, percent),
        first: ordered.length >= 2 ? pct(ordered[0]) : null,
        latest: ordered.length >= 2 ? pct(ordered[ordered.length - 1]) : null,
      };
    })
    .filter((t) => t.attempts > 0)
    .sort((a, b) => b.questionsAnswered - a.questionsAnswered);
}

export type QuizWeek = { start: Date; attempts: number; percent: number | null };

/** Full attempts and their average score in each of the last `count` weeks. */
export function quizWeeks(data: QuizData, today: Date, count = 8): QuizWeek[] {
  const full = data.attempts.filter((a) => a.mode === 'all');
  return Array.from({ length: count }, (_, i) => {
    const start = addDays(weekStart(today), (i - count + 1) * 7);
    const from = dayKey(start);
    const to = dayKey(addDays(start, 6));
    const inWeek = full.filter((a) => dayOf(a) >= from && dayOf(a) <= to);
    return { start, attempts: inWeek.length, percent: scorePercent(inWeek) };
  });
}

/** Full attempts and their score over the `length` days ending today. */
export function quizzesInDays(data: QuizData, today: Date, length: number, endOffset = 0): { attempts: number; percent: number | null } {
  const to = dayKey(addDays(today, -endOffset));
  const from = dayKey(addDays(today, -endOffset - length + 1));
  const inRange = data.attempts.filter((a) => a.mode === 'all' && dayOf(a) >= from && dayOf(a) <= to);
  return { attempts: inRange.length, percent: scorePercent(inRange) };
}

/** Quizzes with questions still to get right, most first. */
export function quizzesToRetry(data: QuizData): { quiz: Quiz; questions: number }[] {
  return data.quizzes
    .map((quiz) => ({ quiz, questions: questionsToRetry(quiz.questions, data.attempts.filter((a) => a.quizId === quiz.id)).length }))
    .filter((q) => q.questions > 0)
    .sort((a, b) => b.questions - a.questions);
}

export { MIN_STANDING_REVIEWS as MIN_TOPIC_ANSWERS };

// The learning dashboard's numbers (app/progress/insights.tsx), all measured from the student's own
// reviews, study time and quiz attempts by fixed rules. The same snapshot is what the AI is given
// to explain (learning_insights): it may only talk about these numbers, never invent others.
import type { StudyData } from '@/data/analytics';

import { accuracy, deckStats, type Standing } from './card-stats';
import { consistencyScore } from './consistency';
import { addDays, dayKey } from './dates';
import { todayPlan, type Tip } from './insights';
import { quizTopics, quizzesInDays, quizzesToRetry, type QuizData } from './quiz-stats';
import { schedules } from './srs';
import { streaks } from './streaks';
import { sumRange } from './study-stats';

/** A subject (deck) or quiz topic with a clear standing. */
export type TopicResult = {
  kind: 'subject' | 'quiz';
  name: string;
  /** Deck id, or the first quiz's id. */
  id: string;
  percent: number;
  /** What the percent is out of, e.g. "42 card reviews". */
  basis: string;
  standing: Standing;
};

export type PeriodNumbers = {
  daysStudied: number;
  minutes: number;
  cardReviews: number;
  /** Share of card reviews remembered (OK or Easy); null with none. */
  cardAccuracy: number | null;
  quizzes: number;
  quizPercent: number | null;
};

export type LearningSnapshot = {
  overview: {
    currentStreak: number;
    cardsDue: number;
    cardsMastered: number;
    cardsReviewed: number;
    quizzesTaken: number;
  };
  strong: TopicResult[];
  weak: TopicResult[];
  /** Subjects with cards due, most first. */
  revision: { deckId: string; deck: string; due: number }[];
  /** Quizzes with questions not yet answered right, most first. */
  quizRetries: { quizId: string; title: string; questions: number }[];
  consistency: { score: number | null; currentStreak: number; longestStreak: number; daysStudiedLast14: number };
  /** The last 7 days, and the 7 before them. */
  thisWeek: PeriodNumbers;
  lastWeek: PeriodNumbers;
  /** Quiz topics taken twice or more: first score and latest. */
  quizProgress: { name: string; first: number; latest: number }[];
};

function period(data: StudyData, quizzes: QuizData, today: Date, endOffset: number): PeriodNumbers {
  const end = addDays(today, -endOffset);
  const totals = sumRange(data.activity, end, 7);
  const from = dayKey(addDays(end, -6));
  const to = dayKey(end);
  const reviews = data.reviews.filter((r) => r.day >= from && r.day <= to);
  const quiz = quizzesInDays(quizzes, today, 7, endOffset);
  return {
    daysStudied: totals.days,
    minutes: Math.round(totals.seconds / 60),
    cardReviews: reviews.length,
    cardAccuracy: accuracy(reviews),
    quizzes: quiz.attempts,
    quizPercent: quiz.percent,
  };
}

export function learningSnapshot(data: StudyData, quizzes: QuizData, today: Date): LearningSnapshot {
  const plans = schedules(data.reviews);
  const decks = deckStats(data, today, plans);
  const topics = quizTopics(quizzes);
  const studied = new Set(data.activity.keys());
  const streak = streaks(studied, today);

  const results: TopicResult[] = [
    ...decks
      .filter((d) => d.accuracy !== null)
      .map((d) => ({
        kind: 'subject' as const,
        name: d.name,
        id: d.deckId,
        percent: d.accuracy!,
        basis: `${d.reviews} card ${d.reviews === 1 ? 'review' : 'reviews'}`,
        standing: d.standing,
      })),
    ...topics
      .filter((t) => t.percent !== null)
      .map((t) => ({
        kind: 'quiz' as const,
        name: t.name,
        id: t.quizIds[0],
        percent: t.percent!,
        basis: `${t.questionsAnswered} quiz ${t.questionsAnswered === 1 ? 'question' : 'questions'}`,
        standing: t.standing,
      })),
  ];

  const last14 = [...studied].filter((day) => day > dayKey(addDays(today, -14)) && day <= dayKey(today)).length;

  return {
    overview: {
      currentStreak: streak.current,
      cardsDue: decks.reduce((sum, d) => sum + d.due, 0),
      cardsMastered: decks.reduce((sum, d) => sum + d.mastered, 0),
      cardsReviewed: decks.reduce((sum, d) => sum + d.reviewed, 0),
      quizzesTaken: quizzes.attempts.filter((a) => a.mode === 'all').length,
    },
    strong: results.filter((r) => r.standing === 'strong').sort((a, b) => b.percent - a.percent),
    weak: results.filter((r) => r.standing === 'needs-work').sort((a, b) => a.percent - b.percent),
    revision: decks
      .filter((d) => d.due > 0)
      .sort((a, b) => b.due - a.due)
      .slice(0, 5)
      .map((d) => ({ deckId: d.deckId, deck: d.name, due: d.due })),
    quizRetries: quizzesToRetry(quizzes)
      .slice(0, 3)
      .map((q) => ({ quizId: q.quiz.id, title: q.quiz.title, questions: q.questions })),
    consistency: {
      score: consistencyScore(data.activity, data.goals, today)?.score ?? null,
      currentStreak: streak.current,
      longestStreak: streak.longest,
      daysStudiedLast14: last14,
    },
    thisWeek: period(data, quizzes, today, 0),
    lastWeek: period(data, quizzes, today, 7),
    quizProgress: topics
      .filter((t) => t.first !== null && t.latest !== null)
      .map((t) => ({ name: t.name, first: t.first!, latest: t.latest! })),
  };
}

/**
 * What to do next, most useful first: the card plan for today (insights.ts), then quizzes with
 * questions still to get right, then a weak quiz topic to test again.
 */
export function nextActions(data: StudyData, snapshot: LearningSnapshot, today: Date): Tip[] {
  const tips: Tip[] = [...todayPlan(data, today)];
  for (const quiz of snapshot.quizRetries.slice(0, 2)) {
    tips.push({
      id: `quiz-retry-${quiz.quizId}`,
      title: `Retry ${quiz.questions} ${quiz.questions === 1 ? 'question' : 'questions'} in ${quiz.title}`,
      detail: 'Questions you haven’t answered right yet. Getting them right takes them off the list.',
      action: { label: 'Retry', to: 'quiz', quizId: quiz.quizId, retry: true },
    });
  }
  const weakQuiz = snapshot.weak.find((t) => t.kind === 'quiz');
  if (weakQuiz) {
    tips.push({
      id: `quiz-weak-${weakQuiz.id}`,
      title: `Test yourself on ${weakQuiz.name} again`,
      detail: `${weakQuiz.percent}% right over ${weakQuiz.basis}. Re-read the note, then take the quiz again.`,
      action: { label: 'Open quiz', to: 'quiz', quizId: weakQuiz.id },
    });
  }
  return tips.slice(0, 6);
}

/** Change from last week to this one, in words: "up 12 from 40" / "down 3" / "same". */
export function change(now: number | null, before: number | null, unit = ''): string | null {
  if (now === null || before === null) return null;
  const diff = now - before;
  if (diff === 0) return 'same as last week';
  return `${diff > 0 ? 'up' : 'down'} ${Math.abs(diff)}${unit} from ${before}${unit}`;
}

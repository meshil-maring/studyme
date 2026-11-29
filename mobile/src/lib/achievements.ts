// Achievements, study points and levels, worked out from the study history. Nothing is stored:
// each is earned exactly once, on the day the history first reaches it.
import type { StudyData } from '@/data/analytics';

import { completedChallenges } from './consistency';
import { goalDays } from './goals';
import { dayStreakReached, streaks } from './streaks';

export type Category = 'streak' | 'time' | 'cards' | 'consistency' | 'challenge';

export const CATEGORY_NAMES: Record<Category, string> = {
  streak: 'Streaks',
  time: 'Study time',
  cards: 'Flashcards',
  consistency: 'Consistency',
  challenge: 'Challenges',
};

export type Achievement = {
  id: string;
  title: string;
  category: Category;
  target: number;
  value: number;
  /** The day it was earned, or null. */
  earnedOn: string | null;
};

export const POINTS = { card: 1, minute: 1, minutesPerDay: 120, goalDay: 10, challenge: 25, achievement: 50 } as const;

/** The points needed to reach a level: 0, 100, 300, 600, 1000 … */
export const pointsForLevel = (level: number) => 50 * level * (level - 1);

export function levelFor(points: number) {
  let level = 1;
  while (points >= pointsForLevel(level + 1)) level += 1;
  return { level, points, from: pointsForLevel(level), next: pointsForLevel(level + 1) };
}

/** The first day a running total of `amounts` reaches `target`. `amounts` is oldest first. */
function dayReached(amounts: [day: string, amount: number][], target: number): string | null {
  let total = 0;
  for (const [day, amount] of amounts) {
    total += amount;
    if (total >= target) return day;
  }
  return null;
}

export function achievements(data: StudyData, today: Date) {
  const days = [...data.activity.values()].sort((a, b) => a.day.localeCompare(b.day));
  const streak = streaks(new Set(data.activity.keys()), today);
  const met = goalDays(data.activity, data.goals);
  const challenges = completedChallenges(data.activity);
  const studyDays = days.map((d): [string, number] => [d.day, 1]);
  const time = days.map((d): [string, number] => [d.day, d.seconds / 3600]);
  const cards = days.map((d): [string, number] => [d.day, d.cards]);
  const total = (amounts: [string, number][]) => amounts.reduce((sum, [, n]) => sum + n, 0);

  const counted = (
    category: Category,
    amounts: [string, number][],
    list: [id: string, title: string, target: number][],
  ): Achievement[] =>
    list.map(([id, title, target]) => ({
      id,
      title,
      category,
      target,
      value: Math.min(target, Math.floor(total(amounts))),
      earnedOn: dayReached(amounts, target),
    }));

  const list: Achievement[] = [
    ...counted('consistency', studyDays, [['first-session', 'First study session', 1]]),
    ...([3, 7, 30, 100] as const).map(
      (target): Achievement => ({
        id: `streak-${target}`,
        title: `${target}-day streak`,
        category: 'streak',
        target,
        value: Math.min(target, streak.longest),
        earnedOn: dayStreakReached(streak.runs, target),
      }),
    ),
    ...counted('time', time, [
      ['time-1', '1 hour of study', 1],
      ['time-10', '10 hours of study', 10],
      ['time-50', '50 hours of study', 50],
    ]),
    ...counted('cards', cards, [
      ['cards-100', 'First 100 flashcards reviewed', 100],
      ['cards-500', '500 flashcards reviewed', 500],
      ['cards-1000', '1,000 flashcards reviewed', 1000],
    ]),
    ...counted('consistency', met.map((day): [string, number] => [day, 1]), [
      ['goal-10', 'Daily goal met 10 times', 10],
      ['goal-50', 'Daily goal met 50 times', 50],
    ]),
    ...counted('challenge', challenges.map((c): [string, number] => [c.day, 1]), [
      ['challenge-1', 'First challenge completed', 1],
      ['challenge-10', '10 challenges completed', 10],
    ]),
  ];

  const earned = list
    .filter((a) => a.earnedOn !== null)
    .sort((a, b) => b.earnedOn!.localeCompare(a.earnedOn!));
  const points =
    days.reduce(
      (sum, d) => sum + d.cards * POINTS.card + Math.min(POINTS.minutesPerDay, Math.floor(d.seconds / 60)) * POINTS.minute,
      0,
    ) +
    met.length * POINTS.goalDay +
    challenges.length * POINTS.challenge +
    earned.length * POINTS.achievement;

  return { list, earned, challenges, level: levelFor(points) };
}

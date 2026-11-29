// The consistency score and the weekly and monthly challenges.
import type { DayActivity } from '@/data/activity';

import { addDays, dayKey, daysBetween, fromDayKey, monthStart, weekStart } from './dates';
import { goalDays, type GoalChange } from './goals';

type Activity = ReadonlyMap<string, DayActivity>;

export const SCORE_DAYS = 28;
const MIN_SCORE_DAYS = 7;
export const SCORE_WEIGHTS = { regular: 60, goal: 40 } as const;

export type ConsistencyScore = { score: number; days: number; studied: number; goalMet: number };

/**
 * Out of 100: 60 points for the share of days studied and 40 for the share of days the daily
 * goal was met, over the last 28 days (fewer if you started more recently, at least 7).
 * Studying longer than the goal adds nothing. Today only counts once you have studied.
 */
export function consistencyScore(activity: Activity, goals: GoalChange[], today: Date): ConsistencyScore | null {
  if (activity.size === 0) return null;
  const first = [...activity.keys()].sort()[0];
  const end = activity.has(dayKey(today)) ? today : addDays(today, -1);
  const days = Math.min(SCORE_DAYS, Math.max(MIN_SCORE_DAYS, daysBetween(fromDayKey(first), end) + 1));
  const from = dayKey(addDays(end, 1 - days));
  const to = dayKey(end);
  const inWindow = (day: string) => day >= from && day <= to;
  const studied = [...activity.keys()].filter(inWindow).length;
  const goalMet = goalDays(activity, goals).filter(inWindow).length;
  const score = Math.round((studied / days) * SCORE_WEIGHTS.regular + (goalMet / days) * SCORE_WEIGHTS.goal);
  return { score, days, studied, goalMet };
}

export type Challenge = {
  id: string;
  title: string;
  period: 'week' | 'month';
  measure: 'days' | 'cards' | 'minutes';
  target: number;
};

export const CHALLENGES: Challenge[] = [
  { id: 'week-days', title: 'Study on 5 days', period: 'week', measure: 'days', target: 5 },
  { id: 'week-cards', title: 'Review 50 cards', period: 'week', measure: 'cards', target: 50 },
  { id: 'week-time', title: 'Study for 2 hours', period: 'week', measure: 'minutes', target: 120 },
  { id: 'month-days', title: 'Study on 20 days', period: 'month', measure: 'days', target: 20 },
  { id: 'month-cards', title: 'Review 300 cards', period: 'month', measure: 'cards', target: 300 },
  { id: 'month-time', title: 'Study for 10 hours', period: 'month', measure: 'minutes', target: 600 },
];

const amount = (challenge: Challenge, entry: DayActivity) =>
  challenge.measure === 'days' ? 1 : challenge.measure === 'cards' ? entry.cards : entry.seconds / 60;

const periodKey = (challenge: Challenge, day: string) =>
  challenge.period === 'month' ? day.slice(0, 7) : dayKey(weekStart(fromDayKey(day)));

export type ChallengeProgress = Challenge & { value: number; done: boolean };

/** Where each challenge stands in the week and month `today` is in. */
export function challengeProgress(activity: Activity, today: Date): ChallengeProgress[] {
  return CHALLENGES.map((challenge) => {
    const start = challenge.period === 'week' ? weekStart(today) : monthStart(today);
    let total = 0;
    for (let day = start; day <= today; day = addDays(day, 1)) {
      const entry = activity.get(dayKey(day));
      if (entry) total += amount(challenge, entry);
    }
    return { ...challenge, value: Math.min(challenge.target, Math.floor(total)), done: total >= challenge.target };
  });
}

export type CompletedChallenge = { challenge: Challenge; day: string };

/** Every challenge ever completed, with the day it was completed, oldest first. */
export function completedChallenges(activity: Activity): CompletedChallenge[] {
  const entries = [...activity.values()].sort((a, b) => a.day.localeCompare(b.day));
  const done: CompletedChallenge[] = [];
  for (const challenge of CHALLENGES) {
    let period = '';
    let total = 0;
    let completed = false;
    for (const entry of entries) {
      const key = periodKey(challenge, entry.day);
      if (key !== period) {
        period = key;
        total = 0;
        completed = false;
      }
      total += amount(challenge, entry);
      if (!completed && total >= challenge.target) {
        completed = true;
        done.push({ challenge, day: entry.day });
      }
    }
  }
  return done.sort((a, b) => a.day.localeCompare(b.day));
}

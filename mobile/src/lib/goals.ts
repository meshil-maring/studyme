// Daily and weekly study goals. Weeks start on Sunday, like the activity grid.
import type { DayActivity } from '@/data/activity';

import { addDays, dayKey, weekStart } from './dates';

export type Goals = { dailyMinutes: number; weeklyMinutes: number; weeklyDays: number };
/** The goals from `day` on. */
export type GoalChange = { day: string; goals: Goals };

/** Used until the student sets their own. */
/** A day counts for the streak once its study reaches the daily goal (30 minutes unless set). */
export const DEFAULT_GOALS: Goals = { dailyMinutes: 30, weeklyMinutes: 150, weeklyDays: 5 };

export const GOAL_LIMITS = {
  dailyMinutes: { min: 5, max: 12 * 60, step: 5 },
  weeklyMinutes: { min: 15, max: 60 * 60, step: 15 },
  weeklyDays: { min: 1, max: 7, step: 1 },
} as const;

const clamp = (value: unknown, { min, max }: { min: number; max: number }, fallback: number) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Goals within their limits, whatever was saved or typed. */
export function cleanGoals(goals: Partial<Goals> | null | undefined): Goals {
  return {
    dailyMinutes: clamp(goals?.dailyMinutes, GOAL_LIMITS.dailyMinutes, DEFAULT_GOALS.dailyMinutes),
    weeklyMinutes: clamp(goals?.weeklyMinutes, GOAL_LIMITS.weeklyMinutes, DEFAULT_GOALS.weeklyMinutes),
    weeklyDays: clamp(goals?.weeklyDays, GOAL_LIMITS.weeklyDays, DEFAULT_GOALS.weeklyDays),
  };
}

/** The goals that applied on a day. `changes` is oldest first. */
export function goalsOn(changes: GoalChange[], day: string): Goals {
  let goals = DEFAULT_GOALS;
  for (const change of changes) {
    if (change.day > day) break;
    goals = change.goals;
  }
  return goals;
}

type Activity = ReadonlyMap<string, DayActivity>;

const percentOf = (value: number, target: number) => Math.min(100, Math.floor((value / target) * 100));

export function dailyProgress(activity: Activity, changes: GoalChange[], date: Date) {
  const day = dayKey(date);
  const targetSeconds = goalsOn(changes, day).dailyMinutes * 60;
  const seconds = activity.get(day)?.seconds ?? 0;
  return {
    seconds,
    targetSeconds,
    remainingSeconds: Math.max(0, targetSeconds - seconds),
    percent: percentOf(seconds, targetSeconds),
    met: seconds >= targetSeconds,
  };
}

/** Progress in the week `date` is in, up to `date`. */
export function weeklyProgress(activity: Activity, changes: GoalChange[], date: Date) {
  const start = weekStart(date);
  let seconds = 0;
  let days = 0;
  for (let i = 0; i < 7; i += 1) {
    const day = addDays(start, i);
    if (day > date) break;
    const entry = activity.get(dayKey(day));
    if (!entry) continue;
    days += 1;
    seconds += entry.seconds;
  }
  const goals = goalsOn(changes, dayKey(date));
  const targetSeconds = goals.weeklyMinutes * 60;
  return {
    seconds,
    targetSeconds,
    days,
    targetDays: goals.weeklyDays,
    timePercent: percentOf(seconds, targetSeconds),
    daysPercent: percentOf(days, goals.weeklyDays),
    met: seconds >= targetSeconds && days >= goals.weeklyDays,
  };
}

/** The days whose daily goal was met, oldest first. */
export function goalDays(activity: Activity, changes: GoalChange[]): string[] {
  return [...activity.values()]
    .filter((entry) => entry.seconds >= goalsOn(changes, entry.day).dailyMinutes * 60)
    .map((entry) => entry.day)
    .sort();
}

/** goalLevel for a day with some study but under its goal: drawn as an outline, not filled. */
export const UNDER_GOAL = 1;

/**
 * A day's square on the streak grids: 0 no study; UNDER_GOAL (1) some study, but under the goal,
 * so it doesn't count for the streak; 2–4 goal met (the days goalDays counts), darker the longer
 * the study: the goal, twice it, three times it or more.
 */
export function goalLevel(entry: Pick<DayActivity, 'cards' | 'seconds'> | undefined, goalMinutes: number): number {
  const seconds = entry?.seconds ?? 0;
  if ((entry?.cards ?? 0) <= 0 && seconds <= 0) return 0;
  const target = goalMinutes * 60;
  if (seconds < target) return UNDER_GOAL;
  if (seconds >= target * 3) return 4;
  if (seconds >= target * 2) return 3;
  return 2;
}

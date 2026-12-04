// Study streaks with streak freezes, worked out from the days studied. Nothing is stored, so
// every device arrives at the same answer.
//
// - A streak day is a day whose study time reached the daily goal set then (goalStreaks); a day
//   of less study still shows on the calendar, but doesn't keep the streak.
// - Every 7th study day of a streak earns a freeze; at most 2 are held.
// - A missed day uses a freeze by itself, but only if the freezes held cover every day missed.
//   Frozen days keep the streak alive without adding to it.
// - Today doesn't count as missed until it is over.
import type { DayActivity } from '@/data/activity';

import { addDays, dayKey, fromDayKey } from './dates';
import { goalDays, type GoalChange } from './goals';

export const DAYS_PER_FREEZE = 7;
export const MAX_FREEZES = 2;

export type Run = { start: string; end: string; studied: string[] };

export type Streaks = {
  current: number;
  longest: number;
  /** Freezes ready to use. */
  freezes: number;
  /** Days a freeze covered, oldest first. */
  frozen: string[];
  /** Every streak there has been, oldest first. */
  runs: Run[];
};

const next = (key: string) => dayKey(addDays(fromDayKey(key), 1));

export function streaks(studiedDays: ReadonlySet<string>, today: Date): Streaks {
  const todayKey = dayKey(today);
  const sorted = [...studiedDays].filter((day) => day <= todayKey).sort();
  const runs: Run[] = [];
  const frozen: string[] = [];
  let run: Run | null = null;
  let freezes = 0;

  /** The days after the run's last study day and before `until`. */
  const missedBefore = (after: string, until: string) => {
    const days: string[] = [];
    for (let day = next(after); day < until; day = next(day)) days.push(day);
    return days;
  };

  for (const day of sorted) {
    if (run) {
      const missed = missedBefore(run.end, day);
      if (missed.length > freezes) run = null;
      else {
        freezes -= missed.length;
        frozen.push(...missed);
      }
    }
    if (!run) {
      run = { start: day, end: day, studied: [] };
      runs.push(run);
    }
    run.end = day;
    run.studied.push(day);
    if (run.studied.length % DAYS_PER_FREEZE === 0) freezes = Math.min(MAX_FREEZES, freezes + 1);
  }

  let current = 0;
  if (run) {
    const missed = missedBefore(run.end, todayKey);
    if (missed.length <= freezes) {
      current = run.studied.length;
      freezes -= missed.length;
      frozen.push(...missed);
    }
  }

  return { current, longest: Math.max(0, ...runs.map((r) => r.studied.length)), freezes, frozen, runs };
}

/** The streak, counting the days the daily goal was met: what consistency means here. */
export function goalStreaks(activity: ReadonlyMap<string, DayActivity>, goals: GoalChange[], today: Date): Streaks {
  return streaks(new Set(goalDays(activity, goals)), today);
}

/** The first day a streak reached `length` study days, or null. */
export function dayStreakReached(runs: Run[], length: number): string | null {
  return runs.find((r) => r.studied.length >= length)?.studied[length - 1] ?? null;
}

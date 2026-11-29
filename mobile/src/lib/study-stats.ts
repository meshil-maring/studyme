// Numbers for the Consistency screen, worked out from the study history (data/activity.ts).
// Weeks start on Sunday, like the activity grid, and days are the phone's local days.
import type { DayActivity } from '@/data/activity';

import { addDays, dayKey, fromDayKey } from './dates';

export type Totals = { days: number; cards: number; seconds: number };

type Activity = ReadonlyMap<string, DayActivity>;

/** Days studied, cards and time over the days given. */
export function sumDays(entries: Iterable<DayActivity>): Totals {
  const total = { days: 0, cards: 0, seconds: 0 };
  for (const entry of entries) {
    total.days += 1;
    total.cards += entry.cards;
    total.seconds += entry.seconds;
  }
  return total;
}

/** Totals for the `length` days that end on `end` (both ends included). */
export function sumRange(activity: Activity, end: Date, length: number): Totals {
  const entries: DayActivity[] = [];
  for (let i = 0; i < length; i += 1) {
    const entry = activity.get(dayKey(addDays(end, -i)));
    if (entry) entries.push(entry);
  }
  return sumDays(entries);
}

export type Week = Totals & { start: Date };

/** The last `count` weeks, oldest first; the last one is the week `today` is in. */
export function weeklyTotals(activity: Activity, today: Date, count: number): Week[] {
  const thisSunday = addDays(today, -today.getDay());
  return Array.from({ length: count }, (_, i) => {
    const start = addDays(thisSunday, (i - count + 1) * 7);
    return { start, ...sumRange(activity, addDays(start, 6), 7) };
  });
}

export type Month = Totals & { year: number; month: number };

/** Every month that has study, newest first. `month` is 0 for January. */
export function monthlyTotals(activity: Activity): Month[] {
  const months = new Map<string, DayActivity[]>();
  for (const key of [...activity.keys()].sort().reverse()) {
    const month = key.slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), activity.get(key)!]);
  }
  return [...months].map(([key, entries]) => ({
    year: Number(key.slice(0, 4)),
    month: Number(key.slice(5)) - 1,
    ...sumDays(entries),
  }));
}

/** The day with the most of `measure` (the latest one if tied), or null if there is none. */
export function bestDay(activity: Activity, measure: 'cards' | 'seconds'): DayActivity | null {
  let best: DayActivity | null = null;
  for (const entry of activity.values()) {
    if (entry[measure] <= 0) continue;
    if (!best || entry[measure] > best[measure] || (entry[measure] === best[measure] && entry.day > best.day)) {
      best = entry;
    }
  }
  return best;
}

/** How many study days fell on each weekday, Sunday first. */
export function weekdayCounts(activity: Activity): number[] {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const key of activity.keys()) counts[fromDayKey(key).getDay()] += 1;
  return counts;
}

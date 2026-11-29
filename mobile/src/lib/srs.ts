// Spaced repetition, worked out by replaying a card's reviews. Nothing is stored on the card,
// so devices can't disagree. The server has the same rules for AI apps
// (backend/src/mcp/stats.ts): change both together.
//
// - Hard: back to the start, due tomorrow.
// - OK moves one step along INTERVALS, Easy two. Due again after that step's days.
// - OK or Easy before the card is due changes nothing, so rating a card several times in one
//   day can't master it.
// - Mastered: at step 4 or more (30 days apart) after at least 3 on-time successes in a row.
import type { Rating } from '@/data/types';

import { addDays, dayKey, fromDayKey } from './dates';

/** Days until a card is due again, by step. */
export const INTERVALS = [1, 3, 7, 14, 30, 60] as const;
export const MASTERED_STEP = 4;
export const MASTERED_SUCCESSES = 3;

export type ReviewOf = { cardId: string; day: string; rating: Rating };

export type Schedule = {
  step: number;
  /** The day it is next due, YYYY-MM-DD. */
  due: string;
  successes: number;
  mastered: boolean;
  reviews: number;
  hard: number;
  lastDay: string;
  lastRating: Rating;
  /** Each day it became mastered, or stopped being. */
  masteryChanges: { day: string; mastered: boolean }[];
};

// Remembered, because a long history asks for the same few dates thousands of times.
const later = new Map<string, string>();
function daysAfter(day: string, n: number): string {
  const key = `${day}+${n}`;
  let found = later.get(key);
  if (found === undefined) {
    found = dayKey(addDays(fromDayKey(day), n));
    later.set(key, found);
  }
  return found;
}

function review(before: Schedule | undefined, { day, rating }: ReviewOf): Schedule {
  let step = before?.step ?? 0;
  let successes = before?.successes ?? 0;
  let due = before?.due ?? day;
  if (rating === 'hard') {
    step = 0;
    successes = 0;
    due = daysAfter(day, INTERVALS[0]);
  } else if (!before || day >= before.due) {
    step = Math.min(INTERVALS.length - 1, step + (rating === 'easy' ? 2 : 1));
    successes += 1;
    due = daysAfter(day, INTERVALS[step]);
  }
  const mastered = step >= MASTERED_STEP && successes >= MASTERED_SUCCESSES;
  const changes = before?.masteryChanges ?? [];
  return {
    step,
    due,
    successes,
    mastered,
    reviews: (before?.reviews ?? 0) + 1,
    hard: (before?.hard ?? 0) + (rating === 'hard' ? 1 : 0),
    lastDay: day,
    lastRating: rating,
    masteryChanges: mastered === (before?.mastered ?? false) ? changes : [...changes, { day, mastered }],
  };
}

/** Each reviewed card's schedule. `reviews` must be oldest first. */
export function schedules(reviews: Iterable<ReviewOf>): Map<string, Schedule> {
  const cards = new Map<string, Schedule>();
  for (const r of reviews) cards.set(r.cardId, review(cards.get(r.cardId), r));
  return cards;
}

/** Whether a mastered card was mastered at the end of `day`. */
export function masteredOn(schedule: Schedule, day: string): boolean {
  let mastered = false;
  for (const change of schedule.masteryChanges) {
    if (change.day > day) break;
    mastered = change.mastered;
  }
  return mastered;
}

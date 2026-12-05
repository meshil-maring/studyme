// Memories: the questions in notes' Quiz tabs (lib/tab-quiz.ts) that have Memories turned on,
// coming back just before they would be forgotten. Each answer is a review, scheduled by the
// flashcards' rules (lib/srs.ts): wrong, or only partly right, brings it back tomorrow; right moves
// it on to 3, 7, 14, 30 and then 60 days. The reviews are study events (data/memories.ts).
import type { Rating } from '@/data/types';
import { daysBetween, fromDayKey, shortDate } from '@/lib/dates';
import type { Mark, QuizQuestion } from '@/lib/quiz';
import { schedules, type Schedule } from '@/lib/srs';

/** One question in Memories, and where it is from. */
export type MemoryItem = {
  /** The tab and the question: a copied note's questions start again on their own. */
  key: string;
  tabId: string;
  noteId: string;
  noteTitle: string;
  tabTitle: string;
  question: QuizQuestion;
};

export type MemoryReview = { key: string; day: string; rating: Rating };

export const memoryKey = (tabId: string, questionId: string) => `${tabId}:${questionId}`;

/** The most questions answered for the first time in a day, so a big new tab doesn't swamp the reviews. */
export const NEW_PER_DAY = 20;

/** A checked answer as a review: right moves it on; wrong or partly right starts it again. */
export const ratingFor = (mark: Mark): Rating => (mark === 'correct' ? 'ok' : 'hard');

export type MemoryPlan = {
  /** Answered before and due today or earlier, the longest waiting first. */
  due: MemoryItem[];
  /** Never answered: today's share of them, in note order. */
  fresh: MemoryItem[];
  /** How many have never been answered. */
  unseen: number;
  learning: number;
  mastered: number;
  /** The next day after today something comes back, and how many; null if nothing does. */
  next: { day: string; count: number } | null;
  schedules: Map<string, Schedule>;
};

/** What to answer today (`today` YYYY-MM-DD). `reviews` oldest first. */
export function memoryPlan(items: MemoryItem[], reviews: MemoryReview[], today: string): MemoryPlan {
  const byKey = schedules(reviews.map((r) => ({ cardId: r.key, day: r.day, rating: r.rating })));
  // New questions already started today count towards the day's share.
  const firstDay = new Map<string, string>();
  for (const r of reviews) if (!firstDay.has(r.key)) firstDay.set(r.key, r.day);
  const keys = new Set(items.map((i) => i.key));
  const startedToday = [...firstDay].filter(([key, day]) => day === today && keys.has(key)).length;

  const due: { item: MemoryItem; due: string }[] = [];
  const unseen: MemoryItem[] = [];
  const later = new Map<string, number>();
  let learning = 0;
  let mastered = 0;
  for (const item of items) {
    const schedule = byKey.get(item.key);
    if (!schedule) {
      unseen.push(item);
      continue;
    }
    if (schedule.mastered) mastered += 1;
    else learning += 1;
    if (schedule.due <= today) due.push({ item, due: schedule.due });
    else later.set(schedule.due, (later.get(schedule.due) ?? 0) + 1);
  }
  const nextDay = [...later.keys()].sort()[0];
  return {
    due: due.sort((a, b) => a.due.localeCompare(b.due)).map((d) => d.item),
    fresh: unseen.slice(0, Math.max(0, NEW_PER_DAY - startedToday)),
    unseen: unseen.length,
    learning,
    mastered,
    next: nextDay ? { day: nextDay, count: later.get(nextDay)! } : null,
    schedules: byKey,
  };
}

/** When a day comes: "today", "tomorrow", "in 3 days", or "on Dec 20" further on. */
export function whenDue(day: string, now: Date = new Date()): string {
  const days = daysBetween(now, fromDayKey(day));
  if (days <= 0) return 'today';
  if (days === 1) return 'tomorrow';
  return days < 7 ? `in ${days} days` : `on ${shortDate(fromDayKey(day))}`;
}

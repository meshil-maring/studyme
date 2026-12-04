// The user's measured study numbers, for AI apps to base advice and study plans on
// (get_study_stats). Only facts from the synced history; the AI's advice is its own.
//
// The goal, streak and spaced-repetition rules are the app's (mobile/src/lib/goals.ts, streaks.ts
// and srs.ts): change both together. A streak day is a day whose study time reached the daily goal
// set then (goalStreaks in the app), not just any day with study.
import type { Db } from '../db/client.ts';
import { liveRows, type CardRow, type DeckRow } from './store.ts';

/** Used until the student sets their own (DEFAULT_GOALS in the app). */
const DEFAULT_GOALS = { dailyMinutes: 30, weeklyMinutes: 150, weeklyDays: 5 };
const INTERVALS = [1, 3, 7, 14, 30, 60];

type DayRow = { day: string; cards: number; seconds: number };
type EventRow = { id: string; type: string; day: string; occurred_at: string; deck_id: string | null; card_id: string | null; rating: string | null; data: string | null };
type Review = EventRow & { card_id: string; rating: 'hard' | 'ok' | 'easy' };

/** `day` moved by `n` calendar days. Days are the student's local dates, so plain UTC maths is safe. */
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export function streaks(studied: Iterable<string>, today: string) {
  let length = 0;
  let longest = 0;
  let freezes = 0;
  let last = '';
  const missedBefore = (until: string) => {
    let n = 0;
    for (let day = addDays(last, 1); day < until; day = addDays(day, 1)) n += 1;
    return n;
  };
  for (const day of [...new Set(studied)].filter((d) => d <= today).sort()) {
    if (length > 0) {
      const missed = missedBefore(day);
      if (missed > freezes) length = 0;
      else freezes -= missed;
    }
    length += 1;
    last = day;
    if (length % 7 === 0) freezes = Math.min(2, freezes + 1);
    longest = Math.max(longest, length);
  }
  const current = length > 0 && missedBefore(today) <= freezes ? length : 0;
  return { current, longest };
}

export function schedules(reviews: { card_id: string; day: string; rating: string }[]) {
  const cards = new Map<string, { step: number; due: string; successes: number; hard: number; reviews: number; lastRating: string; mastered: boolean }>();
  for (const { card_id, day, rating } of reviews) {
    const before = cards.get(card_id);
    let step = before?.step ?? 0;
    let successes = before?.successes ?? 0;
    let due = before?.due ?? day;
    if (rating === 'hard') {
      step = 0;
      successes = 0;
      due = addDays(day, INTERVALS[0]);
    } else if (!before || day >= before.due) {
      step = Math.min(INTERVALS.length - 1, step + (rating === 'easy' ? 2 : 1));
      successes += 1;
      due = addDays(day, INTERVALS[step]);
    }
    cards.set(card_id, {
      step,
      due,
      successes,
      hard: (before?.hard ?? 0) + (rating === 'hard' ? 1 : 0),
      reviews: (before?.reviews ?? 0) + 1,
      lastRating: rating,
      mastered: step >= 4 && successes >= 3,
    });
  }
  return cards;
}

const percent = (reviews: { rating: string }[]) =>
  reviews.length === 0 ? null : Math.round((reviews.filter((r) => r.rating !== 'hard').length / reviews.length) * 100);

function readGoals(data: string | null) {
  try {
    return { ...DEFAULT_GOALS, ...(JSON.parse(data ?? '') as object) };
  } catch {
    return DEFAULT_GOALS;
  }
}

export async function studyStats(db: Db, userId: string, today: string) {
  const [dayRows, events, decks, cards] = await Promise.all([
    liveRows<DayRow>(db, userId, 'study_days'),
    liveRows<EventRow>(db, userId, 'study_events'),
    liveRows<DeckRow & { study_seconds?: number }>(db, userId, 'decks'),
    liveRows<CardRow>(db, userId, 'cards'),
  ]);

  // Each device keeps its own total for a day; add them up.
  const days = new Map<string, DayRow>();
  for (const row of dayRows) {
    const total = days.get(row.day) ?? { day: row.day, cards: 0, seconds: 0 };
    total.cards += Number(row.cards) || 0;
    total.seconds += Number(row.seconds) || 0;
    days.set(row.day, total);
  }
  const studied = [...days.values()].filter((d) => d.cards > 0 || d.seconds > 0);

  const goalChanges = events.filter((e) => e.type === 'goal').sort((a, b) => a.day.localeCompare(b.day));
  const goalsOn = (day: string) => readGoals(goalChanges.filter((g) => g.day <= day).at(-1)?.data ?? null);
  const goalMet = (d: DayRow) => d.seconds >= goalsOn(d.day).dailyMinutes * 60;

  const window = (length: number) => {
    const from = addDays(today, 1 - length);
    const found = studied.filter((d) => d.day >= from && d.day <= today);
    return {
      daysStudied: found.length,
      studyMinutes: Math.round(found.reduce((sum, d) => sum + d.seconds, 0) / 60),
      cardsReviewed: found.reduce((sum, d) => sum + d.cards, 0),
      daysDailyGoalMet: found.filter(goalMet).length,
    };
  };

  const reviews = events
    .filter((e): e is Review => e.type === 'review' && !!e.card_id && ['hard', 'ok', 'easy'].includes(e.rating ?? ''))
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.id.localeCompare(b.id));
  const plans = schedules(reviews);
  const deckNames = new Map(decks.map((d) => [d.id, d.name]));
  const live = cards.filter((c) => deckNames.has(c.deck_id));
  const isDue = (id: string) => (plans.get(id)?.due ?? '9999') <= today;

  return {
    today,
    goals: goalsOn(today),
    streakDays: streaks(studied.filter(goalMet).map((d) => d.day), today),
    last7Days: window(7),
    last28Days: window(28),
    allTime: {
      daysStudied: studied.length,
      studyMinutes: Math.round(studied.reduce((sum, d) => sum + d.seconds, 0) / 60),
      cardsReviewed: studied.reduce((sum, d) => sum + d.cards, 0),
    },
    flashcards: {
      cards: live.length,
      reviewsOnRecord: reviews.length,
      recordedSince: reviews[0]?.day ?? null,
      accuracyPercent: percent(reviews),
      mastered: live.filter((c) => plans.get(c.id)?.mastered).length,
      dueToday: live.filter((c) => isDue(c.id)).length,
      notReviewedYet: live.filter((c) => !plans.has(c.id)).length,
    },
    subjects: decks.map((deck) => {
      const own = live.filter((c) => c.deck_id === deck.id);
      const deckReviews = reviews.filter((r) => r.deck_id === deck.id);
      return {
        deckId: deck.id,
        name: deck.name,
        cards: own.length,
        reviews: deckReviews.length,
        accuracyPercent: percent(deckReviews),
        mastered: own.filter((c) => plans.get(c.id)?.mastered).length,
        dueToday: own.filter((c) => isDue(c.id)).length,
        studyMinutes: Math.round((Number(deck.study_seconds) || 0) / 60),
      };
    }),
    difficultCards: live
      .flatMap((card) => {
        const plan = plans.get(card.id);
        if (!plan || plan.mastered || (plan.lastRating !== 'hard' && plan.hard < 2)) return [];
        return [{ deck: deckNames.get(card.deck_id)!, front: card.front.slice(0, 200), hardRatings: plan.hard, reviews: plan.reviews }];
      })
      .sort((a, b) => b.hardRatings - a.hardRatings)
      .slice(0, 15),
    notes: [
      'These are measured values; null or 0 means no data, so do not estimate a number that is missing.',
      "streakDays counts days in a row on which study time reached that day's daily goal (goals.dailyMinutes unless changed since); a shorter day is still a day studied, but doesn't keep the streak.",
      'Accuracy is the share of reviews the student rated OK or Easy (self-rated, not tested).',
      'A deck is a subject. There are no quiz results. Tell the student which parts of your answer are your suggestions.',
    ],
  };
}

// Flashcard statistics, overall and per deck (a deck is the app's "subject").
import type { CardInfo, Review, StudyData } from '@/data/analytics';

import { addDays, dayKey, weekStart } from './dates';
import { masteredOn, schedules, type Schedule } from './srs';

/** Retention isn't shown until this many reviews came a day or more after the one before. */
export const MIN_RETENTION_REVIEWS = 10;
/** A deck is only called strong or weak after this many reviews. */
export const MIN_STANDING_REVIEWS = 10;
export const STRONG_ACCURACY = 80;
export const WEAK_ACCURACY = 60;

/** Share of reviews rated OK or Easy, as a percentage; null with no reviews. */
export function accuracy(reviews: Review[]): number | null {
  if (reviews.length === 0) return null;
  return Math.round((reviews.filter((r) => r.rating !== 'hard').length / reviews.length) * 100);
}

/**
 * Of the reviews that came on a later day than the card's last one, the share still remembered
 * (not Hard). `percent` is null until there are enough to mean something.
 */
export function retention(reviews: Review[]): { percent: number | null; reviews: number } {
  const lastDay = new Map<string, string>();
  const delayed: Review[] = [];
  for (const review of reviews) {
    const before = lastDay.get(review.cardId);
    if (before !== undefined && review.day > before) delayed.push(review);
    lastDay.set(review.cardId, review.day);
  }
  return { percent: delayed.length >= MIN_RETENTION_REVIEWS ? accuracy(delayed) : null, reviews: delayed.length };
}

export type Standing = 'strong' | 'steady' | 'needs-work' | 'not-enough';

export function standing(reviews: number, percent: number | null): Standing {
  if (reviews < MIN_STANDING_REVIEWS || percent === null) return 'not-enough';
  if (percent >= STRONG_ACCURACY) return 'strong';
  return percent < WEAK_ACCURACY ? 'needs-work' : 'steady';
}

export type DeckStats = {
  deckId: string;
  name: string;
  cards: number;
  reviewed: number;
  mastered: number;
  due: number;
  reviews: number;
  accuracy: number | null;
  studySeconds: number;
  standing: Standing;
};

/** Cards that still exist, in decks that still exist. */
export function liveCards(data: StudyData): CardInfo[] {
  const decks = new Set(data.decks.filter((d) => !d.deleted).map((d) => d.id));
  return data.cards.filter((c) => !c.deleted && decks.has(c.deckId));
}

/** Ids of the cards due today or overdue. Cards never reviewed are new, not due. */
export function dueCardIds(data: StudyData, today: Date, plans = schedules(data.reviews)): string[] {
  const todayKey = dayKey(today);
  return liveCards(data)
    .filter((c) => (plans.get(c.id)?.due ?? '9999') <= todayKey)
    .sort((a, b) => plans.get(a.id)!.due.localeCompare(plans.get(b.id)!.due))
    .map((c) => c.id);
}

export function deckStats(data: StudyData, today: Date, plans = schedules(data.reviews)): DeckStats[] {
  const due = new Set(dueCardIds(data, today, plans));
  const cardsByDeck = new Map<string, CardInfo[]>();
  for (const card of liveCards(data)) {
    const list = cardsByDeck.get(card.deckId);
    if (list) list.push(card);
    else cardsByDeck.set(card.deckId, [card]);
  }
  const reviewsByDeck = new Map<string, Review[]>();
  for (const review of data.reviews) {
    const list = reviewsByDeck.get(review.deckId);
    if (list) list.push(review);
    else reviewsByDeck.set(review.deckId, [review]);
  }
  return data.decks
    .filter((d) => !d.deleted)
    .map((deck) => {
      const cards = cardsByDeck.get(deck.id) ?? [];
      const reviews = reviewsByDeck.get(deck.id) ?? [];
      const percent = accuracy(reviews);
      return {
        deckId: deck.id,
        name: deck.name,
        cards: cards.length,
        reviewed: cards.filter((c) => plans.has(c.id)).length,
        mastered: cards.filter((c) => plans.get(c.id)?.mastered).length,
        due: cards.filter((c) => due.has(c.id)).length,
        reviews: reviews.length,
        accuracy: percent,
        studySeconds: deck.studySeconds,
        standing: standing(reviews.length, percent),
      };
    });
}

export type DifficultCard = CardInfo & { hard: number; reviews: number; deckName: string };

/** Cards rated Hard last time, or twice or more, and not mastered since; hardest first. */
export function difficultCards(data: StudyData, plans: Map<string, Schedule>, limit = 10): DifficultCard[] {
  const names = new Map(data.decks.map((d) => [d.id, d.name]));
  return liveCards(data)
    .flatMap((card) => {
      const plan = plans.get(card.id);
      if (!plan || plan.mastered || (plan.lastRating !== 'hard' && plan.hard < 2)) return [];
      return [{ ...card, hard: plan.hard, reviews: plan.reviews, deckName: names.get(card.deckId) ?? '' }];
    })
    .sort((a, b) => b.hard - a.hard || b.hard / b.reviews - a.hard / a.reviews)
    .slice(0, limit);
}

export type CardWeek = { start: Date; reviews: number; accuracy: number | null; mastered: number };

/** Reviews, accuracy and cards mastered by the end of each of the last `count` weeks. */
export function cardWeeks(data: StudyData, today: Date, plans: Map<string, Schedule>, count = 8): CardWeek[] {
  const live = liveCards(data).flatMap((c) => plans.get(c.id) ?? []);
  return Array.from({ length: count }, (_, i) => {
    const start = addDays(weekStart(today), (i - count + 1) * 7);
    const from = dayKey(start);
    const to = dayKey(addDays(start, 6));
    const reviews = data.reviews.filter((r) => r.day >= from && r.day <= to);
    return {
      start,
      reviews: reviews.length,
      accuracy: accuracy(reviews),
      mastered: live.filter((plan) => masteredOn(plan, to)).length,
    };
  });
}

export function cardStats(data: StudyData, today: Date) {
  const plans = schedules(data.reviews);
  const cards = liveCards(data);
  const mastered = cards.filter((c) => plans.get(c.id)?.mastered).length;
  const reviewed = cards.filter((c) => plans.has(c.id)).length;
  return {
    created: data.cards.length,
    cards: cards.length,
    /** All time, from the daily totals, which go back further than the review history. */
    totalReviews: [...data.activity.values()].reduce((sum, a) => sum + a.cards, 0),
    /** Reviews with a rating on record: accuracy and the schedule come from these. */
    trackedReviews: data.reviews.length,
    trackedSince: data.reviews[0]?.day ?? null,
    uniqueReviewed: plans.size,
    mastered,
    learning: reviewed - mastered,
    unseen: cards.length - reviewed,
    due: dueCardIds(data, today, plans).length,
    accuracy: accuracy(data.reviews),
    retention: retention(data.reviews),
    difficult: difficultCards(data, plans),
    weeks: cardWeeks(data, today, plans),
    decks: deckStats(data, today, plans),
  };
}

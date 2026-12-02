// The flashcard coach's facts, from the review history by fixed rules (no AI): which cards are
// weak, why, and what spaced repetition says is due. The AI then helps with those cards
// (explain_card, related_cards), and never changes their reviews or schedule.
import type { StudyData } from '@/data/analytics';
import type { IconName } from '@/components/ui';
import type { ExplainStyle } from '@/services/ai-api';

import { difficultCards, dueCardIds, type DifficultCard } from './card-stats';
import { schedules } from './srs';

/** Most weak cards listed (hardest first). */
export const MAX_WEAK_CARDS = 30;

export type CoachFacts = {
  /** Weak cards (see difficultCards: rated Hard last time, or Hard twice or more, not mastered since). */
  weak: DifficultCard[];
  /** Cards due today by spaced repetition. */
  due: number;
  /** Cards reviewed at least once. */
  reviewed: number;
};

/** The facts for one deck, or for every deck when `deckId` is null. */
export function coachFacts(data: StudyData, today: Date, deckId: string | null): CoachFacts {
  const plans = schedules(data.reviews);
  const inDeck = (card: { deckId: string }) => deckId === null || card.deckId === deckId;
  const weak = difficultCards(data, plans, Number.MAX_SAFE_INTEGER).filter(inDeck).slice(0, MAX_WEAK_CARDS);
  const cards = new Map(data.cards.map((c) => [c.id, c]));
  const due = dueCardIds(data, today, plans).filter((id) => {
    const card = cards.get(id);
    return card !== undefined && inDeck(card);
  }).length;
  const reviewed = data.cards.filter((c) => !c.deleted && inDeck(c) && plans.has(c.id)).length;
  return { weak, due, reviewed };
}

/** Why a card counts as weak, in words. */
export function weakReason(card: Pick<DifficultCard, 'hard' | 'reviews'>): string {
  return `Hard ${card.hard} of ${card.reviews} ${card.reviews === 1 ? 'review' : 'reviews'}`;
}

/** Weak cards grouped by deck, decks in order of their first (hardest) card. */
export function byDeck(cards: DifficultCard[]): { deckId: string; deckName: string; cards: DifficultCard[] }[] {
  const groups = new Map<string, { deckId: string; deckName: string; cards: DifficultCard[] }>();
  for (const card of cards) {
    const group = groups.get(card.deckId) ?? { deckId: card.deckId, deckName: card.deckName, cards: [] };
    group.cards.push(card);
    groups.set(card.deckId, group);
  }
  return [...groups.values()];
}

export const EXPLAIN_STYLES: { style: ExplainStyle; label: string; icon: IconName }[] = [
  { style: 'simpler', label: 'Simpler', icon: 'happy-outline' },
  { style: 'example', label: 'Example', icon: 'bulb-outline' },
  { style: 'analogy', label: 'Analogy', icon: 'swap-horizontal-outline' },
  { style: 'why', label: 'Why it’s true', icon: 'help-circle-outline' },
  { style: 'mnemonic', label: 'Memory aid', icon: 'sparkles-outline' },
];

/** A card's back with an explanation added under it (the front, and the card's reviews, stay). */
export function backWithExplanation(back: string, explanation: string): string {
  return `${back.trim()}\n\n**Another way to see it:**\n${explanation.trim()}`;
}

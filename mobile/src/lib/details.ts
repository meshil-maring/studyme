// Dates shown in the Details sheet about decks, cards, folders and notes.
import type { DeckWithCount } from '@/data/types';

/** The date and time in full, for the Details sheet. */
export function fullDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** When the deck or any of its cards last changed. */
export function deckEditedAt(deck: DeckWithCount): string {
  const cards = deck.cardsEditedAt ?? '';
  return cards > deck.updatedAt ? cards : deck.updatedAt;
}

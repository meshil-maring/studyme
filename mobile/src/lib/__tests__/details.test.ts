import type { DeckWithCount } from '@/data/types';
import { deckEditedAt, fullDate } from '@/lib/details';

const at = (month: number, day: number) => new Date(2026, month, day, 9).toISOString();

describe('fullDate', () => {
  it('is empty for a bad date', () => {
    expect(fullDate('')).toBe('');
    expect(fullDate(at(10, 29))).toContain('2026');
  });
});

describe('deckEditedAt', () => {
  it('is the latest change to the deck or its cards', () => {
    const deck = { updatedAt: at(10, 1) } as DeckWithCount;
    expect(deckEditedAt(deck)).toBe(deck.updatedAt);
    expect(deckEditedAt({ ...deck, cardsEditedAt: at(10, 20) })).toBe(at(10, 20));
    expect(deckEditedAt({ ...deck, cardsEditedAt: at(9, 20) })).toBe(deck.updatedAt);
  });
});

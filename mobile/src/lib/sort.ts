// "Sort by" for the lists of notes, decks and cards. The choices are saved per list (data/settings.ts).
import type { Card, DeckWithCount, FolderWithCounts, Note } from '@/data/types';
import { deckEditedAt } from '@/lib/details';
import { ratingOf, type RatingFilter } from '@/lib/revision';

/** The lists that can be sorted: notes and folders, decks, and the cards in a deck. */
export type SortArea = 'notes' | 'decks' | 'cards';

/** Each list's choices, the one used until another is picked first. */
export const SORT_OPTIONS = {
  // "default" keeps folders A to Z and notes oldest first.
  notes: ['default', 'name', 'name-desc', 'newest', 'oldest', 'edited'],
  decks: ['edited', 'name', 'name-desc', 'newest', 'oldest', 'studied', 'cards'],
  cards: ['oldest', 'newest', 'edited', 'name', 'name-desc', 'hardest'],
} as const;

export type SortOrder<A extends SortArea = SortArea> = (typeof SORT_OPTIONS)[A][number];

const LABELS: Record<SortOrder, string> = {
  default: 'Default',
  name: 'Name: A to Z',
  'name-desc': 'Name: Z to A',
  newest: 'Newest first',
  oldest: 'Oldest first',
  edited: 'Last edited',
  studied: 'Last studied',
  cards: 'Most cards',
  hardest: 'Hardest first',
};

export function sortLabel(area: SortArea, order: SortOrder): string {
  // A card has no name; it is sorted by its question.
  if (area === 'cards' && order === 'name') return 'Question: A to Z';
  if (area === 'cards' && order === 'name-desc') return 'Question: Z to A';
  return LABELS[order];
}

type Dated = { createdAt: string; updatedAt: string };
type Compare<T> = (a: T, b: T) => number;

/** "Chapter 2" before "Chapter 10", capitals ignored. */
const byText = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const later = (a: string | null, b: string | null) => (b ?? '').localeCompare(a ?? '');

/** The orders every list has. */
function common<T extends Dated>(order: SortOrder, name: (item: T) => string): Compare<T> | null {
  if (order === 'name') return (a, b) => byText(name(a), name(b));
  if (order === 'name-desc') return (a, b) => byText(name(b), name(a));
  if (order === 'newest') return (a, b) => later(a.createdAt, b.createdAt);
  if (order === 'oldest') return (a, b) => later(b.createdAt, a.createdAt);
  if (order === 'edited') return (a, b) => later(a.updatedAt, b.updatedAt);
  return null;
}

/** A sorted copy; items that tie keep the order they came in. */
function sorted<T>(list: T[], compare: Compare<T> | null): T[] {
  return compare ? [...list].sort(compare) : list;
}

export function sortNotes<T extends Note>(notes: T[], order: SortOrder<'notes'>): T[] {
  return sorted(notes, common<T>(order, (note) => note.title));
}

export function sortFolders<T extends FolderWithCounts>(folders: T[], order: SortOrder<'notes'>): T[] {
  return sorted(folders, common<T>(order, (folder) => folder.name));
}

export function sortDecks(decks: DeckWithCount[], order: SortOrder<'decks'>): DeckWithCount[] {
  if (order === 'studied') return sorted(decks, (a, b) => later(a.lastStudiedAt, b.lastStudiedAt));
  if (order === 'cards') return sorted(decks, (a, b) => b.cardCount - a.cardCount);
  // A deck counts as edited when its cards are, not only its name.
  if (order === 'edited') return sorted(decks, (a, b) => later(deckEditedAt(a), deckEditedAt(b)));
  return sorted(decks, common<DeckWithCount>(order, (deck) => deck.name));
}

// Cards not studied yet come before the easy ones: they still need a look.
const DIFFICULTY: Record<RatingFilter, number> = { hard: 0, ok: 1, new: 2, easy: 3 };

export function sortCards(cards: Card[], order: SortOrder<'cards'>): Card[] {
  if (order === 'hardest') return sorted(cards, (a, b) => DIFFICULTY[ratingOf(a)] - DIFFICULTY[ratingOf(b)]);
  return sorted(cards, common<Card>(order, (card) => card.front));
}

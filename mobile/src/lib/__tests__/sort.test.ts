import type { Card, DeckWithCount, Note } from '@/data/types';
import { sortCards, sortDecks, sortNotes } from '@/lib/sort';

const note = (title: string, createdAt: string, updatedAt = createdAt) => ({ title, createdAt, updatedAt }) as Note;
const titles = (notes: Note[]) => notes.map((n) => n.title);

describe('sorting', () => {
  const notes = [note('Chapter 10', '2026-01-01', '2026-01-05'), note('chapter 2', '2026-01-02'), note('Atoms', '2026-01-03')];

  it('keeps the given order for "default"', () => {
    expect(sortNotes(notes, 'default')).toEqual(notes);
  });

  it('sorts by name (numbers as numbers) and by dates', () => {
    expect(titles(sortNotes(notes, 'name'))).toEqual(['Atoms', 'chapter 2', 'Chapter 10']);
    expect(titles(sortNotes(notes, 'name-desc'))).toEqual(['Chapter 10', 'chapter 2', 'Atoms']);
    expect(titles(sortNotes(notes, 'newest'))).toEqual(['Atoms', 'chapter 2', 'Chapter 10']);
    expect(titles(sortNotes(notes, 'oldest'))).toEqual(['Chapter 10', 'chapter 2', 'Atoms']);
    expect(titles(sortNotes(notes, 'edited'))).toEqual(['Chapter 10', 'Atoms', 'chapter 2']);
    // The list passed in is left as it was.
    expect(titles(notes)).toEqual(['Chapter 10', 'chapter 2', 'Atoms']);
  });

  it('sorts decks by last studied (never studied last) and by most cards', () => {
    const decks = [
      { id: 'never', lastStudiedAt: null, cardCount: 5 },
      { id: 'old', lastStudiedAt: '2026-01-01', cardCount: 9 },
      { id: 'recent', lastStudiedAt: '2026-02-01', cardCount: 1 },
    ] as DeckWithCount[];
    expect(sortDecks(decks, 'studied').map((d) => d.id)).toEqual(['recent', 'old', 'never']);
    expect(sortDecks(decks, 'cards').map((d) => d.id)).toEqual(['old', 'never', 'recent']);
  });

  it('puts the hardest cards first', () => {
    const cards = [
      { id: 'easy', rating: 'easy' },
      { id: 'new', rating: null },
      { id: 'hard', rating: 'hard' },
      { id: 'ok', rating: 'ok' },
    ] as Card[];
    expect(sortCards(cards, 'hardest').map((c) => c.id)).toEqual(['hard', 'ok', 'new', 'easy']);
  });
});

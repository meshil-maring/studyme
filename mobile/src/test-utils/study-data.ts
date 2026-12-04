// Study history built by hand for the statistics tests.
import type { Review, StudyData, TimeSpent } from '@/data/analytics';
import type { Rating } from '@/data/types';

export function studyData(overrides: Partial<StudyData> = {}): StudyData {
  return {
    activity: new Map(),
    reviews: [],
    time: [],
    goals: [],
    cards: [],
    decks: [],
    noteFolders: new Map(),
    wins: [],
    pathDecks: new Map(),
    ...overrides,
  };
}

/** Days as [day, cards, seconds]. */
export const activity = (...days: [string, number, number][]): StudyData['activity'] =>
  new Map(days.map(([day, cards, seconds]) => [day, { day, cards, seconds }]));

export const review = (day: string, rating: Rating, cardId = 'c1', deckId = 'd1'): Review => ({
  cardId,
  deckId,
  day,
  hour: 9,
  rating,
});

export const timeSpent = (id: string, day: string, seconds: number, overrides: Partial<TimeSpent> = {}): TimeSpent => ({
  id,
  type: 'session',
  day,
  hour: 9,
  startedAt: `${day}T09:00:00.000Z`,
  deckId: 'd1',
  noteId: null,
  seconds,
  pathId: null,
  ...overrides,
});

export const deck = (id: string, name: string, deleted = false, studySeconds = 0) => ({ id, name, deleted, studySeconds });

export const card = (id: string, deckId = 'd1', deleted = false) => ({
  id,
  deckId,
  front: `Question ${id}`,
  createdDay: '2026-01-01',
  deleted,
});

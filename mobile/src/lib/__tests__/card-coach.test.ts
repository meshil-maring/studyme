import { backWithExplanation, byDeck, coachFacts, weakReason } from '@/lib/card-coach';
import { card, deck, review, studyData } from '@/test-utils/study-data';

const TODAY = new Date(2026, 11, 2);

describe('coachFacts', () => {
  const data = studyData({
    decks: [deck('d1', 'Physics'), deck('d2', 'Chemistry')],
    cards: [card('c1', 'd1'), card('c2', 'd1'), card('c3', 'd2'), card('c4', 'd2', true)],
    reviews: [
      // c1: Hard twice → weak.
      review('2026-11-20', 'hard', 'c1', 'd1'),
      review('2026-11-21', 'hard', 'c1', 'd1'),
      // c2: fine.
      review('2026-11-20', 'easy', 'c2', 'd1'),
      // c3: Hard last time → weak.
      review('2026-11-30', 'hard', 'c3', 'd2'),
      // c4: weak but deleted.
      review('2026-11-30', 'hard', 'c4', 'd2'),
    ],
  });

  it('lists the weak cards of every deck, hardest first, and what is due', () => {
    const facts = coachFacts(data, TODAY, null);
    expect(facts.weak.map((c) => c.id)).toEqual(['c1', 'c3']);
    expect(facts.reviewed).toBe(3);
    // All three reviewed cards are due by now (Hard = due the next day; Easy = 3 days).
    expect(facts.due).toBe(3);
  });

  it('keeps to one deck when asked', () => {
    const facts = coachFacts(data, TODAY, 'd2');
    expect(facts.weak.map((c) => [c.id, c.deckName])).toEqual([['c3', 'Chemistry']]);
    expect(facts.due).toBe(1);
  });

  it('groups weak cards by deck and says why each is weak', () => {
    const facts = coachFacts(data, TODAY, null);
    expect(byDeck(facts.weak).map((g) => [g.deckName, g.cards.length])).toEqual([
      ['Physics', 1],
      ['Chemistry', 1],
    ]);
    expect(weakReason(facts.weak[0])).toBe('Hard 2 of 2 reviews');
    expect(weakReason({ hard: 1, reviews: 1 })).toBe('Hard 1 of 1 review');
  });
});

describe('backWithExplanation', () => {
  it('adds the explanation under the answer', () => {
    expect(backWithExplanation(' T1 / Tp ', ' Like workers sharing a job. ')).toBe('T1 / Tp\n\n**Another way to see it:**\nLike workers sharing a job.');
  });
});

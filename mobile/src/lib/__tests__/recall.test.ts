import { compareRecall, isRecallDue, RECALL_DELAYS, recallDayLabel, recallTime, recallWhen, recallWords } from '@/lib/recall';

describe('recallWords', () => {
  it('drops formatting, punctuation, case and accents', () => {
    expect(recallWords('**Mitochondria**, the *powerhouse*!')).toEqual(['mitochondria', 'the', 'powerhouse']);
    expect(recallWords('Café crème')).toEqual(['cafe', 'creme']);
  });
});

describe('compareRecall', () => {
  it('is a match when the words are the same', () => {
    expect(compareRecall('paris', 'Paris.')).toEqual({ verdict: 'match', score: 1, missed: [] });
  });

  it('ignores little words, word order, plurals and small typos', () => {
    expect(compareRecall('powerhouse of cell', 'The mitochondria is the powerhouse of the cell').verdict).toBe('close');
    expect(compareRecall('mitochondria powerhouse cells', 'The mitochondria is the powerhouse of the cell').verdict).toBe(
      'match',
    );
    expect(compareRecall('photosynthesys', 'Photosynthesis').verdict).toBe('match');
  });

  it('lists the key words that were missed', () => {
    const result = compareRecall('light energy', 'Plants turn light energy into chemical energy');
    expect(result.verdict).toBe('close');
    expect(result.missed).toEqual(['plants', 'turn', 'chemical']);
  });

  it('is not quite when little of the answer was typed', () => {
    const result = compareRecall('no idea', 'Plants turn light energy into chemical energy');
    expect(result.verdict).toBe('off');
    expect(result.score).toBe(0);
  });

  it('does not count short words as typos of each other', () => {
    expect(compareRecall('cat', 'car').verdict).toBe('off');
  });

  it('handles an empty typed answer', () => {
    expect(compareRecall('  ', 'Paris').verdict).toBe('off');
  });

  it('works with answers made only of little words', () => {
    expect(compareRecall('be or not to be', 'To be or not to be').verdict).toBe('match');
    expect(compareRecall('to be', 'To be or not to be').verdict).toBe('close');
  });
});

describe('recall me', () => {
  const now = new Date(2026, 11, 7, 10, 0); // Monday 7 Dec 2026, 10:00

  it('works out when a card comes back', () => {
    const fiveMin = RECALL_DELAYS.find((d) => d.key === '5m')!;
    const threeDays = RECALL_DELAYS.find((d) => d.key === '3d')!;
    expect(recallTime(fiveMin, now)).toEqual(new Date(2026, 11, 7, 10, 5));
    expect(recallTime(threeDays, now)).toEqual(new Date(2026, 11, 10, 10, 0));
    expect(RECALL_DELAYS.map((d) => d.label)).toEqual(['1 min', '5 min', '10 min', '1 day', '3 days', '7 days']);
  });

  it('knows when a recall is due', () => {
    expect(isRecallDue(null, now)).toBe(false);
    expect(isRecallDue(new Date(2026, 11, 7, 9, 59).toISOString(), now)).toBe(true);
    expect(isRecallDue(new Date(2026, 11, 7, 10, 1).toISOString(), now)).toBe(false);
  });

  it('names the day and says when, shortly', () => {
    expect(recallDayLabel(new Date(2026, 11, 7, 23, 0), now)).toBe('Today');
    expect(recallDayLabel(new Date(2026, 11, 8, 1, 0), now)).toBe('Tomorrow');
    expect(recallWhen(new Date(2026, 11, 7, 9, 0), now)).toBe('now');
    expect(recallWhen(new Date(2026, 11, 7, 10, 4, 30), now)).toBe('in 5 min');
    expect(recallWhen(new Date(2026, 11, 8, 10, 0), now)).toMatch(/^Tomorrow /);
  });
});

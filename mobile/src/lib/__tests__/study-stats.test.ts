import type { DayActivity } from '@/data/activity';
import { bestDay, monthlyTotals, sumRange, weekdayCounts, weeklyTotals } from '@/lib/study-stats';

const history = new Map<string, DayActivity>(
  [
    { day: '2026-10-31', cards: 4, seconds: 900 }, // Saturday
    { day: '2026-11-21', cards: 10, seconds: 60 }, // Saturday
    { day: '2026-11-22', cards: 2, seconds: 300 }, // Sunday
    { day: '2026-11-25', cards: 10, seconds: 120 }, // Wednesday
  ].map((entry) => [entry.day, entry]),
);
const today = new Date(2026, 10, 25);

describe('study stats', () => {
  it('adds up a run of days, both ends included', () => {
    expect(sumRange(history, today, 4)).toEqual({ days: 2, cards: 12, seconds: 420 });
    expect(sumRange(history, today, 5)).toEqual({ days: 3, cards: 22, seconds: 480 });
  });

  it('splits weeks on Sunday, oldest first', () => {
    const [previous, current] = weeklyTotals(history, today, 2);

    expect(previous).toMatchObject({ start: new Date(2026, 10, 15), days: 1, cards: 10 });
    expect(current).toMatchObject({ start: new Date(2026, 10, 22), days: 2, cards: 12 });
  });

  it('totals each month, newest first', () => {
    expect(monthlyTotals(history)).toEqual([
      { year: 2026, month: 10, days: 3, cards: 22, seconds: 480 },
      { year: 2026, month: 9, days: 1, cards: 4, seconds: 900 },
    ]);
  });

  it('finds the best day, taking the latest of a tie', () => {
    expect(bestDay(history, 'seconds')?.day).toBe('2026-10-31');
    expect(bestDay(history, 'cards')?.day).toBe('2026-11-25');
    expect(bestDay(new Map(), 'cards')).toBeNull();
  });

  it('counts study days by weekday', () => {
    expect(weekdayCounts(history)).toEqual([1, 0, 0, 1, 0, 0, 2]);
  });
});

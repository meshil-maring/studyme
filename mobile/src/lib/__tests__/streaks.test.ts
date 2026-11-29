import { addDays, dayKey } from '@/lib/dates';
import { dayStreakReached, streaks } from '@/lib/streaks';

const march = (d: number) => `2026-03-${String(d).padStart(2, '0')}`;
const days = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => march(from + i));
const on = (d: number) => new Date(2026, 2, d, 12);
const run = (studied: string[], today: number) => streaks(new Set(studied), on(today));

describe('streaks', () => {
  it('is empty with no history', () => {
    expect(run([], 10)).toEqual({ current: 0, longest: 0, freezes: 0, frozen: [], runs: [] });
  });

  it('keeps the streak until today is over, and breaks it after a missed day', () => {
    expect(run(days(1, 3), 4).current).toBe(3);
    expect(run(days(1, 3), 5)).toMatchObject({ current: 0, longest: 3 });
  });

  it('earns a freeze every 7 study days, holding at most 2', () => {
    expect(run(days(1, 6), 6).freezes).toBe(0);
    expect(run(days(1, 7), 7).freezes).toBe(1);
    expect(run(days(1, 28), 28).freezes).toBe(2);
  });

  it('spends a freeze on a missed day, without counting it as study', () => {
    expect(run([...days(1, 7), march(9)], 9)).toMatchObject({ current: 8, freezes: 0, frozen: [march(8)] });
    // Still waiting for today: yesterday is covered.
    expect(run(days(1, 7), 9)).toMatchObject({ current: 7, freezes: 0, frozen: [march(8)] });
  });

  it('keeps the freezes when there are not enough to save the streak', () => {
    expect(run([...days(1, 7), march(10)], 10)).toMatchObject({ current: 1, longest: 7, freezes: 1, frozen: [] });
    expect(run(days(1, 7), 12)).toMatchObject({ current: 0, freezes: 1, frozen: [] });
  });

  it('ignores days in the future (another device in a later time zone)', () => {
    expect(run([march(9), march(10), march(11)], 10).current).toBe(2);
  });

  it('counts across a month end and a year end', () => {
    const studied = Array.from({ length: 5 }, (_, i) => dayKey(addDays(new Date(2025, 11, 29), i)));
    expect(streaks(new Set(studied), new Date(2026, 0, 2)).current).toBe(5);
  });

  it('says when a streak length was first reached', () => {
    const { runs } = run([...days(1, 2), ...days(10, 14)], 14);
    expect(dayStreakReached(runs, 3)).toBe(march(12));
    expect(dayStreakReached(runs, 7)).toBeNull();
  });
});

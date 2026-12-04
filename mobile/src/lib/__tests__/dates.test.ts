import { addDays, dayKey, fromDayKey, syncedAgo } from '@/lib/dates';

describe('dayKey', () => {
  it('uses the local date with zero padding', () => {
    expect(dayKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(dayKey(fromDayKey('2026-03-09'))).toBe('2026-03-09');
  });

  it('adds days across month and year ends', () => {
    expect(dayKey(addDays(new Date(2026, 11, 31), 1))).toBe('2027-01-01');
    expect(dayKey(addDays(new Date(2026, 2, 1), -1))).toBe('2026-02-28');
  });
});

describe('syncedAgo', () => {
  const now = new Date('2026-11-25T12:00:00Z');
  it('says how long ago a sync was', () => {
    expect(syncedAgo('2026-11-25T11:59:40Z', now)).toBe('just now');
    expect(syncedAgo('2026-11-25T11:55:00Z', now)).toBe('5 min ago');
    expect(syncedAgo('2026-11-25T09:00:00Z', now)).toBe('3 h ago');
  });
});

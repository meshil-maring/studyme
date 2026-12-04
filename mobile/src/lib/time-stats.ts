// Study time statistics for a day, week, month or year, compared with the one before.
import type { StudyData, TimeSpent } from '@/data/analytics';

import { addDays, dayKey, daysBetween, monthStart, MONTHS, shortDate, weekStart, WEEKDAYS } from './dates';

export const PERIODS = ['day', 'week', 'month', 'year'] as const;
export type Period = (typeof PERIODS)[number];

export type Range = { start: Date; end: Date; label: string };

/** The period `offset` periods from the one `today` is in (0 = this one, -1 = the last). */
export function periodRange(period: Period, today: Date, offset = 0): Range {
  if (period === 'day') {
    const start = addDays(today, offset);
    const label = offset === 0 ? 'Today' : offset === -1 ? 'Yesterday' : shortDate(start);
    return { start, end: start, label };
  }
  if (period === 'week') {
    const start = addDays(weekStart(today), offset * 7);
    const label = offset === 0 ? 'This week' : `Week of ${shortDate(start)}`;
    return { start, end: addDays(start, 6), label };
  }
  if (period === 'month') {
    const start = new Date(today.getFullYear(), today.getMonth() + offset, 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
    return { start, end, label: `${MONTHS[start.getMonth()]} ${start.getFullYear()}` };
  }
  const year = today.getFullYear() + offset;
  return { start: new Date(year, 0, 1), end: new Date(year, 11, 31), label: String(year) };
}

/** The biggest rise shown as a number: past it, "999%+" (after a near-empty week a rise reads +68,000%). */
export const MAX_CHANGE_PERCENT = 999;

/**
 * `now` against `before` as a whole percentage, or null with nothing before to compare with. A rise
 * past MAX_CHANGE_PERCENT is given as that, with `capped` set.
 */
export function percentChange(now: number, before: number): { percent: number; capped: boolean } | null {
  if (before <= 0) return null;
  const percent = Math.round((now / before - 1) * 100);
  return percent > MAX_CHANGE_PERCENT ? { percent: MAX_CHANGE_PERCENT, capped: true } : { percent, capped: false };
}

/**
 * The same stretch of the period before: all of it, or, for a period still going, only as many
 * days as have passed, so a week half over isn't compared with a whole one.
 */
export function previousRange(period: Period, today: Date, offset: number): Range {
  const previous = periodRange(period, today, offset - 1);
  if (offset !== 0) return previous;
  const current = periodRange(period, today, 0);
  const end = addDays(previous.start, daysBetween(current.start, today));
  return { ...previous, end: end < previous.end ? end : previous.end };
}

export const inRange = (day: string, range: Range) => day >= dayKey(range.start) && day <= dayKey(range.end);

export type Session = {
  id: string;
  type: 'session' | 'reading';
  day: string;
  hour: number;
  startedAt: string;
  deckIds: string[];
  noteId: string | null;
  seconds: number;
};

/** Study sessions (a round of cards, or a visit to a note), oldest first. */
export function sessions(time: TimeSpent[]): Session[] {
  // A session's rows are split by deck and day; their ids start with the session's.
  const byId = new Map<string, Session>();
  for (const row of time) {
    const id = row.id.split(':')[0];
    let session = byId.get(id);
    if (!session) {
      session = { id, type: row.type, day: row.day, hour: row.hour, startedAt: row.startedAt, deckIds: [], noteId: row.noteId, seconds: 0 };
      byId.set(id, session);
    }
    session.seconds += row.seconds;
    if (row.deckId && !session.deckIds.includes(row.deckId)) session.deckIds.push(row.deckId);
  }
  return [...byId.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export const TIMES_OF_DAY = [
  { label: 'Morning', hours: '5am–12pm', from: 5, to: 12 },
  { label: 'Afternoon', hours: '12–5pm', from: 12, to: 17 },
  { label: 'Evening', hours: '5–9pm', from: 17, to: 21 },
  { label: 'Night', hours: '9pm–5am', from: 21, to: 29 },
] as const;

/** Seconds studied in each part of the day. */
export function timeOfDay(time: TimeSpent[]): { label: string; hours: string; seconds: number }[] {
  return TIMES_OF_DAY.map(({ label, hours, from, to }) => ({
    label,
    hours,
    seconds: time
      .filter((t) => (t.hour >= from && t.hour < to) || (to > 24 && t.hour < to - 24))
      .reduce((sum, t) => sum + t.seconds, 0),
  }));
}

export type Share = { key: string; name: string; seconds: number };

function shares(entries: [key: string, name: string, seconds: number][]): Share[] {
  const totals = new Map<string, Share>();
  for (const [key, name, seconds] of entries) {
    const share = totals.get(key) ?? { key, name, seconds: 0 };
    share.seconds += seconds;
    totals.set(key, share);
  }
  return [...totals.values()].sort((a, b) => b.seconds - a.seconds);
}

export type Bucket = { key: string; label: string; seconds: number; cards: number };

function buckets(data: StudyData, period: Period, range: Range, time: TimeSpent[]): Bucket[] {
  if (period === 'day') {
    // Only events know the hour.
    return Array.from({ length: 24 }, (_, hour) => ({
      key: String(hour),
      label: `${hour}:00`,
      seconds: time.filter((t) => t.hour === hour).reduce((sum, t) => sum + t.seconds, 0),
      cards: data.reviews.filter((r) => r.day === dayKey(range.start) && r.hour === hour).length,
    }));
  }
  if (period === 'year') {
    return MONTHS.map((name, month) => {
      const prefix = `${range.start.getFullYear()}-${String(month + 1).padStart(2, '0')}`;
      const entries = [...data.activity.values()].filter((a) => a.day.startsWith(prefix));
      return {
        key: prefix,
        label: name,
        seconds: entries.reduce((sum, a) => sum + a.seconds, 0),
        cards: entries.reduce((sum, a) => sum + a.cards, 0),
      };
    });
  }
  return Array.from({ length: daysBetween(range.start, range.end) + 1 }, (_, i) => {
    const date = addDays(range.start, i);
    const entry = data.activity.get(dayKey(date));
    return {
      key: dayKey(date),
      label: period === 'week' ? WEEKDAYS[date.getDay()] : shortDate(date),
      seconds: entry?.seconds ?? 0,
      cards: entry?.cards ?? 0,
    };
  });
}

export function timeStats(data: StudyData, period: Period, today: Date, offset = 0) {
  const range = periodRange(period, today, offset);
  const previous = previousRange(period, today, offset);
  const days = [...data.activity.values()].filter((a) => inRange(a.day, range));
  const time = data.time.filter((t) => inRange(t.day, range));
  const seconds = days.reduce((sum, a) => sum + a.seconds, 0);
  const found = sessions(time);
  const sessionSeconds = found.reduce((sum, s) => sum + s.seconds, 0);
  const lastDay = range.end > today ? today : range.end;
  const elapsedDays = Math.max(1, daysBetween(range.start, lastDay) + 1);
  const best = days.reduce<(typeof days)[number] | null>(
    (top, a) => (a.seconds > (top?.seconds ?? 0) ? a : top),
    null,
  );
  const parts = timeOfDay(time);
  const deckName = new Map(data.decks.map((d) => [d.id, d.deleted ? `${d.name} (deleted)` : d.name]));

  return {
    range,
    seconds,
    cards: days.reduce((sum, a) => sum + a.cards, 0),
    activeDays: days.length,
    elapsedDays,
    dailyAverageSeconds: seconds / elapsedDays,
    sessionCount: found.length,
    averageSessionSeconds: found.length > 0 ? sessionSeconds / found.length : 0,
    bestDay: best,
    timeOfDay: parts,
    bestTimeOfDay: parts.reduce((top, p) => (p.seconds > (top?.seconds ?? 0) ? p : top), null as (typeof parts)[number] | null),
    buckets: buckets(data, period, range, time),
    deckTime: shares(
      time.filter((t) => t.deckId).map((t) => [t.deckId!, deckName.get(t.deckId!) ?? 'Deleted deck', t.seconds]),
    ),
    readingTime: shares(
      time
        .filter((t) => t.type === 'reading')
        .map((t) => {
          const folder = data.noteFolders.get(t.noteId ?? '') ?? '';
          return [folder, folder || 'Notes outside folders', t.seconds];
        }),
    ),
    previousSeconds: [...data.activity.values()]
      .filter((a) => inRange(a.day, previous))
      .reduce((sum, a) => sum + a.seconds, 0),
  };
}

/** The first day of the month `offset` months from today's, for the calendar. */
export const calendarMonth = (today: Date, offset: number) =>
  monthStart(new Date(today.getFullYear(), today.getMonth() + offset, 1));

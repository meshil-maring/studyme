// Weekly and monthly reports. They are worked out from the history when opened, so any past
// week or month can be read.
import type { StudyData } from '@/data/analytics';

import { achievements } from './achievements';
import { accuracy, deckStats, standing } from './card-stats';
import { dayKey, daysBetween, fromDayKey, monthStart, weekStart } from './dates';
import { goalDays, weeklyProgress } from './goals';
import { schedules } from './srs';
import { inRange, periodRange, previousRange, type Range } from './time-stats';

export type ReportKind = 'week' | 'month';

function totals(data: StudyData, range: Range) {
  const days = [...data.activity.values()].filter((a) => inRange(a.day, range));
  return {
    seconds: days.reduce((sum, a) => sum + a.seconds, 0),
    activeDays: days.length,
    cards: days.reduce((sum, a) => sum + a.cards, 0),
    accuracy: accuracy(data.reviews.filter((r) => inRange(r.day, range))),
  };
}

/** How many reports back there is something to show (0 = only the current one). */
export function oldestOffset(data: StudyData, kind: ReportKind, today: Date): number {
  const first = [...data.activity.keys()].sort()[0];
  if (!first) return 0;
  const date = fromDayKey(first);
  if (kind === 'week') return -Math.round(daysBetween(weekStart(date), weekStart(today)) / 7) || 0;
  const from = monthStart(date);
  return -((today.getFullYear() - from.getFullYear()) * 12 + today.getMonth() - from.getMonth()) || 0;
}

export function report(data: StudyData, kind: ReportKind, today: Date, offset = 0) {
  const range = periodRange(kind, today, offset);
  const lastDay = range.end > today ? today : range.end;
  const days = Math.max(1, daysBetween(range.start, lastDay) + 1);
  const current = totals(data, range);
  const previous = totals(data, previousRange(kind, today, offset));
  const plans = schedules(data.reviews);
  const reviews = data.reviews.filter((r) => inRange(r.day, range));
  const time = data.time.filter((t) => inRange(t.day, range));
  const goalMet = goalDays(data.activity, data.goals).filter((day) => inRange(day, range)).length;

  const decks = deckStats(data, today, plans)
    .map((deck) => {
      const own = reviews.filter((r) => r.deckId === deck.deckId);
      const percent = accuracy(own);
      return {
        deckId: deck.deckId,
        name: deck.name,
        seconds: time.filter((t) => t.deckId === deck.deckId).reduce((sum, t) => sum + t.seconds, 0),
        reviews: own.length,
        accuracy: percent,
        standing: standing(own.length, percent),
      };
    })
    .filter((d) => d.seconds > 0 || d.reviews > 0)
    .sort((a, b) => b.seconds - a.seconds);

  // Cards that became mastered in this period and still were at its end.
  const newlyMastered = [...plans.values()].filter((plan) => {
    const changes = plan.masteryChanges.filter((c) => c.day <= dayKey(range.end));
    const last = changes[changes.length - 1];
    return !!last?.mastered && inRange(last.day, range);
  }).length;

  const toImprove: string[] = [];
  for (const deck of decks) {
    if (deck.standing === 'needs-work') toImprove.push(`${deck.name}: ${deck.accuracy}% of reviews remembered.`);
  }
  if (current.activeDays < Math.ceil(days * 0.6)) {
    toImprove.push(`Studied on ${current.activeDays} of ${days} days: short sessions more often help most.`);
  }
  if (goalMet < Math.ceil(days / 2)) toImprove.push(`Daily goal met on ${goalMet} of ${days} days.`);

  return {
    range,
    days,
    ...current,
    goalMet,
    weeklyGoal: kind === 'week' ? weeklyProgress(data.activity, data.goals, lastDay) : null,
    newlyMastered,
    previous,
    decks,
    achievements: achievements(data, today).earned.filter((a) => inRange(a.earnedOn!, range)),
    toImprove,
  };
}

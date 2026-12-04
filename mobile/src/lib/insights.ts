// Study tips and plans made on the device from the measured statistics, by fixed rules (no
// AI). A connected AI app can read the same facts and give fuller advice (the MCP tool
// get_study_stats).
import type { StudyData } from '@/data/analytics';

import { cardStats } from './card-stats';
import { addDays, dayKey, daysBetween, fromDayKey, WEEKDAY_NAMES } from './dates';
import { dailyProgress, goalDays, goalsOn, weeklyProgress } from './goals';
import { goalStreaks } from './streaks';
import { sessions, timeOfDay } from './time-stats';

export type Tip = {
  id: string;
  title: string;
  detail: string;
  action?:
    | { label: string; to: 'due' | 'flashcards' }
    | { label: string; to: 'deck'; deckId: string }
    | { label: string; to: 'quiz'; quizId: string; retry?: boolean };
};

const minutes = (seconds: number) => Math.max(1, Math.ceil(seconds / 60));
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What to do today, most useful first. */
export function todayPlan(data: StudyData, today: Date): Tip[] {
  const stats = cardStats(data, today);
  const goal = dailyProgress(data.activity, data.goals, today);
  const plan: Tip[] = [];
  if (stats.due > 0) {
    plan.push({
      id: 'due',
      title: `Revise ${count(stats.due, 'card')} due today`,
      detail: 'Cards are easiest to keep when revised just as they come due.',
      action: { label: 'Revise due cards', to: 'due' },
    });
  }
  const weak = stats.decks
    .filter((d) => d.standing === 'needs-work')
    .sort((a, b) => a.accuracy! - b.accuracy!)[0];
  if (weak) {
    plan.push({
      id: 'weak',
      title: `Practise ${weak.name}`,
      detail: `${weak.accuracy}% of its ${weak.reviews} reviews were remembered, your lowest.`,
      action: { label: 'Open deck', to: 'deck', deckId: weak.deckId },
    });
  }
  const fresh = stats.decks.filter((d) => d.cards > d.reviewed).sort((a, b) => b.cards - b.reviewed - (a.cards - a.reviewed))[0];
  if (fresh && stats.due < 20) {
    plan.push({
      id: 'new',
      title: `Start new cards in ${fresh.name}`,
      detail: `${count(fresh.cards - fresh.reviewed, 'card')} not reviewed yet.`,
      action: { label: 'Open deck', to: 'deck', deckId: fresh.deckId },
    });
  }
  if (!goal.met) {
    plan.push({
      id: 'goal',
      title: `Study ${count(minutes(goal.remainingSeconds), 'more minute')}`,
      detail: `That meets today's goal of ${count(goal.targetSeconds / 60, 'minute')}.`,
      action: { label: 'Go to flashcards', to: 'flashcards' },
    });
  }
  return plan;
}

export type PlanDay = { day: string; label: string; minutes: number };

/**
 * The rest of this week: what is left of the weekly time goal, shared over the days remaining
 * (at least the daily goal each day).
 */
export function weekPlan(data: StudyData, today: Date): PlanDay[] {
  const week = weeklyProgress(data.activity, data.goals, today);
  const daily = goalsOn(data.goals, dayKey(today)).dailyMinutes;
  const doneToday = dailyProgress(data.activity, data.goals, today).met;
  const first = doneToday ? 1 : 0;
  const left = 6 - today.getDay() + 1 - first;
  if (left <= 0) return [];
  const each = Math.max(daily, Math.ceil((week.targetSeconds - week.seconds) / 60 / left));
  return Array.from({ length: left }, (_, i) => {
    const date = addDays(today, i + first);
    const offset = i + first;
    return {
      day: dayKey(date),
      label: offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : WEEKDAY_NAMES[date.getDay()],
      minutes: each,
    };
  });
}

/** Observations about how and when the student studies. */
export function habits(data: StudyData, today: Date): Tip[] {
  if (data.activity.size === 0) return [];
  const found: Tip[] = [];
  const streak = goalStreaks(data.activity, data.goals, today);
  if (streak.current > 0 && !goalDays(data.activity, data.goals).includes(dayKey(today))) {
    found.push({
      id: 'streak',
      title: `Your ${streak.current}-day streak needs today`,
      detail: streak.freezes > 0 ? 'A streak freeze will cover a miss, but studying keeps it for later.' : `Reach your daily goal (${goalsOn(data.goals, dayKey(today)).dailyMinutes} min) to keep it.`,
    });
  }

  const from = dayKey(addDays(today, -27));
  const recent = data.time.filter((t) => t.day >= from);
  const best = timeOfDay(recent).sort((a, b) => b.seconds - a.seconds)[0];
  const recentSessions = sessions(recent);
  if (best.seconds > 0 && recentSessions.length >= 5) {
    found.push({
      id: 'time-of-day',
      title: `You study most in the ${best.label.toLowerCase()}`,
      detail: `Most of your last 28 days' study time was ${best.hours}. Keeping a set time builds the habit.`,
    });
    const average = recentSessions.reduce((sum, s) => sum + s.seconds, 0) / recentSessions.length;
    found.push({
      id: 'session-length',
      title: `Your sessions average ${count(minutes(average), 'minute')}`,
      detail: average > 45 * 60 ? 'Long sessions tire memory: try the Pomodoro timer for breaks.' : 'Short, regular sessions are a good way to remember.',
    });
  }

  const thisWeek = [...data.activity.keys()].filter((d) => d > dayKey(addDays(today, -7))).length;
  const lastWeek = [...data.activity.keys()].filter(
    (d) => d > dayKey(addDays(today, -14)) && d <= dayKey(addDays(today, -7)),
  ).length;
  if (thisWeek !== lastWeek && lastWeek > 0) {
    found.push({
      id: 'trend',
      title: thisWeek > lastWeek ? 'You are studying more often' : 'You are studying less often',
      detail: `${count(thisWeek, 'day')} in the last 7, ${count(lastWeek, 'day')} in the 7 before.`,
    });
  }
  return found;
}

/** Fewer days of history than this can't say anything about the next month. */
export const MIN_PREDICTION_DAYS = 14;

/** The next 30 days if study carries on as in the last 28. An estimate, not a promise. */
export function prediction(data: StudyData, today: Date) {
  const first = [...data.activity.keys()].sort()[0];
  if (!first) return null;
  const history = daysBetween(fromDayKey(first), today) + 1;
  if (history < MIN_PREDICTION_DAYS) return null;
  const days = Math.min(28, history);
  const from = dayKey(addDays(today, 1 - days));
  const recent = [...data.activity.values()].filter((a) => a.day >= from);
  const scale = 30 / days;
  return {
    basedOnDays: days,
    studyDays: Math.round(recent.length * scale),
    seconds: Math.round(recent.reduce((sum, a) => sum + a.seconds, 0) * scale),
    cards: Math.round(recent.reduce((sum, a) => sum + a.cards, 0) * scale),
  };
}

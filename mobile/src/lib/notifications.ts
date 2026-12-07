// Phone notifications worked out on the device: the streak saver, due reviews and the weekly
// summary (services/notifications.ts schedules them), and the kinds there are. Like the study
// reminder and learning-path session alerts, they're local notifications: nothing is sent from a
// server. Each kind's ids start with its own prefix, so changing one kind never cancels another's.
import type { StudyData } from '@/data/analytics';

import { achievements, XP } from './achievements';
import { dueCardIds } from './card-stats';
import { addDays, dayKey, weekStart } from './dates';
import { goalDays, goalsOn, weeklyProgress } from './goals';
import { memoryPlan, type MemoryItem, type MemoryReview } from './memories';
import { duration } from './path-view';
import { recallMessage } from './recall';
import { schedules } from './srs';
import { goalStreaks } from './streaks';

/** Each kind of notification: the start of its ids and its Android channel (named in the phone's settings). */
export const KINDS = {
  studyReminder: { prefix: 'study-reminder-', channel: 'study-reminders', name: 'Study reminders' },
  pathSession: { prefix: 'path-session-', channel: 'path-sessions', name: 'Learning path sessions' },
  streakSaver: { prefix: 'streak-saver-', channel: 'streak-saver', name: 'Streak saver' },
  dueReviews: { prefix: 'due-reviews-', channel: 'due-reviews', name: 'Due reviews' },
  weeklySummary: { prefix: 'weekly-summary-', channel: 'weekly-summary', name: 'Weekly summary' },
  aiResults: { prefix: 'ai-results-', channel: 'ai-results', name: 'AI results' },
  recallCards: { prefix: 'recall-card-', channel: 'recall-cards', name: 'Recall me reminders' },
  calendarReminder: { prefix: 'calendar-reminder-', channel: 'calendar-reminders', name: 'Calendar reminders' },
} as const;

export type Kind = keyof typeof KINDS;

/** The kind an id belongs to; null for none (study reminders from before they had ids of ours). */
export function kindOf(id: string): Kind | null {
  return (Object.keys(KINDS) as Kind[]).find((kind) => id.startsWith(KINDS[kind].prefix)) ?? null;
}

/** A notification to show at `at`; tapping it opens `url` (an app route). */
export type PhoneAlert = { id: string; at: Date; title: string; body: string; url: string };

export type AlertTime = { enabled: boolean; hour: number; minute: number };

/** The notifications wanted on this device (data/notifications.ts keeps them; they aren't synced). */
export type NotificationPrefs = {
  streakSaver: AlertTime;
  dueReviews: AlertTime;
  /** On Sundays. */
  weeklySummary: AlertTime;
  /** When AI work done in the background is ready while the app isn't open. */
  aiResults: boolean;
  /** When "Recall me" cards are ready: the phone's notification, and the banner in the app. */
  recallCards: boolean;
  /** The reminders and exams on the Calendar, at the time each asks for (lib/calendar-reminders.ts). */
  calendarReminders: boolean;
};

export const DEFAULT_PREFS: NotificationPrefs = {
  streakSaver: { enabled: true, hour: 20, minute: 0 },
  dueReviews: { enabled: true, hour: 8, minute: 0 },
  weeklySummary: { enabled: true, hour: 18, minute: 0 },
  aiResults: true,
  recallCards: true,
  calendarReminders: true,
};

const within = (value: unknown, max: number, fallback: number) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max ? (value as number) : fallback;

function cleanTime(value: unknown, fallback: AlertTime): AlertTime {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof AlertTime, unknown>>;
  return {
    enabled: typeof v.enabled === 'boolean' ? v.enabled : fallback.enabled,
    hour: within(v.hour, 23, fallback.hour),
    minute: within(v.minute, 59, fallback.minute),
  };
}

/** Saved choices made safe: anything missing or broken is the default. */
export function cleanPrefs(value: unknown): NotificationPrefs {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof NotificationPrefs, unknown>>;
  return {
    streakSaver: cleanTime(v.streakSaver, DEFAULT_PREFS.streakSaver),
    dueReviews: cleanTime(v.dueReviews, DEFAULT_PREFS.dueReviews),
    weeklySummary: cleanTime(v.weeklySummary, DEFAULT_PREFS.weeklySummary),
    aiResults: typeof v.aiResults === 'boolean' ? v.aiResults : DEFAULT_PREFS.aiResults,
    recallCards: typeof v.recallCards === 'boolean' ? v.recallCards : DEFAULT_PREFS.recallCards,
    calendarReminders: typeof v.calendarReminders === 'boolean' ? v.calendarReminders : DEFAULT_PREFS.calendarReminders,
  };
}

/** What a roadmap planned in the background says once it's done, in the list and as a notification. */
export function planResult(status: 'ready' | 'failed', title: string): { title: string; body: string } {
  return status === 'ready'
    ? { title: 'Your roadmap is ready', body: `${title}. Review it, then start the path.` }
    : { title: 'Planning your roadmap didn’t work', body: `${title}. Open it to try again.` };
}

/** The same for more Q&A questions written in the background. */
export function questionsResult(status: 'ready' | 'failed', tabTitle: string): { title: string; body: string } {
  return status === 'ready'
    ? { title: 'New questions are ready', body: `For “${tabTitle}”. Check them, then add them to the tab.` }
    : { title: 'Writing more questions didn’t work', body: `For “${tabTitle}”. Open it to try again.` };
}

/** Where questions written in the background are checked (app/note-ai.tsx). */
export const questionsUrl = (noteId: string, tabId: string) => `/note-ai?noteId=${noteId}&tabId=${tabId}&only=questions`;

/** `date`'s day at the chosen time. */
function at(date: Date, time: AlertTime): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), time.hour, time.minute);
}

const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

/** How many days ahead due reviews are planned; the app plans them again each time it's used. */
export const DUE_DAYS = 7;

/**
 * The evening nudge, only on a day whose daily goal isn't met yet while there's a streak to keep:
 * today (while its time is still to come), and tomorrow once today's goal is met. Later days hang on
 * what happens before them, so they're planned when the app is next used.
 */
export function streakSaverAlerts(data: StudyData, time: AlertTime, now: Date): PhoneAlert[] {
  if (!time.enabled) return [];
  const plan = achievements(data, now).level.todayPlan;
  const streak = goalStreaks(data.activity, data.goals, now).current;
  const alerts: PhoneAlert[] = [];
  const tonight = at(now, time);
  if (!plan.goalMet && streak > 0 && tonight > now) {
    const left = plan.minutesLeft < plan.goalMinutes ? `${plan.minutesLeft} more ${plan.minutesLeft === 1 ? 'minute' : 'minutes'}` : `${plan.goalMinutes} minutes`;
    alerts.push({
      id: `${KINDS.streakSaver.prefix}${dayKey(now)}`,
      at: tonight,
      ...(plan.atRisk !== null
        ? { title: `Your ${streak}-day streak ends tonight`, body: `Study ${left} to keep it, or lose ${Math.abs(XP.lostStreak)} XP.` }
        : { title: `Keep your ${streak}-day streak going`, body: `Study ${left} today to reach your daily goal.` }),
      url: '/',
    });
  }
  if (plan.goalMet) {
    const tomorrow = addDays(now, 1);
    alerts.push({
      id: `${KINDS.streakSaver.prefix}${dayKey(tomorrow)}`,
      at: at(tomorrow, time),
      title: `Keep your ${streak}-day streak going`,
      body: `Study ${goalsOn(data.goals, dayKey(tomorrow)).dailyMinutes} minutes today to reach your daily goal.`,
      url: '/',
    });
  }
  return alerts;
}

/**
 * A morning notice on each of the next DUE_DAYS days that has flashcards or Memories questions coming
 * back, saying how many. Counted as if nothing is studied before then; studying plans them again.
 */
export function dueReviewAlerts(
  data: StudyData,
  memories: { items: MemoryItem[]; reviews: MemoryReview[] } | null,
  time: AlertTime,
  now: Date,
): PhoneAlert[] {
  if (!time.enabled) return [];
  const plans = schedules(data.reviews);
  const alerts: PhoneAlert[] = [];
  for (let i = 0; i < DUE_DAYS; i += 1) {
    const date = addDays(now, i);
    const when = at(date, time);
    if (when <= now) continue;
    const cards = dueCardIds(data, date, plans).length;
    const questions = memories && memories.items.length > 0 ? memoryPlan(memories.items, memories.reviews, dayKey(date)).due.length : 0;
    if (cards + questions === 0) continue;
    const what = [cards > 0 ? count(cards, 'flashcard') : '', questions > 0 ? count(questions, 'Memories question') : ''].filter(Boolean).join(' and ');
    alerts.push({
      id: `${KINDS.dueReviews.prefix}${dayKey(date)}`,
      at: when,
      title: `${what} ${cards + questions === 1 ? 'is' : 'are'} due today`,
      body: 'Reviewing them just as they come due is what makes them stick.',
      url: cards > 0 ? '/revise?due=1' : '/memories',
    });
  }
  return alerts;
}

/** A card waiting for its "Recall me" time. */
export type RecallCard = { id: string; deckId: string; front: string; recallAt: string };

/** iOS keeps at most 64 scheduled notifications for an app, shared by every kind. */
const MAX_RECALL_ALERTS = 30;

/**
 * A reminder when cards asked to be recalled come back. Cards that come back in the same minute
 * share one: one card opens just that card, several open them all together. The soonest first,
 * only those still to come.
 */
export function recallAlerts(cards: RecallCard[], now: Date): PhoneAlert[] {
  const byMinute = new Map<number, RecallCard[]>();
  for (const card of cards) {
    const at = new Date(card.recallAt).getTime();
    if (!Number.isFinite(at) || at <= now.getTime()) continue;
    const minute = Math.ceil(at / 60_000) * 60_000;
    byMinute.set(minute, [...(byMinute.get(minute) ?? []), card]);
  }
  return [...byMinute.entries()]
    .sort(([a], [b]) => a - b)
    .slice(0, MAX_RECALL_ALERTS)
    .map(([minute, group]) => ({
      id: `${KINDS.recallCards.prefix}${minute}`,
      at: new Date(minute),
      ...recallMessage(group),
    }));
}

/** What the week from Sunday to `saturday` came to, for the weekly summary. */
export function weekInNumbers(data: StudyData, saturday: Date) {
  const from = dayKey(weekStart(saturday));
  const to = dayKey(saturday);
  const days = [...data.activity.values()].filter((d) => d.day >= from && d.day <= to && (d.seconds > 0 || d.cards > 0));
  return {
    minutes: Math.round(days.reduce((sum, d) => sum + d.seconds, 0) / 60),
    days: days.length,
    goalDays: goalDays(data.activity, data.goals).filter((d) => d >= from && d <= to).length,
    weeklyGoalMet: weeklyProgress(data.activity, data.goals, saturday).met,
    xp: achievements(data, saturday).level.week,
  };
}

/**
 * Sunday's look back at the week that ended on Saturday (weeks start on Sunday, as everywhere in the
 * app): study time, days, the daily and weekly goals, and XP. Only the next Sunday is planned, from
 * what is known now; each use of the app plans it again, so it counts what was studied since.
 */
export function weeklySummaryAlert(data: StudyData, time: AlertTime, now: Date): PhoneAlert[] {
  if (!time.enabled) return [];
  let sunday = addDays(now, (7 - now.getDay()) % 7);
  if (at(sunday, time) <= now) sunday = addDays(sunday, 7);
  const week = weekInNumbers(data, addDays(sunday, -1));
  const xp = week.xp > 0 ? ` · +${week.xp.toLocaleString()} XP` : '';
  return [
    {
      id: `${KINDS.weeklySummary.prefix}${dayKey(sunday)}`,
      at: at(sunday, time),
      ...(week.days === 0
        ? { title: 'No study last week', body: 'A new week starts today. Even a few minutes a day builds the habit back.' }
        : {
            title: `Your week: ${duration(week.minutes)} of study`,
            body: `${count(week.days, 'study day')} · daily goal met on ${week.goalDays}${xp}. ${week.weeklyGoalMet ? 'Weekly goal reached!' : 'A new week starts today.'}`,
          }),
      url: '/stats',
    },
  ];
}

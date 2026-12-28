// The Notifications screen's list (app/notifications.tsx): what needs the student today, and what
// happened lately. Worked out from the study history, the learning paths and AI work done in the
// background, like the rest of Stats, so each look gives the same answer. Only which items were
// seen is kept (data/notifications.ts), for the dot on Home's bell.
import type { IconName } from '@/components/ui';
import type { StudyData } from '@/data/analytics';

import { achievements, XP, type XpLoss } from './achievements';
import { fallsOn, isDoneOn, LINKS, nextOccurrence, reminderUrl, reminderWords, sessionEndsAt, type CalendarReminder } from './calendar-reminders';
import { dueCardIds } from './card-stats';
import { addDays, dayKey, daysBetween, fromDayKey, WEEKDAY_NAMES } from './dates';
import { planResult, questionsResult, questionsUrl } from './notifications';
import { sessionUrl } from './path-alerts';
import { AUTO_PAUSE_DAYS } from './path-schedule';
import { SESSION_KINDS, showTime, timeRange } from './path-view';
import type { PathSession, PathStatus } from './paths';
import { goalStreaks } from './streaks';

/** How many days back "Recent" goes, today included. */
export const INBOX_DAYS = 14;

export type InboxTone = 'primary' | 'calm' | 'cta' | 'alert' | 'warning';

export type InboxItem = {
  /** The same for as long as it's the same news, so it's only new until seen. */
  id: string;
  /** today = needs the student now; recent = happened in the last INBOX_DAYS days. */
  group: 'today' | 'recent';
  /** The day it happened (recent), or today. */
  day: string;
  icon: IconName;
  tone: InboxTone;
  title: string;
  detail: string;
  /** The screen tapping it opens. */
  href: string;
};

export type InboxInput = {
  data: StudyData;
  /** Memories questions to answer today: coming back, and new. Null when there are none. */
  memories: { due: number; fresh: number } | null;
  /** Active paths' sessions today (others are left out). */
  sessions: PathSession[];
  paths: { id: string; title: string; status: PathStatus; autoPausedOn: string | null }[];
  topicTitle: (nodeId: string | null) => string | null;
  /** A roadmap planned in the background (services/path-planner.ts), once it's done. */
  plan: { id: number; status: 'ready' | 'failed'; title: string } | null;
  /** More Q&A questions written in the background (services/question-writer.ts), once done. */
  questions: { id: number; status: 'ready' | 'failed'; tabId: string; noteId: string; tabTitle: string }[];
  /** The Calendar's reminders and exams (lib/calendar-reminders.ts). */
  reminders?: CalendarReminder[];
  /** "Recall me" cards whose time has come. */
  recallReady?: number;
};

/** How many days ahead an exam shows in the list. */
export const EXAM_NOTICE_DAYS = 7;

const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const minutes = (n: number) => `${n} ${n === 1 ? 'minute' : 'minutes'}`;

/** The order of a day's recent items: levels, then badges, challenges and losses. */
const RECENT_ORDER = ['level', 'badge', 'challenge', 'loss'];

export function inboxItems(input: InboxInput, now: Date): InboxItem[] {
  const today = dayKey(now);
  const todays: InboxItem[] = [];
  const recents: InboxItem[] = [];
  const add = (item: Omit<InboxItem, 'group' | 'day'>) => todays.push({ ...item, group: 'today', day: today });
  const happened = (day: string, item: Omit<InboxItem, 'group' | 'day'>) => recents.push({ ...item, group: 'recent', day });

  // AI work finished in the background: the student is waiting for it.
  const { plan } = input;
  if (plan) {
    const { title, body } = planResult(plan.status, plan.title);
    const ready = plan.status === 'ready';
    add({ id: `plan:${plan.id}`, icon: ready ? 'map-outline' : 'alert-circle-outline', tone: ready ? 'calm' : 'alert', title, detail: body, href: '/paths/new' });
  }
  for (const q of input.questions) {
    const { title, body } = questionsResult(q.status, q.tabTitle);
    const ready = q.status === 'ready';
    add({
      id: `questions:${q.id}`,
      icon: ready ? 'help-circle-outline' : 'alert-circle-outline',
      tone: ready ? 'calm' : 'alert',
      title,
      detail: body,
      href: questionsUrl(q.noteId, q.tabId),
    });
  }

  // The daily goal and the streak riding on it.
  const { level, earned, challenges, losses, levels } = achievements(input.data, now);
  const goal = level.todayPlan;
  if (!goal.goalMet && input.data.activity.size > 0) {
    const left = goal.minutesLeft < goal.goalMinutes ? `${goal.minutesLeft} more ${goal.minutesLeft === 1 ? 'minute' : 'minutes'}` : minutes(goal.goalMinutes);
    const streak = goalStreaks(input.data.activity, input.data.goals, now).current;
    if (goal.atRisk !== null) {
      add({ id: `streak:${today}`, icon: 'flame', tone: 'alert', title: `Your ${goal.atRisk}-day streak ends tonight`, detail: `Study ${left} to keep it, or lose ${Math.abs(XP.lostStreak)} XP.`, href: '/' });
    } else if (streak > 0) {
      add({ id: `streak:${today}`, icon: 'flame-outline', tone: 'cta', title: `Keep your ${streak}-day streak going`, detail: `Study ${left} today to reach your daily goal: +${goal.streakBonus} XP streak bonus.`, href: '/' });
    } else {
      add({ id: `goal:${today}`, icon: 'flag-outline', tone: 'primary', title: `Study ${left} today`, detail: 'Reaching your daily goal starts a new streak.', href: '/' });
    }
  }

  // Learning-path sessions still to come today, or going on now.
  const nowMinute = now.getHours() * 60 + now.getMinutes();
  const paths = new Map(input.paths.map((p) => [p.id, p]));
  for (const s of input.sessions) {
    if (s.day !== today || s.status !== 'planned' || s.startMinute + s.minutes <= nowMinute) continue;
    const topic = input.topicTitle(s.nodeId);
    const what = `${SESSION_KINDS[s.kind].label}${topic ? `: ${topic}` : ''}`;
    const path = paths.get(s.pathId)?.title ?? 'Learning path';
    add(
      s.startMinute <= nowMinute
        ? { id: `session:${s.id}`, icon: SESSION_KINDS[s.kind].icon, tone: 'cta', title: `Now: ${what}`, detail: `${path} · until ${showTime(s.startMinute + s.minutes)}`, href: sessionUrl(s) }
        : { id: `session:${s.id}`, icon: SESSION_KINDS[s.kind].icon, tone: 'primary', title: `${showTime(s.startMinute)} ${what}`, detail: `${path} · ${timeRange(s)}`, href: sessionUrl(s) },
    );
  }

  // Exams this week, and today's Calendar reminders and study sessions not ticked off yet (by time,
  // all-day first; a study session until it ends).
  const reminders = [...(input.reminders ?? [])].sort((a, b) => (a.minute ?? -1) - (b.minute ?? -1));
  for (const r of reminders) {
    if (r.kind !== 'exam') continue;
    const day = nextOccurrence(r, today);
    if (!day || isDoneOn(r, day) || daysBetween(now, fromDayKey(day)) > EXAM_NOTICE_DAYS) continue;
    const { title, body } = reminderWords(r, day, now);
    add({ id: `exam:${r.id}:${day}`, icon: 'school-outline', tone: 'alert', title, detail: body, href: `/calendar?day=${day}` });
  }
  for (const r of reminders) {
    if (r.kind === 'exam' || !fallsOn(r, today) || isDoneOn(r, today)) continue;
    const ends = sessionEndsAt(r, today);
    if (ends && ends.getTime() <= now.getTime()) continue;
    const { title, body } = reminderWords(r, today, now);
    add({
      id: `reminder:${r.id}:${today}`,
      icon: r.link ? LINKS[r.link.kind].icon : r.kind === 'study' ? 'book-outline' : 'alarm-outline',
      tone: r.kind === 'study' ? 'calm' : 'primary',
      title,
      detail: body,
      href: reminderUrl(r, today),
    });
  }

  // "Recall me" cards whose time has come.
  if (input.recallReady) {
    add({
      id: `recall:${today}:${input.recallReady}`,
      icon: 'alarm',
      tone: 'cta',
      title: input.recallReady === 1 ? 'A card to recall' : `${input.recallReady} cards to recall`,
      detail: 'You asked to see them again: they’re ready now.',
      href: '/recall',
    });
  }

  // Reviews due: spaced repetition brings them back just before they'd be forgotten.
  const due = dueCardIds(input.data, now).length;
  if (due > 0) {
    add({ id: `due:${today}`, icon: 'layers-outline', tone: 'primary', title: `${count(due, 'flashcard')} due today`, detail: 'Cards are easiest to keep when revised just as they come due.', href: '/revise?due=1' });
  }
  const memories = input.memories;
  if (memories && memories.due + memories.fresh > 0) {
    const parts = [memories.due > 0 ? `${memories.due} coming back` : '', memories.fresh > 0 ? `${memories.fresh} new` : ''];
    add({ id: `memories:${today}`, icon: 'repeat-outline', tone: 'primary', title: `${count(memories.due + memories.fresh, 'Memories question')} to answer`, detail: parts.filter(Boolean).join(' · '), href: '/memories' });
  }

  // Paths that paused themselves after missed days: nothing more is planned until resumed.
  for (const p of input.paths) {
    if (p.status !== 'paused' || !p.autoPausedOn) continue;
    add({
      id: `paused:${p.id}:${p.autoPausedOn}`,
      icon: 'pause-circle-outline',
      tone: 'warning',
      title: `${p.title} is paused`,
      detail: `It paused itself after ${AUTO_PAUSE_DAYS} missed study days in a row. Resume it when you’re ready.`,
      href: `/paths/${p.id}`,
    });
  }

  // What happened in the last INBOX_DAYS days.
  const since = dayKey(addDays(now, 1 - INBOX_DAYS));
  const recent = (day: string) => day >= since && day <= today;
  const topLevel = new Map<string, number>();
  for (const l of levels) if (recent(l.day)) topLevel.set(l.day, Math.max(topLevel.get(l.day) ?? 0, l.level));
  for (const [day, n] of topLevel) {
    happened(day, { id: `level:${n}`, icon: 'star', tone: 'calm', title: `You reached level ${n}`, detail: 'Your steady study is paying off.', href: '/progress/achievements' });
  }
  for (const a of earned) {
    if (!recent(a.earnedOn!)) continue;
    happened(a.earnedOn!, {
      id: `badge:${a.id}`,
      icon: a.unbreakable ? 'trophy' : 'ribbon-outline',
      tone: 'cta',
      title: `Badge earned: ${a.title}`,
      detail: `+${(a.unbreakable ? XP.unbreakable : XP.achievement).toLocaleString()} XP`,
      href: '/progress/achievements',
    });
  }
  for (const { challenge, day } of challenges) {
    if (!recent(day)) continue;
    happened(day, {
      id: `challenge:${challenge.id}:${day}`,
      icon: 'trophy-outline',
      tone: 'calm',
      title: `${challenge.period === 'week' ? 'Weekly' : 'Monthly'} challenge done: ${challenge.title}`,
      detail: `+${XP.challenge} XP`,
      href: '/consistency',
    });
  }
  const lost = new Map<string, XpLoss[]>();
  for (const l of losses) {
    if (!recent(l.day)) continue;
    const key = `${l.source}:${l.day}`;
    lost.set(key, [...(lost.get(key) ?? []), l]);
  }
  for (const [key, list] of lost) {
    const { day, source, streak } = list[0];
    const xp = `−${Math.abs(list.reduce((sum, l) => sum + l.xp, 0)).toLocaleString()} XP`;
    happened(
      day,
      source === 'lostStreak'
        ? { id: `loss:${key}`, icon: 'trending-down', tone: 'alert', title: `${xp}: your ${streak}-day streak ended`, detail: `${WEEKDAY_NAMES[fromDayKey(day).getDay()]} missed the daily goal.`, href: '/consistency' }
        : source === 'skipped'
          ? { id: `loss:${key}`, icon: 'trending-down', tone: 'alert', title: `${xp}: ${count(list.length, 'step')} skipped`, detail: 'Do a skipped step after all and its XP comes back.', href: '/paths' }
          : { id: `loss:${key}`, icon: 'trending-down', tone: 'alert', title: `${xp}: ${count(list.length, 'planned session')} missed`, detail: 'Their work was planned again. See your learning paths.', href: '/paths' },
    );
  }

  const rank = (item: InboxItem) => RECENT_ORDER.indexOf(item.id.split(':')[0]);
  recents.sort((a, b) => b.day.localeCompare(a.day) || rank(a) - rank(b));
  return [...todays, ...recents];
}

/** The items not seen yet. */
export function unseen(items: InboxItem[], seen: ReadonlySet<string>): InboxItem[] {
  return items.filter((item) => !seen.has(item.id));
}

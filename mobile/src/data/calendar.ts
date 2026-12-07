import type { SQLiteDatabase } from 'expo-sqlite';

import { loadStudyData } from '@/data/analytics';
import { listCalendarReminders } from '@/data/calendar-reminders';
import { listRecallCards } from '@/data/cards';
import { listMemoryItems, listMemoryReviews } from '@/data/memories';
import { listActiveSessions, listNodes, listPaths } from '@/data/paths';
import type { CalendarSource } from '@/lib/calendar';
import { liveCards } from '@/lib/card-stats';
import { addDays, dayKey } from '@/lib/dates';
import { memoryPlan } from '@/lib/memories';
import { schedules } from '@/lib/srs';

// What the Calendar (app/calendar.tsx) is made from; lib/calendar.ts puts it on its days.

/** How far back and ahead learning-path sessions are loaded. */
const SESSION_DAYS = 400;

export async function loadCalendar(db: SQLiteDatabase, now = new Date()): Promise<CalendarSource> {
  const today = dayKey(now);
  const [reminders, sessions, paths, recalls, data, items, reviews] = await Promise.all([
    listCalendarReminders(db),
    listActiveSessions(db, dayKey(addDays(now, -SESSION_DAYS)), dayKey(addDays(now, SESSION_DAYS))),
    listPaths(db),
    listRecallCards(db),
    loadStudyData(db),
    listMemoryItems(db),
    listMemoryReviews(db),
  ]);

  const pathTitles = new Map(paths.map((p) => [p.id, p.title]));
  const topics = new Map<string, string>();
  for (const pathId of new Set(sessions.map((s) => s.pathId))) {
    for (const node of await listNodes(db, pathId)) topics.set(node.id, node.title);
  }

  // Spaced repetition: each reviewed card's (and Memories question's) next due day.
  const plans = schedules(data.reviews);
  const cardDue = liveCards(data).flatMap((c) => {
    const due = plans.get(c.id)?.due;
    return due ? [due] : [];
  });
  const memories = items.length > 0 ? memoryPlan(items, reviews, today) : null;
  const memoryDue = memories
    ? items.flatMap((item) => {
        const due = memories.schedules.get(item.key)?.due;
        return due ? [due] : [];
      })
    : [];

  return {
    reminders,
    sessions,
    pathTitle: (id) => pathTitles.get(id) ?? 'Learning path',
    topicTitle: (id) => (id ? (topics.get(id) ?? null) : null),
    recalls: recalls.flatMap((c) => (c.recallAt ? [{ id: c.id, deckId: c.deckId, deckName: c.deckName, front: c.front, recallAt: c.recallAt }] : [])),
    cardDue,
    memoryDue,
    memoryFresh: memories?.fresh.length ?? 0,
    studied: data.activity,
  };
}

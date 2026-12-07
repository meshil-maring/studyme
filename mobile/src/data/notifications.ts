// The Notifications screen's data: the list (worked out by lib/inbox.ts), which of it was seen, and
// the phone notifications wanted (lib/notifications.ts). Kept on this device and not synced: like
// the study reminder, each device has its own.
import type { SQLiteDatabase } from 'expo-sqlite';

import { loadStudyData, type StudyData } from '@/data/analytics';
import { listCalendarReminders } from '@/data/calendar-reminders';
import { listRecallCards } from '@/data/cards';
import { loadMemories } from '@/data/memories';
import { getNoteTab } from '@/data/note-tabs';
import { autoPausedOn } from '@/data/path-calendar';
import { listActiveSessions, listNodes, listPaths } from '@/data/paths';
import { getSetting, setSetting, SETTINGS } from '@/data/settings';
import { dayKey } from '@/lib/dates';
import { inboxItems, type InboxInput, type InboxItem } from '@/lib/inbox';
import { cleanPrefs, type NotificationPrefs } from '@/lib/notifications';
import { isRecallDue } from '@/lib/recall';
import type { PlanJob } from '@/services/path-planner';
import type { QuestionJob } from '@/services/question-writer';

export async function getNotificationPrefs(db: SQLiteDatabase): Promise<NotificationPrefs> {
  const saved = await getSetting(db, SETTINGS.notifications);
  try {
    return cleanPrefs(saved ? JSON.parse(saved) : null);
  } catch {
    return cleanPrefs(null);
  }
}

export async function setNotificationPrefs(db: SQLiteDatabase, prefs: NotificationPrefs): Promise<void> {
  await setSetting(db, SETTINGS.notifications, JSON.stringify(prefs));
}

/** The ids of the items seen on the Notifications screen. */
export async function getSeen(db: SQLiteDatabase): Promise<Set<string>> {
  try {
    const saved: unknown = JSON.parse((await getSetting(db, SETTINGS.inboxSeen)) ?? '[]');
    return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Everything listed now has been seen. Ids no longer listed are forgotten, so this stays small. */
export async function markSeen(db: SQLiteDatabase, items: InboxItem[]): Promise<void> {
  await setSetting(db, SETTINGS.inboxSeen, JSON.stringify(items.map((item) => item.id)));
}

/** AI work running in the background (services/path-planner.ts, services/question-writer.ts). */
export type BackgroundJobs = { plan: PlanJob | null; questions: QuestionJob[] };

/** The Notifications list. `data` saves loading the study history again when the caller has it. */
export async function loadInbox(
  db: SQLiteDatabase,
  { jobs, data, now = new Date() }: { jobs: BackgroundJobs; data?: StudyData; now?: Date },
): Promise<InboxItem[]> {
  const today = dayKey(now);
  const [study, memories, allPaths, sessions, reminders, recalls] = await Promise.all([
    data ?? loadStudyData(db),
    loadMemories(db, now),
    listPaths(db),
    listActiveSessions(db, today, today),
    listCalendarReminders(db),
    listRecallCards(db),
  ]);
  const paths = await Promise.all(
    allPaths.map(async (p) => ({ id: p.id, title: p.title, status: p.status, autoPausedOn: p.status === 'paused' ? await autoPausedOn(db, p.id) : null })),
  );
  const topics = new Map<string, string>();
  for (const pathId of new Set(sessions.map((s) => s.pathId))) {
    for (const node of await listNodes(db, pathId)) topics.set(node.id, node.title);
  }
  const questions: InboxInput['questions'] = [];
  for (const job of jobs.questions) {
    if (job.status === 'writing') continue;
    const tab = await getNoteTab(db, job.tabId);
    if (tab) questions.push({ id: job.id, status: job.status, tabId: tab.id, noteId: tab.noteId, tabTitle: tab.title });
  }
  const { plan } = jobs;
  return inboxItems(
    {
      data: study,
      memories: memories.items.length > 0 ? { due: memories.plan.due.length, fresh: memories.plan.fresh.length } : null,
      sessions,
      paths,
      topicTitle: (id) => (id ? (topics.get(id) ?? null) : null),
      plan: plan && plan.status !== 'planning' ? { id: plan.id, status: plan.status, title: plan.plan?.title || plan.draft.goal.trim() } : null,
      questions,
      reminders,
      recallReady: recalls.filter((card) => isRecallDue(card.recallAt, now)).length,
    },
    now,
  );
}

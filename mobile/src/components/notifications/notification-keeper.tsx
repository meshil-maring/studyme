import { useRootNavigationState } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { getNoteTab } from '@/data/note-tabs';
import { KINDS, kindOf, planResult, questionsResult, questionsUrl } from '@/lib/notifications';
import { getPlanJob, subscribePlanJob } from '@/services/path-planner';
import { getQuestionJobs, subscribeQuestionJobs, type QuestionJob } from '@/services/question-writer';
import { loadNotifications } from '@/services/notifications-module';
import { notificationsSupported, notifyAiResult, refreshStudyAlerts } from '@/services/notifications';

import { openRoute } from './open-route';

/** Least time between two plannings when the app comes back to the front. */
const EVERY_MS = 60 * 1000;

/**
 * Keeps the phone notifications in step with the app. Draws nothing; lives once, in the root layout.
 * - A tapped notification opens the screen it's about (its `data.url`).
 * - The streak saver, due reviews and weekly summary are planned again when the app opens, comes
 *   back, and goes to the background (when the day's studying has just happened).
 * - AI work done in the background notifies when it's ready while the app isn't in front.
 */
export function NotificationKeeper() {
  const db = useSQLiteContext();
  const ready = !!useRootNavigationState()?.key;
  const [tapped, setTapped] = useState<{ url: string } | null>(null);
  const opened = useRef<{ url: string } | null>(null);

  // Opening waits until the screens are there (a tap can start the app).
  useEffect(() => {
    if (!ready || !tapped || opened.current === tapped) return;
    opened.current = tapped;
    openRoute(tapped.url);
  }, [ready, tapped]);

  useEffect(() => {
    if (!notificationsSupported()) return;
    let live = true;
    let stop: (() => void) | null = null;
    void loadNotifications()
      .then(async (N) => {
        if (!live) return;
        // With the app in front, only session alerts show (one is about to start), with their
        // sound: on Android a silent one doesn't drop down. "Time to study" while studying would
        // only get in the way, and the rest are on the Notifications screen. "Recall me" shows its
        // own reminder inside the app (components/notifications/recall-keeper.tsx).
        N.setNotificationHandler({
          handleNotification: async (n) => {
            const show = kindOf(n.request.identifier) === 'pathSession';
            return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
          },
        });
        const handled = new Set<string>();
        const open = (response: Awaited<ReturnType<typeof N.getLastNotificationResponseAsync>>) => {
          if (!live || !response || response.actionIdentifier !== N.DEFAULT_ACTION_IDENTIFIER) return;
          // A tap that starts the app can come both ways (listener and last response): open it once.
          const tap = `${response.notification.request.identifier}@${response.notification.date}`;
          if (handled.has(tap)) return;
          handled.add(tap);
          const url = response.notification.request.content.data?.url;
          // Forgotten once handled, or the next start would open it again.
          void N.clearLastNotificationResponseAsync().catch(() => {});
          if (typeof url === 'string') setTapped({ url });
        };
        const sub = N.addNotificationResponseReceivedListener(open);
        stop = () => sub.remove();
        open(await N.getLastNotificationResponseAsync());
      })
      .catch((error: unknown) => console.warn('Could not set up notifications:', error));
    return () => {
      live = false;
      stop?.();
    };
  }, []);

  useEffect(() => {
    if (!notificationsSupported()) return;
    let last = 0;
    const plan = (always: boolean) => {
      if (!always && Date.now() - last < EVERY_MS) return;
      last = Date.now();
      void refreshStudyAlerts(db).catch((error: unknown) => console.warn('Could not plan notifications:', error));
    };
    plan(true);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') plan(true);
      else if (state === 'active') plan(false);
    });
    return () => sub.remove();
  }, [db]);

  useEffect(() => {
    if (!notificationsSupported()) return;
    const notify = (alert: Parameters<typeof notifyAiResult>[1]) =>
      void notifyAiResult(db, alert).catch((error: unknown) => console.warn('Could not notify:', error));

    let planStatus = getPlanJob()?.status;
    const stopPlan = subscribePlanJob(() => {
      const job = getPlanJob();
      const before = planStatus;
      planStatus = job?.status;
      if (!job || before !== 'planning' || job.status === 'planning') return;
      const words = planResult(job.status, job.plan?.title || job.draft.goal.trim());
      notify({ id: `${KINDS.aiResults.prefix}plan-${job.id}`, ...words, url: '/paths/new' });
    });

    const writing = new Set(getQuestionJobs().filter((j) => j.status === 'writing').map((j) => j.tabId));
    const done = async (job: QuestionJob & { status: 'ready' | 'failed' }) => {
      const tab = await getNoteTab(db, job.tabId);
      if (tab) notify({ id: `${KINDS.aiResults.prefix}questions-${job.id}`, ...questionsResult(job.status, tab.title), url: questionsUrl(tab.noteId, tab.id) });
    };
    const stopQuestions = subscribeQuestionJobs(() => {
      const jobs = getQuestionJobs();
      for (const job of jobs) {
        if (job.status === 'writing') writing.add(job.tabId);
        else if (writing.delete(job.tabId)) void done(job as QuestionJob & { status: 'ready' | 'failed' }).catch(() => {});
      }
      for (const tabId of writing) if (!jobs.some((j) => j.tabId === tabId)) writing.delete(tabId);
    });
    return () => {
      stopPlan();
      stopQuestions();
    };
  }, [db]);

  return null;
}

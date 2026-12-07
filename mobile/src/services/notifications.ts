// Phone notifications through expo-notifications. What every kind shares: whether the phone allows
// them, the Android channels, and replacing a kind's own scheduled notifications (lib/notifications.ts
// gives each kind its ids). Also the kinds planned from the study history (streak saver, due reviews,
// weekly summary) and "AI result ready". Local notifications only, nothing sent from a server; not on
// the web, nor in an app built before they were added.
import { requireOptionalNativeModule } from 'expo';
import type { SQLiteDatabase } from 'expo-sqlite';
import { AppState, Platform } from 'react-native';

import { loadStudyData } from '@/data/analytics';
import { listCalendarReminders } from '@/data/calendar-reminders';
import { listRecallCards } from '@/data/cards';
import { listMemoryItems, listMemoryReviews } from '@/data/memories';
import { getNotificationPrefs } from '@/data/notifications';
import { reminderAlerts } from '@/lib/calendar-reminders';
import {
  dueReviewAlerts,
  KINDS,
  kindOf,
  recallAlerts,
  streakSaverAlerts,
  weeklySummaryAlert,
  type Kind,
  type NotificationPrefs,
  type PhoneAlert,
} from '@/lib/notifications';

import { loadNotifications } from './notifications-module';

type Notifications = Awaited<ReturnType<typeof loadNotifications>>;
export type Applied = 'ok' | 'denied' | 'unsupported';

/** An over-the-air update can't add the native part, so the module is only loaded when it's there. */
export function notificationsSupported(): boolean {
  return Platform.OS !== 'web' && requireOptionalNativeModule('ExpoNotificationScheduler') !== null;
}

let channels: Promise<void> | null = null;

/** Android shows each kind under its own name in the phone's settings, where each can be muted. */
export async function setUpChannels(N: Notifications): Promise<void> {
  if (Platform.OS !== 'android') return;
  channels ??= Promise.all(
    Object.values(KINDS).map((kind) =>
      N.setNotificationChannelAsync(kind.channel, { name: kind.name, importance: N.AndroidImportance.DEFAULT }),
    ),
  ).then(
    () => undefined,
    (error: unknown) => {
      channels = null;
      throw error;
    },
  );
  await channels;
}

export type Permission = 'granted' | 'denied' | 'undetermined' | 'unsupported';

/** Whether the phone lets the app notify; `ask` asks, if the phone still lets it ask. */
export async function notificationPermission({ ask = false } = {}): Promise<Permission> {
  if (!notificationsSupported()) return 'unsupported';
  const N = await loadNotifications();
  let permission = await N.getPermissionsAsync();
  if (!permission.granted && ask && permission.canAskAgain !== false) {
    // Android 13 only asks once a channel exists.
    await setUpChannels(N);
    permission = await N.requestPermissionsAsync();
  }
  if (permission.granted) return 'granted';
  return permission.status === 'undetermined' ? 'undetermined' : 'denied';
}

/** What each kind was last scheduled with, so the same again isn't scheduled twice. */
const lastApplied = new Map<Kind, string>();

/**
 * Alerts due sooner than this aren't scheduled: iOS refuses a time that has passed by the time it
 * gets there (and the rest of the kind with it).
 */
const SOON_MS = 5_000;

/**
 * Makes one kind's scheduled notifications match `alerts`: those no longer wanted are cancelled, the
 * rest scheduled (the same id replaces the one before, so a moved time moves it). Other kinds' are
 * left alone. Without permission nothing is scheduled ('denied'); `ask` asks for it first.
 */
export async function replaceKind(kind: Kind, alerts: PhoneAlert[], { ask = false } = {}): Promise<Applied> {
  if (!notificationsSupported()) return 'unsupported';
  const N = await loadNotifications();
  const wanted = new Set(alerts.map((a) => a.id));
  const scheduled = new Set<string>();
  for (const n of await N.getAllScheduledNotificationsAsync()) {
    if (kindOf(n.identifier) !== kind) continue;
    if (wanted.has(n.identifier)) scheduled.add(n.identifier);
    else await N.cancelScheduledNotificationAsync(n.identifier);
  }
  // One about to go off is left as it is, scheduled already or not.
  const soon = Date.now() + SOON_MS;
  const ahead = alerts.filter((a) => a.at.getTime() > soon);
  if (ahead.length === 0) return 'ok';
  // The same as last time, all still there: nothing to do (this runs each time the app is left).
  const signature = JSON.stringify(ahead.map((a) => [a.id, a.at.getTime(), a.title, a.body, a.url]));
  if (lastApplied.get(kind) === signature && ahead.every((a) => scheduled.has(a.id))) return 'ok';

  if ((await notificationPermission({ ask })) !== 'granted') return 'denied';
  await setUpChannels(N);
  for (const alert of ahead) {
    await N.scheduleNotificationAsync({
      identifier: alert.id,
      content: { title: alert.title, body: alert.body, data: { url: alert.url } },
      trigger: { type: N.SchedulableTriggerInputTypes.DATE, date: alert.at, channelId: KINDS[kind].channel },
    });
  }
  lastApplied.set(kind, signature);
  return 'ok';
}

let queue: Promise<unknown> = Promise.resolve();

/** Runs tasks one after another, so two plannings never cancel and schedule over each other. */
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * Plans the streak saver, due reviews, weekly summary, "Recall me" and Calendar reminders again
 * from the study history, the cards and reminders waiting, and the choices in Notification
 * settings. Run when the app opens, comes back and goes to the background
 * (components/notifications/notification-keeper.tsx), and when those choices change.
 */
export function refreshStudyAlerts(db: SQLiteDatabase, { now }: { now?: Date } = {}): Promise<Applied> {
  return oneAtATime(async () => {
    if (!notificationsSupported()) return 'unsupported';
    const prefs = await getNotificationPrefs(db);
    const wanted = prefs.streakSaver.enabled || prefs.dueReviews.enabled || prefs.weeklySummary.enabled;
    const [data, items, reviews] = wanted ? await Promise.all([loadStudyData(db), listMemoryItems(db), listMemoryReviews(db)]) : [null, [], []];
    // The time once the history is in (a planning can wait behind another).
    const at = now ?? new Date();
    const results = [
      await planRecalls(db, prefs, at),
      await planReminders(db, prefs, at),
      await replaceKind('streakSaver', data ? streakSaverAlerts(data, prefs.streakSaver, at) : []),
      await replaceKind('dueReviews', data ? dueReviewAlerts(data, { items, reviews }, prefs.dueReviews, at) : []),
      await replaceKind('weeklySummary', data ? weeklySummaryAlert(data, prefs.weeklySummary, at) : []),
    ];
    return results.includes('denied') ? 'denied' : 'ok';
  });
}

/** The "Recall me" reminders, from the cards waiting to come back (none when turned off). */
async function planRecalls(db: SQLiteDatabase, prefs: NotificationPrefs, now: Date, { ask = false } = {}): Promise<Applied> {
  const cards = prefs.recallCards ? await listRecallCards(db) : [];
  const alerts = recallAlerts(
    cards.map((c) => ({ id: c.id, deckId: c.deckId, front: c.front, recallAt: c.recallAt ?? '' })),
    now,
  );
  return replaceKind('recallCards', alerts, { ask });
}

/** The Calendar's reminders and exams (none when turned off). */
async function planReminders(db: SQLiteDatabase, prefs: NotificationPrefs, now: Date, { ask = false } = {}): Promise<Applied> {
  const alerts = prefs.calendarReminders ? reminderAlerts(await listCalendarReminders(db), now) : [];
  return replaceKind('calendarReminder', alerts, { ask });
}

/**
 * Plans the "Recall me" reminders again, right after one is asked for or taken away. Asks for
 * permission the first time: the reminder is what was asked for.
 */
export function refreshRecallAlerts(db: SQLiteDatabase, { ask = true }: { ask?: boolean } = {}): Promise<Applied> {
  // In a browser there are no scheduled notifications: the open tab reminds by itself
  // (components/notifications/recall-keeper.tsx), and may notify while in the background.
  if (ask) void askBrowserNotifications();
  return oneAtATime(async () => {
    if (!notificationsSupported()) return 'unsupported';
    return planRecalls(db, await getNotificationPrefs(db), new Date(), { ask });
  });
}

/**
 * Plans the Calendar's reminder notifications again, right after a reminder is added, changed,
 * ticked off, snoozed or deleted. Asks for permission when `ask`: a reminder was just asked for.
 * In a browser the open tab reminds by itself (components/notifications/reminder-keeper.tsx).
 */
export function refreshReminderAlerts(db: SQLiteDatabase, { ask = false }: { ask?: boolean } = {}): Promise<Applied> {
  if (ask) void askBrowserNotifications();
  return oneAtATime(async () => {
    if (!notificationsSupported()) return 'unsupported';
    return planReminders(db, await getNotificationPrefs(db), new Date(), { ask });
  });
}

/** The browser's notifications, on the web only (undefined elsewhere, or in a browser without them). */
export function browserNotifications(): typeof Notification | undefined {
  return Platform.OS === 'web' && typeof globalThis.Notification === 'function' ? globalThis.Notification : undefined;
}

/** Asks the browser once whether the app may notify (a later "no" or "yes" is kept by the browser). */
async function askBrowserNotifications(): Promise<void> {
  const N = browserNotifications();
  if (!N || N.permission !== 'default') return;
  try {
    await N.requestPermission();
  } catch {
    // An older browser, or asking isn't allowed here: the in-app reminder still shows.
  }
}

/**
 * Notifies now that AI work done in the background is ready (or failed): only while the app isn't
 * in front (it shows there by itself), when wanted, and when the phone allows it.
 */
export async function notifyAiResult(db: SQLiteDatabase, alert: Omit<PhoneAlert, 'at'>): Promise<void> {
  if (!notificationsSupported() || AppState.currentState === 'active') return;
  if (!(await getNotificationPrefs(db)).aiResults) return;
  if ((await notificationPermission()) !== 'granted') return;
  const N = await loadNotifications();
  await setUpChannels(N);
  await N.scheduleNotificationAsync({
    identifier: alert.id,
    content: { title: alert.title, body: alert.body, data: { url: alert.url } },
    trigger: { channelId: KINDS.aiResults.channel },
  });
}

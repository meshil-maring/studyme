// Local notifications before learning-path sessions (lib/path-alerts.ts says which). Like the study
// reminder, nothing is sent from a server, and not on the web or in builds without the module.
import type { SQLiteDatabase } from 'expo-sqlite';
import { Platform } from 'react-native';

import { listActiveSessions, listNodes, listPaths } from '@/data/paths';
import { addDays, dayKey } from '@/lib/dates';
import { ALERT_DAYS, ALERT_PREFIX, sessionAlerts, type Alert } from '@/lib/path-alerts';

import { loadNotifications } from './notifications-module';
import { remindersSupported } from './reminders';

const CHANNEL = 'path-sessions';

/** Makes the scheduled session notifications match `alerts`: new ones added, old ones cancelled. */
export async function applySessionAlerts(alerts: Alert[], { ask = false } = {}): Promise<'ok' | 'denied' | 'unsupported'> {
  if (!remindersSupported()) return 'unsupported';
  const Notifications = await loadNotifications();

  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const wanted = new Set(alerts.map((a) => a.id));
  for (const n of scheduled) {
    if (n.identifier.startsWith(ALERT_PREFIX) && !wanted.has(n.identifier)) {
      await Notifications.cancelScheduledNotificationAsync(n.identifier);
    }
  }
  if (alerts.length === 0) return 'ok';

  let permission = await Notifications.getPermissionsAsync();
  if (!permission.granted && ask) permission = await Notifications.requestPermissionsAsync();
  if (!permission.granted) return 'denied';
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL, { name: 'Learning path sessions', importance: Notifications.AndroidImportance.DEFAULT });
  }
  // Scheduling with the same identifier replaces the old one, so a moved session moves its alert.
  for (const alert of alerts) {
    await Notifications.scheduleNotificationAsync({
      identifier: alert.id,
      content: { title: alert.title, body: alert.body },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: alert.at, channelId: CHANNEL },
    });
  }
  return 'ok';
}

/** Reads the coming sessions of every active path and schedules their notifications. */
export async function refreshSessionAlerts(db: SQLiteDatabase, { ask = false, now = new Date() } = {}) {
  const paths = (await listPaths(db)).filter((p) => p.status === 'active');
  const sessions = await listActiveSessions(db, dayKey(now), dayKey(addDays(now, ALERT_DAYS)));
  const topics = new Map<string, string>();
  for (const path of paths.filter((p) => sessions.some((s) => s.pathId === p.id))) {
    for (const node of await listNodes(db, path.id)) topics.set(node.id, node.title);
  }
  const byId = new Map(paths.map((p) => [p.id, p]));
  const alerts = sessionAlerts(
    sessions,
    {
      pathTitle: (id) => byId.get(id)?.title ?? 'Learning path',
      topicTitle: (id) => (id ? (topics.get(id) ?? null) : null),
      notify: (id) => byId.get(id)?.preferences.notify ?? false,
    },
    now,
  );
  return applySessionAlerts(alerts, { ask });
}

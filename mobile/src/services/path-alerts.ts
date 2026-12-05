// Local notifications before learning-path sessions (lib/path-alerts.ts says which). Like the study
// reminder, nothing is sent from a server, and not on the web or in builds without the module.
import type { SQLiteDatabase } from 'expo-sqlite';

import { listActiveSessions, listNodes, listPaths } from '@/data/paths';
import { addDays, dayKey } from '@/lib/dates';
import { ALERT_DAYS, sessionAlerts, type Alert } from '@/lib/path-alerts';

import { replaceKind, type Applied } from './notifications';

/** Makes the scheduled session notifications match `alerts`: new ones added, old ones cancelled. */
export function applySessionAlerts(alerts: Alert[], { ask = false } = {}): Promise<Applied> {
  return replaceKind('pathSession', alerts, { ask });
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

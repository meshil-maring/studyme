// Notifications before learning-path sessions (services/path-alerts.ts schedules them). Each has
// its own id, "path-session-<session id>", so the other kinds (lib/notifications.ts) and these never
// cancel each other.
import { fromDayKey } from './dates';
import { KINDS, type PhoneAlert } from './notifications';
import type { PathSession, SessionKind } from './paths';

export const ALERT_PREFIX = KINDS.pathSession.prefix;
/** Minutes before a session that its notification comes. */
export const ALERT_LEAD = 10;
/**
 * Most session notifications at once. iOS keeps at most 64 for an app; the other kinds use up to 17
 * (study reminder 7, due reviews 7, streak saver 2, weekly summary 1).
 */
export const MAX_ALERTS = 40;
/** How far ahead notifications are scheduled; the rest come as the app is opened again. */
export const ALERT_DAYS = 14;

const KIND_WORDS: Record<SessionKind, string> = {
  learn: 'Learn',
  practice: 'Practise',
  quiz: 'Quiz',
  revision: 'Revise',
  project: 'Project',
};

export type Alert = PhoneAlert;

/** When a session starts, as a local date and time. */
export function sessionStart(s: Pick<PathSession, 'day' | 'startMinute'>): Date {
  const date = fromDayKey(s.day);
  date.setHours(Math.floor(s.startMinute / 60), s.startMinute % 60, 0, 0);
  return date;
}

/**
 * The notifications to have: one for each planned session starting in the next ALERT_DAYS, soonest
 * first, at most MAX_ALERTS, for paths that want them. `topicTitle` and `pathTitle` name them.
 */
export function sessionAlerts(
  sessions: PathSession[],
  names: { pathTitle: (pathId: string) => string; topicTitle: (nodeId: string | null) => string | null; notify: (pathId: string) => boolean },
  now: Date,
): Alert[] {
  const until = now.getTime() + ALERT_DAYS * 86_400_000;
  return sessions
    .filter((s) => s.status === 'planned' && names.notify(s.pathId))
    .map((s) => ({ s, at: new Date(sessionStart(s).getTime() - ALERT_LEAD * 60_000) }))
    .filter(({ at }) => at.getTime() > now.getTime() && at.getTime() <= until)
    .sort((x, y) => x.at.getTime() - y.at.getTime())
    .slice(0, MAX_ALERTS)
    .map(({ s, at }) => {
      const topic = names.topicTitle(s.nodeId);
      return {
        id: `${ALERT_PREFIX}${s.id}`,
        at,
        title: `${KIND_WORDS[s.kind]}${topic ? `: ${topic}` : ''} in ${ALERT_LEAD} minutes`,
        body: `${names.pathTitle(s.pathId)} · ${s.minutes} minutes`,
        url: sessionUrl(s),
      };
    });
}

/** The screen a session opens: its topic, or the path's schedule for one without a topic. */
export function sessionUrl(s: Pick<PathSession, 'id' | 'pathId' | 'nodeId'>): string {
  return s.nodeId ? `/paths/${s.pathId}/topic/${s.nodeId}?sessionId=${s.id}` : `/paths/${s.pathId}/schedule`;
}

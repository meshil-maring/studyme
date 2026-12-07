import { usePathname } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { listCalendarReminders, setReminderDone, snoozeReminder } from '@/data/calendar-reminders';
import { getNotificationPrefs } from '@/data/notifications';
import { getReminderRingsSeen, setReminderRingsSeen } from '@/data/settings';
import { LINKS, nextRing, reminderUrl, reminderWords, ringingNow, ringKey, type Ringing } from '@/lib/calendar-reminders';
import { DEFAULT_PREFS } from '@/lib/notifications';
import { onRemindersChanged } from '@/lib/reminder-events';
import { useSyncVersion } from '@/providers/account-context';
import { browserNotifications, refreshReminderAlerts } from '@/services/notifications';

import { openRoute } from './open-route';
import { ReminderBanner, type BannerAction } from './reminder-banner';

/** A timer waits at most this long, then looks again (a phone asleep can stretch timers). */
const MAX_WAIT_MS = 15 * 60 * 1000;
export const REMINDER_SNOOZE_MINUTES = 10;

/** Studying, or in a quiz: a reminder waits until after, so it doesn't get in the way. */
const isBusy = (path: string) =>
  path.startsWith('/study') || path.startsWith('/revise') || path.startsWith('/quiz-play') || path.startsWith('/memories-review');

/**
 * Calendar reminders while the app is open, on phones and on the web: when a reminder's time
 * comes, a banner at the top says so, with what to do (Study, Done, Snooze 10 min; Got it for an
 * exam; "It's time to study" for a study session, until it ends). In a browser tab in the
 * background the browser's own notification goes off too (when allowed). With the app closed, the phone's scheduled notification does the reminding
 * (services/notifications.ts). A closed banner stays closed on this device; one snoozed comes back.
 * Draws nothing until a reminder rings; lives once, in the root layout's banner stack.
 */
export function ReminderKeeper() {
  const db = useSQLiteContext();
  const pathname = usePathname();
  const syncVersion = useSyncVersion();
  // Bumped to look again: a reminder changed, the app back in front, a timer.
  const [check, setCheck] = useState(0);
  const [ringing, setRinging] = useState<Ringing[]>([]);
  // Banners closed on this device (read once, then kept here too).
  const closed = useRef<string[] | null>(null);
  // Browser notifications already sent while the app has been open.
  const notified = useRef(new Set<string>());

  const recheck = useCallback(() => setCheck((n) => n + 1), []);
  useEffect(() => onRemindersChanged(recheck), [recheck]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') recheck();
    });
    return () => sub.remove();
  }, [recheck]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const [reminders, prefs] = await Promise.all([listCalendarReminders(db), getNotificationPrefs(db).catch(() => DEFAULT_PREFS)]);
      if (closed.current === null) closed.current = await getReminderRingsSeen(db).catch(() => []);
      if (cancelled) return;
      const now = new Date();
      const on = prefs.calendarReminders ? reminders : [];
      const gone = new Set(closed.current);
      const due = ringingNow(on, now).filter((x) => !gone.has(ringKey(x)));
      setRinging(due);
      const fresh = due.filter((x) => !notified.current.has(ringKey(x)));
      for (const x of fresh) notified.current.add(ringKey(x));
      if (fresh.length > 0) notifyBrowser(fresh, now);

      const next = nextRing(on, now);
      if (next) timer = setTimeout(recheck, Math.min(next.getTime() - now.getTime() + 250, MAX_WAIT_MS));
    })().catch((error: unknown) => console.warn('Could not check calendar reminders:', error));
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [db, check, syncVersion, recheck]);

  // Takes one off the screen (the next one waiting shows), and keeps it off on this device.
  const dismiss = useCallback(
    (x: Ringing) => {
      const key = ringKey(x);
      setRinging((list) => list.filter((y) => ringKey(y) !== key));
      closed.current = [...(closed.current ?? []), key];
      void setReminderRingsSeen(db, closed.current).catch(() => undefined);
    },
    [db],
  );

  const current = ringing[0];
  if (!current || isBusy(pathname)) return null;
  return <RingBanner ringing={current} more={ringing.length - 1} onDismiss={dismiss} />;
}

/** The banner for one reminder that has come, with what can be done about it. */
function RingBanner({ ringing, more, onDismiss }: { ringing: Ringing; more: number; onDismiss: (x: Ringing) => void }) {
  const db = useSQLiteContext();
  const { reminder, day, at } = ringing;
  const { title, body } = reminderWords(reminder, day, at);

  const dismiss = () => onDismiss(ringing);
  const done = () => {
    dismiss();
    void setReminderDone(db, reminder.id, day, true)
      .then(() => refreshReminderAlerts(db))
      .catch(() => undefined);
  };
  const snooze = () => {
    dismiss();
    void snoozeReminder(db, reminder.id, day, new Date(Date.now() + REMINDER_SNOOZE_MINUTES * 60_000))
      .then(() => refreshReminderAlerts(db))
      .catch(() => undefined);
  };
  const open = () => {
    dismiss();
    openRoute(reminderUrl(reminder, day));
  };

  const actions: BannerAction[] = [];
  if (reminder.kind === 'study') {
    actions.push({
      label: 'Snooze',
      icon: 'time-outline',
      accessibilityLabel: `Snooze ${REMINDER_SNOOZE_MINUTES} minutes`,
      onPress: snooze,
    });
    if (reminder.link) {
      const link = reminder.link;
      actions.push({ label: 'Done', icon: 'checkmark', onPress: done });
      actions.push({
        label: 'Start',
        icon: LINKS[link.kind].icon,
        accessibilityLabel: `Start: ${LINKS[link.kind].open}: ${link.title}`,
        // Starting the session ticks it off.
        onPress: () => {
          done();
          openRoute(reminderUrl(reminder, day));
        },
        primary: true,
      });
    } else {
      actions.push({ label: 'Got it', icon: 'checkmark', accessibilityLabel: 'Got it, mark as done', onPress: done, primary: true });
    }
  } else if (reminder.kind === 'exam') {
    actions.push({ label: 'Got it', icon: 'checkmark', onPress: dismiss, primary: !reminder.link });
    if (reminder.link) actions.push({ label: 'Revise', icon: LINKS[reminder.link.kind].icon, onPress: open, primary: true });
  } else {
    actions.push({
      label: 'Snooze',
      icon: 'time-outline',
      accessibilityLabel: `Snooze ${REMINDER_SNOOZE_MINUTES} minutes`,
      onPress: snooze,
    });
    actions.push({ label: 'Done', icon: 'checkmark', onPress: done, primary: !reminder.link });
    if (reminder.link) {
      const link = reminder.link;
      actions.push({
        label: LINKS[link.kind].open,
        icon: LINKS[link.kind].icon,
        accessibilityLabel: `${LINKS[link.kind].open}: ${link.title}`,
        // Going to do it ticks it off.
        onPress: () => {
          done();
          openRoute(reminderUrl(reminder, day));
        },
        primary: true,
      });
    }
  }

  return (
    <ReminderBanner
      tone={reminder.kind === 'exam' ? 'alert' : reminder.kind === 'study' ? 'calm' : 'primary'}
      icon={reminder.kind === 'exam' ? 'school' : reminder.kind === 'study' ? 'book' : 'alarm'}
      title={title}
      body={body}
      more={more}
      actions={actions}
      onClose={dismiss}
    />
  );
}

/** The browser's notifications, only while the tab is out of sight (in sight, the banner says it). */
function notifyBrowser(list: Ringing[], now: Date) {
  const N = browserNotifications();
  if (!N || N.permission !== 'granted' || typeof document === 'undefined' || document.visibilityState === 'visible') return;
  for (const x of list.slice(-3)) {
    const { title, body } = reminderWords(x.reminder, x.day, now);
    const url = reminderUrl(x.reminder, x.day);
    try {
      const n = new N(title, { body, tag: `calendar-${x.reminder.id}-${x.day}` });
      n.onclick = () => {
        window.focus();
        openRoute(url);
        n.close();
      };
    } catch {
      // Some browsers only notify from a service worker; the banner still shows on return.
    }
  }
}

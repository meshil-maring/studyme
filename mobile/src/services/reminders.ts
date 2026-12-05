// Study reminders: local notifications scheduled on the phone, nothing sent from a server.
import type { Reminder } from '@/data/reminders';
import { KINDS, kindOf } from '@/lib/notifications';

import { loadNotifications } from './notifications-module';
import { notificationPermission, notificationsSupported, setUpChannels } from './notifications';

/**
 * Not on the web, and not in an app built before reminders were added (an over-the-air update
 * can't add the native part), so the module is only loaded when it is there.
 */
export function remindersSupported(): boolean {
  return notificationsSupported();
}

/** Schedules the reminder (or cancels it when off). 'denied' = the phone doesn't allow notifications. */
export async function applyReminder(reminder: Reminder): Promise<'ok' | 'denied' | 'unsupported'> {
  if (!remindersSupported()) return 'unsupported';
  const Notifications = await loadNotifications();
  // Replace the reminder's own notifications only: the other kinds have theirs (lib/notifications.ts).
  // Reminders from older versions had no id of ours, so anything of no kind is the reminder's.
  for (const n of await Notifications.getAllScheduledNotificationsAsync()) {
    const kind = kindOf(n.identifier);
    if (kind === 'studyReminder' || kind === null) await Notifications.cancelScheduledNotificationAsync(n.identifier);
  }
  if (!reminder.enabled || reminder.days.length === 0) return 'ok';

  if ((await notificationPermission({ ask: true })) !== 'granted') return 'denied';
  await setUpChannels(Notifications);

  for (const day of reminder.days) {
    await Notifications.scheduleNotificationAsync({
      identifier: `${KINDS.studyReminder.prefix}${day}`,
      content: { title: 'Time to study', body: 'Reach your daily goal today to keep your streak going.', data: { url: '/' } },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
        weekday: day + 1, // 1 = Sunday
        hour: reminder.hour,
        minute: reminder.minute,
        channelId: KINDS.studyReminder.channel,
      },
    });
  }
  return 'ok';
}

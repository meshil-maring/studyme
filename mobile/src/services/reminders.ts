// Study reminders: local notifications scheduled on the phone, nothing sent from a server.
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

import type { Reminder } from '@/data/reminders';

const CHANNEL = 'study-reminders';

/**
 * Not on the web, and not in an app built before reminders were added (an over-the-air update
 * can't add the native part), so the module is only loaded when it is there.
 */
export function remindersSupported(): boolean {
  return Platform.OS !== 'web' && requireOptionalNativeModule('ExpoNotificationScheduler') !== null;
}

/** Schedules the reminder (or cancels it when off). 'denied' = the phone doesn't allow notifications. */
export async function applyReminder(reminder: Reminder): Promise<'ok' | 'denied' | 'unsupported'> {
  if (!remindersSupported()) return 'unsupported';
  const Notifications = await import('expo-notifications');
  // The app schedules no other notifications.
  await Notifications.cancelAllScheduledNotificationsAsync();
  if (!reminder.enabled || reminder.days.length === 0) return 'ok';

  if (Platform.OS === 'android') {
    // Android 13 only asks for permission once a channel exists.
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      name: 'Study reminders',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }
  let permission = await Notifications.getPermissionsAsync();
  if (!permission.granted) permission = await Notifications.requestPermissionsAsync();
  if (!permission.granted) return 'denied';

  for (const day of reminder.days) {
    await Notifications.scheduleNotificationAsync({
      content: { title: 'Time to study', body: 'A few cards now keeps your streak going.' },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
        weekday: day + 1, // 1 = Sunday
        hour: reminder.hour,
        minute: reminder.minute,
        channelId: CHANNEL,
      },
    });
  }
  return 'ok';
}

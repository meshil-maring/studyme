/**
 * expo-notifications, loaded only when it is used: it isn't on the web, nor in an app built before
 * reminders were added (check remindersSupported() first). One place, so tests can stand in for it.
 */
export function loadNotifications(): Promise<typeof import('expo-notifications')> {
  return import('expo-notifications');
}

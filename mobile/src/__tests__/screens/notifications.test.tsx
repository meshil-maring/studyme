import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Linking } from 'react-native';

import NotificationsScreen from '@/app/notifications';
import NotificationSettingsScreen from '@/app/notifications/settings';
import { getNotificationPrefs, getSeen, loadInbox, markSeen, setNotificationPrefs } from '@/data/notifications';
import { createPath, getPath, setPathStatus } from '@/data/paths';
import { addDays, dayKey } from '@/lib/dates';
import type { InboxItem } from '@/lib/inbox';
import { DEFAULT_PREFS } from '@/lib/notifications';
import * as notifications from '@/services/notifications';
import { refreshSessionAlerts } from '@/services/path-alerts';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
// The list itself is worked out in lib/inbox.ts (tested there); which items were seen is real.
jest.mock('@/data/notifications', () => ({ ...jest.requireActual('@/data/notifications'), loadInbox: jest.fn() }));
jest.mock('@/services/notifications', () => ({
  notificationsSupported: jest.fn(() => true),
  notificationPermission: jest.fn(async () => 'granted'),
  refreshStudyAlerts: jest.fn(async () => 'ok'),
}));
jest.mock('@/services/path-alerts', () => ({ refreshSessionAlerts: jest.fn(async () => 'ok') }));
jest.mock('@/services/reminders', () => ({ remindersSupported: () => true, applyReminder: jest.fn(async () => 'ok') }));

const load = jest.mocked(loadInbox);
const services = jest.mocked(notifications);

const today = dayKey(new Date());
const yesterday = dayKey(addDays(new Date(), -1));
const ITEMS: InboxItem[] = [
  { id: `streak:${today}`, group: 'today', day: today, icon: 'flame', tone: 'alert', title: 'Your 3-day streak ends tonight', detail: 'Study 30 minutes to keep it.', href: '/' },
  { id: `due:${today}`, group: 'today', day: today, icon: 'layers-outline', tone: 'primary', title: '2 flashcards due today', detail: 'Revise them now.', href: '/revise?due=1' },
  { id: 'badge:streak-3', group: 'recent', day: today, icon: 'ribbon-outline', tone: 'cta', title: 'Badge earned: 3-day streak', detail: '+50 XP', href: '/progress/achievements' },
  { id: 'level:2', group: 'recent', day: yesterday, icon: 'star', tone: 'calm', title: 'You reached level 2', detail: 'Your steady study is paying off.', href: '/progress/achievements' },
];

beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  load.mockResolvedValue(ITEMS);
  services.notificationsSupported.mockReturnValue(true);
  services.notificationPermission.mockResolvedValue('granted');
});

describe('Notifications', () => {
  it('lists what needs you today, then what happened, by day', async () => {
    await render(<NotificationsScreen />);
    expect(await screen.findByText('Needs you today')).toBeOnTheScreen();
    expect(screen.getByText('Your 3-day streak ends tonight')).toBeOnTheScreen();
    expect(screen.getByText('2 flashcards due today')).toBeOnTheScreen();
    expect(screen.getByText('Recent')).toBeOnTheScreen();
    expect(screen.getByText('Today')).toBeOnTheScreen();
    expect(screen.getByText('Badge earned: 3-day streak')).toBeOnTheScreen();
    expect(screen.getByText('Yesterday')).toBeOnTheScreen();
    expect(screen.getByText('You reached level 2')).toBeOnTheScreen();
  });

  it('marks what is new, and remembers everything listed as seen', async () => {
    await markSeen(mockDb, [ITEMS[1]]);
    await render(<NotificationsScreen />);
    await screen.findByText('Needs you today');
    await waitFor(() => expect(screen.getAllByTestId('new-dot')).toHaveLength(3));
    expect(screen.getByLabelText('New. Your 3-day streak ends tonight. Study 30 minutes to keep it.')).toBeOnTheScreen();
    expect(screen.getByLabelText('2 flashcards due today. Revise them now.')).toBeOnTheScreen();
    await waitFor(async () => expect([...(await getSeen(mockDb))].sort()).toEqual(ITEMS.map((i) => i.id).sort()));
  });

  it('opens what an item is about; Home is gone back to', async () => {
    await render(<NotificationsScreen />);
    await fireEvent.press(await screen.findByText('2 flashcards due today'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/revise?due=1');
    await fireEvent.press(screen.getByText('Your 3-day streak ends tonight'));
    expect(mockRouter.router.navigate).toHaveBeenCalledWith('/');
  });

  it('says when there is nothing, with the way to the settings', async () => {
    load.mockResolvedValue([]);
    await render(<NotificationsScreen />);
    expect(await screen.findByText('You’re all caught up')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Notification settings'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/notifications/settings');
  });

  it('offers to turn phone notifications on when never asked, then plans them', async () => {
    services.notificationPermission.mockResolvedValue('undetermined');
    await render(<NotificationsScreen />);
    const allow = await screen.findByText('Turn on notifications');
    services.notificationPermission.mockResolvedValue('granted');
    await fireEvent.press(allow);
    expect(services.notificationPermission).toHaveBeenCalledWith({ ask: true });
    await waitFor(() => expect(services.refreshStudyAlerts).toHaveBeenCalled());
    expect(refreshSessionAlerts).toHaveBeenCalled();
    expect(screen.queryByText('Turn on notifications')).toBeNull();
  });
});

describe('Notification settings', () => {
  it('shows each kind, on by default', async () => {
    await render(<NotificationSettingsScreen />);
    expect(await screen.findByLabelText('Remind me when my streak needs me')).toHaveProp('value', true);
    expect(screen.getByLabelText('Tell me when reviews are due')).toHaveProp('value', true);
    expect(screen.getByLabelText('Tell me when AI work is ready')).toHaveProp('value', true);
    expect(screen.getByLabelText('Send me a weekly summary')).toHaveProp('value', true);
    expect(screen.getByLabelText('Remind me to study')).toBeOnTheScreen();
    expect(screen.getByText('Start a learning path to be reminded before each of its sessions.')).toBeOnTheScreen();
  });

  it('saves a change and plans the notifications again', async () => {
    await render(<NotificationSettingsScreen />);
    await fireEvent(await screen.findByLabelText('Tell me when reviews are due'), 'valueChange', false);
    await fireEvent.press(screen.getByLabelText('More: Streak saver hour'));
    await waitFor(async () =>
      expect(await getNotificationPrefs(mockDb)).toEqual({
        ...DEFAULT_PREFS,
        dueReviews: { ...DEFAULT_PREFS.dueReviews, enabled: false },
        streakSaver: { ...DEFAULT_PREFS.streakSaver, hour: 21 },
      }),
    );
    await waitFor(() => expect(services.refreshStudyAlerts).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(services.notificationPermission).not.toHaveBeenCalledWith({ ask: true });
  });

  it('asks the phone for permission when one is turned on', async () => {
    await setNotificationPrefs(mockDb, { ...DEFAULT_PREFS, weeklySummary: { ...DEFAULT_PREFS.weeklySummary, enabled: false } });
    await render(<NotificationSettingsScreen />);
    await fireEvent(await screen.findByLabelText('Send me a weekly summary'), 'valueChange', true);
    expect(services.notificationPermission).toHaveBeenCalledWith({ ask: true });
    expect((await getNotificationPrefs(mockDb)).weeklySummary.enabled).toBe(true);
  });

  it("switches each learning path's session reminders", async () => {
    const id = await createPath(mockDb, { title: 'Python', goal: 'Learn Python', preferences: { notify: true } });
    await setPathStatus(mockDb, id, 'active');
    await render(<NotificationSettingsScreen />);
    await fireEvent(await screen.findByLabelText('Remind me before Python sessions'), 'valueChange', false);
    await waitFor(async () => expect((await getPath(mockDb, id))!.preferences.notify).toBe(false));
    expect(refreshSessionAlerts).toHaveBeenCalled();
  });

  it("points to the phone's settings when notifications are off there", async () => {
    services.notificationPermission.mockResolvedValue('denied');
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    await render(<NotificationSettingsScreen />);
    await fireEvent.press(await screen.findByText('Open phone settings'));
    expect(open).toHaveBeenCalled();
  });

  it('says to update an app built without notifications', async () => {
    services.notificationsSupported.mockReturnValue(false);
    await render(<NotificationSettingsScreen />);
    expect(screen.getByText('Update the app for notifications')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Remind me when my streak needs me')).toBeNull();
  });
});

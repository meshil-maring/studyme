import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { ReminderKeeper } from '@/components/notifications/reminder-keeper';
import * as reminders from '@/data/calendar-reminders';
import * as notifications from '@/data/notifications';
import * as settings from '@/data/settings';
import { DEFAULT_PREFS } from '@/lib/notifications';
import { remindersChanged } from '@/lib/reminder-events';
import { calendarReminder } from '@/test-utils/reminders';
import { mockRouter } from '@/test-utils/mock-router';

let mockPath = '/';
jest.mock('expo-router', () => ({
  ...jest.requireActual('@/test-utils/mock-router').mockRouter,
  usePathname: () => mockPath,
}));
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/data/calendar-reminders');
jest.mock('@/data/notifications');
jest.mock('@/data/settings');
jest.mock('@/services/notifications', () => ({
  browserNotifications: () => undefined,
  refreshReminderAlerts: jest.fn(() => Promise.resolve('ok')),
}));

const mockedReminders = jest.mocked(reminders);
const mockedSettings = jest.mocked(settings);
const mockedNotifications = jest.mocked(notifications);

// Monday 7 December 2026, half a minute before five.
const NOW = new Date(2026, 11, 7, 16, 59, 30);

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: NOW });
  mockPath = '/';
  mockedNotifications.getNotificationPrefs.mockResolvedValue(DEFAULT_PREFS);
  mockedSettings.getReminderRingsSeen.mockResolvedValue([]);
  mockedSettings.setReminderRingsSeen.mockResolvedValue();
  mockedReminders.setReminderDone.mockResolvedValue();
  mockedReminders.snoozeReminder.mockResolvedValue();
});

afterEach(() => {
  jest.useRealTimers();
});

/** Lets the keeper read the reminders (resolved promises) and draw. */
const settle = () => act(async () => {});

describe('ReminderKeeper', () => {
  it('shows nothing until a reminder’s time, then rings; Done ticks it off', async () => {
    mockedReminders.listCalendarReminders.mockResolvedValue([calendarReminder({ details: 'Chapters 3 to 5' })]);

    await render(<ReminderKeeper />);
    await settle();
    expect(screen.queryByText('Study Biology')).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(31_000);
    });
    await settle();
    expect(screen.getByText('Study Biology')).toBeOnTheScreen();
    expect(screen.getByText('Today 5:00 pm · Chapters 3 to 5')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    expect(mockedReminders.setReminderDone).toHaveBeenCalledWith(expect.anything(), 'r1', '2026-12-07', true);
    expect(screen.queryByText('Study Biology')).toBeNull();
  });

  it('opens what it is about, ticking it off', async () => {
    mockedReminders.listCalendarReminders.mockResolvedValue([
      calendarReminder({ minute: 16 * 60, link: { kind: 'deck', id: 'd1', title: 'Biology' } }),
    ]);
    await render(<ReminderKeeper />);
    await settle();

    await fireEvent.press(screen.getByRole('button', { name: 'Study: Biology' }));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/study/d1');
    expect(mockedReminders.setReminderDone).toHaveBeenCalledWith(expect.anything(), 'r1', '2026-12-07', true);
  });

  it('snoozes for 10 minutes', async () => {
    mockedReminders.listCalendarReminders.mockResolvedValue([calendarReminder({ minute: 16 * 60 })]);
    await render(<ReminderKeeper />);
    await settle();

    await fireEvent.press(screen.getByRole('button', { name: 'Snooze 10 minutes' }));
    const [, id, day, at] = mockedReminders.snoozeReminder.mock.calls[0];
    expect([id, day]).toEqual(['r1', '2026-12-07']);
    expect(at?.getTime()).toBe(NOW.getTime() + 10 * 60_000);
    expect(screen.queryByText('Study Biology')).toBeNull();
  });

  it('says how far away an exam is, and stays closed once closed', async () => {
    // Tomorrow at 09:00, reminding the day before: it rang at 09:00 today.
    mockedReminders.listCalendarReminders.mockResolvedValue([
      calendarReminder({ id: 'e1', kind: 'exam', title: 'Physics', day: '2026-12-08', minute: 9 * 60, alertMinutes: 24 * 60 }),
    ]);
    await render(<ReminderKeeper />);
    await settle();
    expect(screen.getByText('Exam tomorrow: Physics')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByText('Exam tomorrow: Physics')).toBeNull();
    const closed = mockedSettings.setReminderRingsSeen.mock.calls[0][1];
    expect(closed).toEqual([`e1@2026-12-08@${new Date(2026, 11, 7, 9, 0).getTime()}`]);

    // Looking again (e.g. after a sync) doesn't bring it back.
    await act(async () => {
      remindersChanged();
    });
    await settle();
    expect(screen.queryByText('Exam tomorrow: Physics')).toBeNull();
  });

  it('shows one at a time, saying how many more are waiting', async () => {
    mockedReminders.listCalendarReminders.mockResolvedValue([
      calendarReminder({ id: 'a', title: 'Read chapter 4', minute: 15 * 60 }),
      calendarReminder({ id: 'b', title: 'Practise Spanish', minute: 16 * 60 }),
    ]);
    await render(<ReminderKeeper />);
    await settle();
    expect(screen.getByText('Read chapter 4')).toBeOnTheScreen();
    expect(screen.getByText('+1 more')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Close reminder' }));
    expect(screen.getByText('Practise Spanish')).toBeOnTheScreen();
  });

  it('waits while studying', async () => {
    mockPath = '/study/d1';
    mockedReminders.listCalendarReminders.mockResolvedValue([calendarReminder({ minute: 16 * 60 })]);
    const view = await render(<ReminderKeeper />);
    await settle();
    expect(screen.queryByText('Study Biology')).toBeNull();

    mockPath = '/';
    await view.rerender(<ReminderKeeper />);
    await settle();
    expect(screen.getByText('Study Biology')).toBeOnTheScreen();
  });

  it('stays quiet with Calendar reminders turned off', async () => {
    mockedNotifications.getNotificationPrefs.mockResolvedValue({ ...DEFAULT_PREFS, calendarReminders: false });
    mockedReminders.listCalendarReminders.mockResolvedValue([calendarReminder({ minute: 16 * 60 })]);
    await render(<ReminderKeeper />);
    await settle();
    expect(screen.queryByText('Study Biology')).toBeNull();
  });

  it('says it’s time to study when a study session starts, and Start opens what it’s about', async () => {
    mockedReminders.listCalendarReminders.mockResolvedValue([
      calendarReminder({ id: 's1', kind: 'study', title: 'Maths', minute: 16 * 60 + 30, endMinute: 18 * 60, link: { kind: 'deck', id: 'd1', title: 'Algebra' } }),
    ]);
    await render(<ReminderKeeper />);
    await settle();

    expect(screen.getByText('It’s time to study')).toBeOnTheScreen();
    expect(screen.getByText('Maths 4:30 pm – 6:00 pm · Algebra')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Start: Study: Algebra' }));
    expect(mockedReminders.setReminderDone).toHaveBeenCalledWith(expect.anything(), 's1', '2026-12-07', true);
    expect(mockRouter.router.push).toHaveBeenCalledWith('/study/d1');
  });

  it('lets a study session go once it is over', async () => {
    mockedReminders.listCalendarReminders.mockResolvedValue([
      calendarReminder({ kind: 'study', title: 'Maths', minute: 15 * 60, endMinute: 16 * 60 + 30 }),
    ]);
    await render(<ReminderKeeper />);
    await settle();
    expect(screen.queryByText('It’s time to study')).toBeNull();
  });
});

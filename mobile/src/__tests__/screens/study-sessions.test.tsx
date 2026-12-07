import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import StudySessionsScreen from '@/app/study-sessions';
import * as reminders from '@/data/calendar-reminders';
import { refreshReminderAlerts } from '@/services/notifications';
import { calendarReminder } from '@/test-utils/reminders';
import { mockRouter } from '@/test-utils/mock-router';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/data/calendar-reminders');
jest.mock('@/services/notifications', () => ({ refreshReminderAlerts: jest.fn(() => Promise.resolve('ok')) }));

const mockedReminders = jest.mocked(reminders);

// Monday 7 December 2026, 10:00.
const NOW = new Date(2026, 11, 7, 10, 0);

// Maths every weekday, going on now; Physics tomorrow afternoon; and a reminder that isn't a session.
const maths = calendarReminder({ id: 'm1', kind: 'study', title: 'Maths', minute: 9 * 60 + 30, endMinute: 11 * 60, repeat: 'weekly', repeatDays: [1, 2, 3, 4, 5] });
const physics = calendarReminder({ id: 'p1', kind: 'study', title: 'Physics', day: '2026-12-08', minute: 14 * 60, endMinute: 15 * 60 + 30, alertMinutes: 10 });
const biology = calendarReminder();

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: NOW });
  mockedReminders.listCalendarReminders.mockResolvedValue([maths, physics, biology]);
  mockedReminders.setReminderDone.mockResolvedValue();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('Study sessions', () => {
  it('shows today’s sessions with where they stand, and all those to come', async () => {
    await render(<StudySessionsScreen />);

    expect(await screen.findByRole('button', { name: 'Maths, 9:30 am – 11:00 am, Now. Edit' })).toBeOnTheScreen();
    expect(screen.getByText('Your study sessions')).toBeOnTheScreen();
    expect(screen.getByText('Every weekday · Reminds at the start')).toBeOnTheScreen();
    expect(screen.getByText('2:00 pm – 3:30 pm')).toBeOnTheScreen();
    expect(screen.getByText('Tomorrow · Reminds 10 min before')).toBeOnTheScreen();
    expect(screen.queryByText('Study Biology')).toBeNull();
  });

  it('ticks a session off, and opens one to change it', async () => {
    await render(<StudySessionsScreen />);
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Done: Maths' }));
    expect(mockedReminders.setReminderDone).toHaveBeenCalledWith(expect.anything(), 'm1', '2026-12-07', true);
    await waitFor(() => expect(refreshReminderAlerts).toHaveBeenCalled());

    await fireEvent.press(screen.getByRole('button', { name: /^Physics, Tomorrow/ }));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/calendar/study', params: { id: 'p1' } });
  });

  it('offers to plan the first ones', async () => {
    mockedReminders.listCalendarReminders.mockResolvedValue([biology]);
    await render(<StudySessionsScreen />);
    await fireEvent.press(await screen.findByText('Plan study sessions'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/calendar/study', params: { day: '2026-12-07' } });
  });
});

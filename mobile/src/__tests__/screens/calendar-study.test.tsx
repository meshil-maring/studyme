import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import StudySessionScreen from '@/app/calendar/study';
import * as reminders from '@/data/calendar-reminders';
import { addDays, dayKey } from '@/lib/dates';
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

const tomorrow = dayKey(addDays(new Date(), 1));

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.useLocalSearchParams.mockReturnValue({ day: tomorrow });
  mockedReminders.addCalendarReminder.mockImplementation(async (_db, draft) => calendarReminder({ ...draft, id: 'new' }));
  mockedReminders.updateCalendarReminder.mockResolvedValue();
});

/** The draft the form saves for a one-off session tomorrow, reminding at its start. */
const session = (title: string, minute: number, endMinute: number) => ({
  kind: 'study',
  title,
  details: '',
  day: tomorrow,
  minute,
  endMinute,
  repeat: 'none',
  repeatDays: [],
  untilDay: null,
  alertMinutes: 0,
  link: null,
});

describe('Study session form', () => {
  it('adds several sessions at once, each starting when the one before ends', async () => {
    await render(<StudySessionScreen />);

    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    expect(screen.getByText('5:00 pm – 6:00 pm · 1 h')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Add another session' }));
    await fireEvent.changeText(screen.getByLabelText('What to study in session 2'), 'Physics');
    expect(screen.getByText('6:00 pm – 7:00 pm · 1 h')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Add 2 sessions'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    expect(mockedReminders.addCalendarReminder).toHaveBeenNthCalledWith(1, expect.anything(), session('Maths', 17 * 60, 18 * 60));
    expect(mockedReminders.addCalendarReminder).toHaveBeenNthCalledWith(2, expect.anything(), session('Physics', 18 * 60, 19 * 60));
    expect(refreshReminderAlerts).toHaveBeenCalledWith(expect.anything(), { ask: true });
  });

  it('asks what to study, and won’t add two sessions at the same time', async () => {
    await render(<StudySessionScreen />);
    await fireEvent.press(screen.getByText('Add session'));
    expect(screen.getByText('Say what you’ll study.')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    await fireEvent.press(screen.getByRole('button', { name: 'Add another session' }));
    await fireEvent.changeText(screen.getByLabelText('What to study in session 2'), 'Physics');
    // 15 minutes earlier, the same length: 5:45 pm to 6:45 pm, during Maths.
    await fireEvent.press(screen.getByRole('button', { name: 'Earlier: Session 2 starts' }));
    expect(screen.getByText('5:45 pm – 6:45 pm · 1 h')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Add 2 sessions'));
    expect(screen.getByText('Maths and Physics are at the same time. Move one of them.')).toBeOnTheScreen();
    expect(mockedReminders.addCalendarReminder).not.toHaveBeenCalled();

    // Taking it away leaves one session to add.
    await fireEvent.press(screen.getByRole('button', { name: 'Remove session 2' }));
    await fireEvent.press(screen.getByText('Add session'));
    await waitFor(() => expect(mockedReminders.addCalendarReminder).toHaveBeenCalledTimes(1));
  });

  it('changes a study session', async () => {
    const maths = calendarReminder({ id: 's1', kind: 'study', title: 'Maths', day: tomorrow, minute: 9 * 60 + 30, endMinute: 11 * 60, alertMinutes: 10 });
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 's1' });
    mockedReminders.getCalendarReminder.mockResolvedValue(maths);
    await render(<StudySessionScreen />);

    expect(await screen.findByDisplayValue('Maths')).toBeOnTheScreen();
    expect(screen.getByText('9:30 am – 11:00 am · 1 h 30 min')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Add another session' })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Later: Ends' }));
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    expect(mockedReminders.updateCalendarReminder).toHaveBeenCalledWith(expect.anything(), 's1', {
      ...session('Maths', 9 * 60 + 30, 11 * 60 + 15),
      alertMinutes: 10,
    });
  });

  it('says when the session is gone', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'gone' });
    mockedReminders.getCalendarReminder.mockResolvedValue(null);
    await render(<StudySessionScreen />);
    expect(await screen.findByText('This study session is gone')).toBeOnTheScreen();
  });
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import ReminderScreen from '@/app/calendar/reminder';
import * as reminders from '@/data/calendar-reminders';
import * as decks from '@/data/decks';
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
jest.mock('@/data/decks');
jest.mock('@/services/notifications', () => ({ refreshReminderAlerts: jest.fn(() => Promise.resolve('ok')) }));

const mockedReminders = jest.mocked(reminders);
const mockedDecks = jest.mocked(decks);

const inDays = (n: number) => dayKey(addDays(new Date(), n));

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.useLocalSearchParams.mockReturnValue({});
  mockedReminders.addCalendarReminder.mockImplementation(async (_db, draft) => calendarReminder({ ...draft, id: 'new' }));
  mockedReminders.updateCalendarReminder.mockResolvedValue();
  mockedReminders.planRevisionDays.mockResolvedValue(0);
  mockedReminders.listRevisionDays.mockResolvedValue([]);
});

describe('Calendar reminder form', () => {
  it("starts from a deck's Remind me, named after it, and adds the reminder", async () => {
    const tomorrow = inDays(1);
    mockRouter.useLocalSearchParams.mockReturnValue({ linkKind: 'deck', linkId: 'd1', linkTitle: 'Biology', day: tomorrow });
    await render(<ReminderScreen />);

    expect(screen.getByDisplayValue('Study Biology')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Add reminder'));

    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    expect(mockedReminders.addCalendarReminder).toHaveBeenCalledWith(expect.anything(), {
      kind: 'reminder',
      title: 'Study Biology',
      details: '',
      day: tomorrow,
      minute: 17 * 60,
      endMinute: null,
      repeat: 'none',
      repeatDays: [],
      untilDay: null,
      alertMinutes: 0,
      link: { kind: 'deck', id: 'd1', title: 'Biology' },
    });
    expect(refreshReminderAlerts).toHaveBeenCalledWith(expect.anything(), { ask: true });
  });

  it('sends a study session to its own form', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 's1' });
    mockedReminders.getCalendarReminder.mockResolvedValue(calendarReminder({ id: 's1', kind: 'study', minute: 600, endMinute: 660 }));
    await render(<ReminderScreen />);
    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/calendar/study', params: { id: 's1' } }));
  });

  it('asks what to be reminded of before adding', async () => {
    await render(<ReminderScreen />);
    await fireEvent.press(screen.getByText('Add reminder'));

    expect(screen.getByText('Say what to be reminded of.')).toBeOnTheScreen();
    expect(mockedReminders.addCalendarReminder).not.toHaveBeenCalled();
  });

  it('picks what it opens, and repeats on the weekdays chosen', async () => {
    mockedDecks.listDecks.mockResolvedValue([
      { id: 'd2', name: 'Chemistry', description: '', createdAt: '', updatedAt: '', deletedAt: null, lastStudiedAt: null, studySeconds: 0, cardCount: 12 },
    ]);
    // A day that isn't a Thursday, so ticking Thursday adds a second weekday.
    const day = [2, 3].map(inDays).find((d) => new Date(`${d}T12:00:00`).getDay() !== 4)!;
    mockRouter.useLocalSearchParams.mockReturnValue({ day });
    await render(<ReminderScreen />);

    await fireEvent.press(screen.getByRole('button', { name: 'What it opens: nothing. Change' }));
    await fireEvent.press(screen.getByRole('button', { name: 'A deck' }));
    await fireEvent.press(await screen.findByText('Chemistry'));
    expect(screen.getByDisplayValue('Study Chemistry')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('radio', { name: 'Weekly' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Thu' }));
    await fireEvent.press(screen.getByText('Add reminder'));

    await waitFor(() => expect(mockedReminders.addCalendarReminder).toHaveBeenCalled());
    const weekday = new Date(`${day}T12:00:00`).getDay();
    const draft = mockedReminders.addCalendarReminder.mock.calls[0][1];
    expect(draft).toMatchObject({ title: 'Study Chemistry', repeat: 'weekly', link: { kind: 'deck', id: 'd2', title: 'Chemistry' } });
    expect(draft.repeatDays).toEqual([weekday, 4].sort());
  });

  it('plans revision days before an exam', async () => {
    const examDay = inDays(10);
    mockRouter.useLocalSearchParams.mockReturnValue({ kind: 'exam', day: examDay });
    await render(<ReminderScreen />);

    await fireEvent.changeText(screen.getByLabelText('Exam name'), 'Physics exam');
    expect(screen.getByText(/^Adds 3 revision days:/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Add exam'));

    await waitFor(() => expect(mockedReminders.planRevisionDays).toHaveBeenCalled());
    const [, exam, days, options] = mockedReminders.planRevisionDays.mock.calls[0];
    expect(exam).toMatchObject({ id: 'new', kind: 'exam', title: 'Physics exam', day: examDay, alertMinutes: 24 * 60 });
    expect(days).toEqual([inDays(3), inDays(7), inDays(9)]);
    expect(options).toEqual({ minute: 17 * 60, alertMinutes: 0 });
  });

  it('sets the exam time and the revision time on the clock', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ kind: 'exam', day: inDays(10) });
    await render(<ReminderScreen />);
    await fireEvent.changeText(screen.getByLabelText('Exam name'), 'Physics exam');

    await fireEvent.press(screen.getByRole('button', { name: 'Time 9:00 am. Change' }));
    expect(screen.getByText('Exam time')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Type the time' }));
    await fireEvent.changeText(screen.getByLabelText('Hour'), '2');
    await fireEvent.changeText(screen.getByLabelText('Minutes'), '15');
    await fireEvent.press(screen.getByRole('radio', { name: 'pm' }));
    await fireEvent.press(screen.getByText('Set time'));
    expect(screen.getByRole('button', { name: 'Time 2:15 pm. Change' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Revise at 5:00 pm. Change' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'am' }));
    await fireEvent.press(screen.getByText('Set time'));
    expect(screen.getByText(/^Adds 3 revision days: .* at 5:00 am\./)).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Add exam'));
    await waitFor(() => expect(mockedReminders.planRevisionDays).toHaveBeenCalled());
    expect(mockedReminders.addCalendarReminder.mock.calls[0][1]).toMatchObject({ minute: 14 * 60 + 15 });
    expect(mockedReminders.planRevisionDays.mock.calls[0][3]).toEqual({ minute: 5 * 60, alertMinutes: 0 });
  });

  it('edits a saved reminder', async () => {
    const saved = calendarReminder({ id: 'r1', day: inDays(1), title: 'Study Biology' });
    mockedReminders.getCalendarReminder.mockResolvedValue(saved);
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'r1' });
    await render(<ReminderScreen />);

    await fireEvent.changeText(await screen.findByDisplayValue('Study Biology'), 'Study Chemistry');
    await fireEvent.press(screen.getByRole('radio', { name: '1 day before' }));
    await fireEvent.press(screen.getByText('Save'));

    await waitFor(() => expect(mockedReminders.updateCalendarReminder).toHaveBeenCalled());
    expect(mockedReminders.updateCalendarReminder).toHaveBeenCalledWith(
      expect.anything(),
      'r1',
      expect.objectContaining({ title: 'Study Chemistry', alertMinutes: 24 * 60 }),
    );
    expect(mockedReminders.addCalendarReminder).not.toHaveBeenCalled();
  });

  it('says when a reminder was deleted', async () => {
    mockedReminders.getCalendarReminder.mockResolvedValue(null);
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'gone' });
    await render(<ReminderScreen />);

    expect(await screen.findByText('This reminder is gone')).toBeOnTheScreen();
  });
});

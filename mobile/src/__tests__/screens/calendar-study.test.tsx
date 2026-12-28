import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import StudySessionScreen from '@/app/calendar/study';
import * as reminders from '@/data/calendar-reminders';
import { addDays, dayKey, fromDayKey } from '@/lib/dates';
import { setUses24Hour } from '@/lib/time-format';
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

/** The draft the form saves for a new session from tomorrow, on tomorrow's weekday, reminding at its start. */
const session = (title: string, minute: number, endMinute: number) => ({
  kind: 'study',
  title,
  details: '',
  day: tomorrow,
  minute,
  endMinute,
  repeat: 'weekly',
  repeatDays: [fromDayKey(tomorrow).getDay()],
  untilDay: null,
  alertMinutes: 0,
  link: null,
});

/** Types a time in the clock the Starts or Ends tile opens. */
async function pickTime(tile: RegExp, hour: string, minutes: string, half: 'am' | 'pm') {
  await fireEvent.press(screen.getByRole('button', { name: tile }));
  await fireEvent.press(screen.getByRole('button', { name: 'Type the time' }));
  await fireEvent.changeText(screen.getByLabelText('Hour'), hour);
  await fireEvent.changeText(screen.getByLabelText('Minutes'), minutes);
  await fireEvent.press(screen.getByRole('radio', { name: half }));
  await fireEvent.press(screen.getByText('Set time'));
}

/** Touches the clock face at a number's place (0 = the top, 3 = the right) and lifts the finger. */
async function tapClock(label: string, place: number, ring = 0.39) {
  const dial = screen.getByLabelText(label);
  const size = StyleSheet.flatten(dial.props.style).width as number;
  const angle = (place / 12) * 2 * Math.PI;
  const at = { locationX: size / 2 + size * ring * Math.sin(angle), locationY: size / 2 - size * ring * Math.cos(angle) };
  await fireEvent(dial, 'responderGrant', { nativeEvent: at });
  await fireEvent(dial, 'responderRelease', { nativeEvent: at });
}

/** Leaves only `days` ticked. */
async function pickDays(label: string, days: string[]) {
  for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) {
    const chip = within(screen.getByLabelText(label)).getByLabelText(day);
    if (Boolean(chip.props.accessibilityState?.checked) !== days.includes(day)) await fireEvent.press(chip);
  }
}

afterEach(() => setUses24Hour(false));

describe('Study session form', () => {
  it('asks only what, which days and what time, with the rest closed', async () => {
    await render(<StudySessionScreen />);
    for (const q of ['What will you study?', 'Which days?', 'What time?']) expect(screen.getByText(q)).toBeOnTheScreen();
    expect(screen.getByText('At the start')).toBeOnTheScreen(); // what's set
    expect(screen.queryByRole('radio', { name: '10 min before' })).toBeNull();
    expect(screen.queryByLabelText('Notes')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Remind me: At the start' }));
    await fireEvent.press(screen.getByRole('radio', { name: '10 min before' }));
    await fireEvent.press(screen.getByRole('button', { name: /^More options/ }));
    await fireEvent.changeText(screen.getByLabelText('Notes'), 'Chapter 4');

    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    await fireEvent.press(screen.getByText('Add session'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    expect(mockedReminders.addCalendarReminder).toHaveBeenCalledWith(expect.anything(), {
      ...session('Maths', 17 * 60, 18 * 60),
      alertMinutes: 10,
      details: 'Chapter 4',
    });
  });

  it('adds several sessions at once, each starting when the one before ends', async () => {
    await render(<StudySessionScreen />);
    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    await fireEvent.press(screen.getByRole('button', { name: 'Add another subject' }));

    // Maths closes to a line; the new one is open.
    expect(screen.getByRole('button', { name: /^Maths, .*5:00 pm – 6:00 pm\. Change$/ })).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('What to study in session 2'), 'Physics');
    expect(screen.getByRole('button', { name: 'Starts 6:00 pm. Change' })).toBeOnTheScreen();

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
    await fireEvent.press(screen.getByRole('button', { name: 'Add another subject' }));
    expect(screen.queryByText('Add 2 sessions')).toBeNull();

    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    await fireEvent.press(screen.getByRole('button', { name: 'Add another subject' }));
    await fireEvent.changeText(screen.getByLabelText('What to study in session 2'), 'Physics');
    await pickTime(/^Starts/, '5', '45', 'pm');
    // As long as it was.
    expect(screen.getByRole('button', { name: 'Ends 6:45 pm. Change' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Add 2 sessions'));
    expect(screen.getByText('Maths and Physics are at the same time. Move one of them.')).toBeOnTheScreen();
    expect(mockedReminders.addCalendarReminder).not.toHaveBeenCalled();

    // Taking it away leaves one session to add.
    await fireEvent.press(screen.getByRole('button', { name: 'Remove session 2' }));
    await fireEvent.press(screen.getByText('Add session'));
    await waitFor(() => expect(mockedReminders.addCalendarReminder).toHaveBeenCalledTimes(1));
  });

  it('gives each subject its own days, and lets them share a time on different days', async () => {
    await render(<StudySessionScreen />);
    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    await pickDays('Days for the session', ['Mon', 'Tue', 'Fri']);
    expect(screen.getByText('Every Mon, Tue, Fri · 5:00 pm – 6:00 pm')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Add another subject' }));
    await fireEvent.changeText(screen.getByLabelText('What to study in session 2'), 'Science');
    await pickTime(/^Starts/, '5', '0', 'pm');
    // It copied Maths' days, so they clash.
    await fireEvent.press(screen.getByText('Add 2 sessions'));
    expect(screen.getByText('Maths and Science are at the same time. Move one of them.')).toBeOnTheScreen();

    await pickDays('Days for session 2', ['Wed', 'Thu', 'Sat']);
    await fireEvent.press(screen.getByText('Add 2 sessions'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    expect(mockedReminders.addCalendarReminder).toHaveBeenNthCalledWith(1, expect.anything(), { ...session('Maths', 17 * 60, 18 * 60), repeatDays: [1, 2, 5] });
    expect(mockedReminders.addCalendarReminder).toHaveBeenNthCalledWith(2, expect.anything(), { ...session('Science', 17 * 60, 18 * 60), repeatDays: [3, 4, 6] });
  });

  it('finds a clash between a weekly session and one on a single day', async () => {
    await render(<StudySessionScreen />);
    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    await fireEvent.press(screen.getByRole('button', { name: 'Add another subject' }));
    await fireEvent.changeText(screen.getByLabelText('What to study in session 2'), 'Physics');
    await fireEvent.press(screen.getByRole('radio', { name: 'One day' }));
    await pickTime(/^Starts/, '5', '30', 'pm');
    await fireEvent.press(screen.getByText('Add 2 sessions'));
    expect(screen.getByText('Maths and Physics are at the same time. Move one of them.')).toBeOnTheScreen();

    await pickTime(/^Starts/, '7', '0', 'pm');
    await fireEvent.press(screen.getByText('Add 2 sessions'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    expect(mockedReminders.addCalendarReminder).toHaveBeenNthCalledWith(2, expect.anything(), {
      ...session('Physics', 19 * 60, 20 * 60),
      repeat: 'none',
      repeatDays: [],
    });
  });

  it('sets the time on the clock face: the hour, then the minutes', async () => {
    await render(<StudySessionScreen />);
    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    await fireEvent.press(screen.getByRole('button', { name: /^Starts/ }));
    await tapClock('Clock, hour', 9);
    await tapClock('Clock, minutes', 6);
    await fireEvent.press(screen.getByRole('radio', { name: 'am' }));
    await fireEvent.press(screen.getByText('Set time'));
    await fireEvent.press(screen.getByText('Add session'));
    await waitFor(() => expect(mockedReminders.addCalendarReminder).toHaveBeenCalledWith(expect.anything(), session('Maths', 9 * 60 + 30, 10 * 60 + 30)));
  });

  it('won’t take an end before the start, and takes midnight as the end of the day', async () => {
    await render(<StudySessionScreen />);
    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    await fireEvent.press(screen.getByRole('button', { name: /^Ends/ }));
    await tapClock('Clock, hour', 4);
    expect(screen.getByText('It has to end after 5:00 pm.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Set time' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Hour 04' }));
    await tapClock('Clock, hour', 0);
    await fireEvent.press(screen.getByRole('radio', { name: 'am' }));
    expect(screen.getByText('7 h of study')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Set time'));
    await fireEvent.press(screen.getByText('Add session'));
    await waitFor(() => expect(mockedReminders.addCalendarReminder).toHaveBeenCalledWith(expect.anything(), session('Maths', 17 * 60, 24 * 60)));
  });

  it('has a 24-hour clock, with 13 to 00 on an inner ring', async () => {
    setUses24Hour(true);
    await render(<StudySessionScreen />);
    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    await fireEvent.press(screen.getByRole('button', { name: 'Starts 17:00. Change' }));
    expect(screen.queryByRole('radio', { name: 'pm' })).toBeNull();
    const at = (hour: string) => expect(screen.getByRole('button', { name: `Hour ${hour}` })).toBeOnTheScreen();
    for (const [place, ring, hour] of [[0, 0.39, '12'], [0, 0.25, '00'], [9, 0.39, '09'], [9, 0.25, '21']] as const) {
      await fireEvent.press(screen.getByRole('button', { name: /^Hour/ }));
      await tapClock('Clock, hour', place, ring);
      at(hour);
    }
    // The minutes have one ring: touching further in is the same minute.
    await tapClock('Clock, minutes', 6, 0.2);
    await fireEvent.press(screen.getByText('Set time'));
    expect(screen.getByRole('button', { name: 'Ends 22:30. Change' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Ends 22:30. Change' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Type the time' }));
    await fireEvent.changeText(screen.getByLabelText('Hour'), '24');
    expect(screen.getByRole('button', { name: 'Set time' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Hour'), '23');
    await fireEvent.press(screen.getByText('Set time'));
    await fireEvent.press(screen.getByText('Add session'));
    await waitFor(() => expect(mockedReminders.addCalendarReminder).toHaveBeenCalledWith(expect.anything(), session('Maths', 21 * 60 + 30, 23 * 60 + 30)));
  });

  it('won’t take a typed time that isn’t one', async () => {
    await render(<StudySessionScreen />);
    await fireEvent.press(screen.getByRole('button', { name: /^Starts/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Type the time' }));
    await fireEvent.changeText(screen.getByLabelText('Hour'), '13');
    expect(screen.getByRole('button', { name: 'Set time' })).toBeDisabled();
  });

  it('asks for the days of a session that has none', async () => {
    await render(<StudySessionScreen />);
    await fireEvent.changeText(screen.getByLabelText('What to study in the session'), 'Maths');
    await pickDays('Days for the session', []);
    await fireEvent.press(screen.getByText('Add session'));
    expect(screen.getByText('Pick the days for Maths.')).toBeOnTheScreen();
    expect(mockedReminders.addCalendarReminder).not.toHaveBeenCalled();
  });

  it('changes a study session', async () => {
    const maths = calendarReminder({ id: 's1', kind: 'study', title: 'Maths', day: tomorrow, minute: 9 * 60 + 30, endMinute: 11 * 60, alertMinutes: 10 });
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 's1' });
    mockedReminders.getCalendarReminder.mockResolvedValue(maths);
    await render(<StudySessionScreen />);

    expect(await screen.findByDisplayValue('Maths')).toBeOnTheScreen();
    expect(screen.getByText('Tomorrow · 9:30 am – 11:00 am')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Add another subject' })).toBeNull();

    await fireEvent.press(screen.getByRole('radio', { name: '2 h' }));
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    expect(mockedReminders.updateCalendarReminder).toHaveBeenCalledWith(expect.anything(), 's1', {
      ...session('Maths', 9 * 60 + 30, 11 * 60 + 30),
      repeat: 'none',
      repeatDays: [],
      alertMinutes: 10,
    });
  });

  it.each(['daily', 'monthly', 'weekly', 'none'] as const)('saves an unchanged %s session as it was', async (repeat) => {
    const was = { ...session('Maths', 9 * 60 + 7, 10 * 60), repeat, repeatDays: repeat === 'weekly' ? [1, 3] : [], details: 'Ch 4', alertMinutes: null };
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 's1' });
    mockedReminders.getCalendarReminder.mockResolvedValue(calendarReminder({ ...was, kind: 'study', id: 's1' }));
    await render(<StudySessionScreen />);
    await fireEvent.press(await screen.findByText('Save'));
    await waitFor(() => expect(mockedReminders.updateCalendarReminder).toHaveBeenCalledWith(expect.anything(), 's1', was));
  });

  it('says when the session is gone', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'gone' });
    mockedReminders.getCalendarReminder.mockResolvedValue(null);
    await render(<StudySessionScreen />);
    expect(await screen.findByText('This study session is gone')).toBeOnTheScreen();
  });
});

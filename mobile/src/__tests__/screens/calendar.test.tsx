import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import CalendarScreen from '@/app/calendar';
import * as calendar from '@/data/calendar';
import * as reminders from '@/data/calendar-reminders';
import * as settings from '@/data/settings';
import { ALL_FILTERS, type CalendarSource } from '@/lib/calendar';
import { confirm } from '@/lib/confirm';
import { addDays, dayKey } from '@/lib/dates';
import type { PathSession } from '@/lib/paths';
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
jest.mock('@/data/calendar');
jest.mock('@/data/calendar-reminders');
jest.mock('@/data/settings');
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(() => Promise.resolve(true)) }));
jest.mock('@/services/notifications', () => ({ refreshReminderAlerts: jest.fn(() => Promise.resolve('ok')) }));

const mockedCalendar = jest.mocked(calendar);
const mockedReminders = jest.mocked(reminders);
const mockedSettings = jest.mocked(settings);

const today = dayKey(new Date());
const inDays = (n: number) => dayKey(addDays(new Date(), n));

const biology = calendarReminder({
  id: 'r1',
  title: 'Study Biology',
  day: today,
  minute: 23 * 60 + 30,
  link: { kind: 'deck', id: 'd1', title: 'Biology' },
});

function session(over: Partial<PathSession> = {}): PathSession {
  return {
    id: 's1',
    pathId: 'p1',
    nodeId: 'n1',
    kind: 'learn',
    day: today,
    startMinute: 23 * 60,
    minutes: 30,
    status: 'planned',
    replacesId: null,
    edited: false,
    seconds: 0,
    doneAt: null,
    createdAt: '',
    updatedAt: '',
    ...over,
  };
}

function source(over: Partial<CalendarSource> = {}): CalendarSource {
  return {
    reminders: [biology],
    sessions: [session()],
    pathTitle: () => 'Python',
    topicTitle: () => 'Loops',
    recalls: [],
    cardDue: [today],
    memoryDue: [],
    memoryFresh: 0,
    studied: new Map(),
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.useLocalSearchParams.mockReturnValue({});
  mockedCalendar.loadCalendar.mockResolvedValue(source());
  mockedSettings.getCalendarFilters.mockResolvedValue([...ALL_FILTERS]);
  mockedSettings.setCalendarFilters.mockResolvedValue();
  mockedSettings.isTipDismissed.mockResolvedValue(true);
  mockedReminders.setReminderDone.mockResolvedValue();
  mockedReminders.deleteCalendarReminder.mockResolvedValue();
  mockedReminders.listCalendarReminders.mockResolvedValue([biology]);
});

describe('Calendar', () => {
  it("shows today's reminders, path sessions and reviews due, each opening what it's about", async () => {
    await render(<CalendarScreen />);

    expect(await screen.findByText('Study Biology')).toBeOnTheScreen();
    expect(screen.getByText('Learn: Loops')).toBeOnTheScreen();
    expect(screen.getByText('1 flashcard due')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('1 flashcard due'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/revise?due=1');
  });

  it('ticks a reminder off from its menu, and opens what it is about', async () => {
    await render(<CalendarScreen />);
    await fireEvent.press(await screen.findByText('Study Biology'));

    await fireEvent.press(screen.getByRole('button', { name: 'Mark as done' }));
    expect(mockedReminders.setReminderDone).toHaveBeenCalledWith(expect.anything(), 'r1', today, true);
    await waitFor(() => expect(refreshReminderAlerts).toHaveBeenCalled());

    await fireEvent.press(screen.getByText('Study Biology'));
    await fireEvent.press(screen.getByRole('button', { name: 'Study: Biology' }));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/study/d1');
  });

  it('says which AI app added a reminder', async () => {
    mockedCalendar.loadCalendar.mockResolvedValue(source({ reminders: [{ ...biology, createdBy: 'Claude', alertMinutes: null }] }));
    await render(<CalendarScreen />);
    await fireEvent.press(await screen.findByText('Study Biology'));
    expect(screen.getByText('Today 11:30 pm · No reminder · Added by Claude')).toBeOnTheScreen();
  });

  it('ticks a reminder off with its circle', async () => {
    await render(<CalendarScreen />);
    await fireEvent.press(await screen.findByRole('checkbox', { name: 'Done: Study Biology' }));
    expect(mockedReminders.setReminderDone).toHaveBeenCalledWith(expect.anything(), 'r1', today, true);
  });

  it('deletes a reminder after asking', async () => {
    await render(<CalendarScreen />);
    await fireEvent.press(await screen.findByText('Study Biology'));
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));

    expect(confirm).toHaveBeenCalledWith('Delete “Study Biology”?', 'It goes from your calendar.');
    await waitFor(() => expect(mockedReminders.deleteCalendarReminder).toHaveBeenCalledWith(expect.anything(), 'r1', { revision: true }));
  });

  it('hides a kind with its filter, remembers it, and can show everything again', async () => {
    await render(<CalendarScreen />);
    await screen.findByText('1 flashcard due');

    await fireEvent.press(screen.getByRole('checkbox', { name: 'Show Reviews due' }));
    expect(screen.queryByText('1 flashcard due')).toBeNull();
    expect(mockedSettings.setCalendarFilters).toHaveBeenCalledWith(expect.anything(), ['study', 'reminders', 'paths', 'recall', 'studied']);

    await fireEvent.press(screen.getByText('1 more hidden by the filters · Show everything'));
    expect(screen.getByText('1 flashcard due')).toBeOnTheScreen();
  });

  it('counts down to exams, and goes to an exam’s day', async () => {
    const examDay = inDays(5);
    mockedCalendar.loadCalendar.mockResolvedValue(
      source({ reminders: [biology, calendarReminder({ id: 'e1', kind: 'exam', title: 'Physics exam', day: examDay, minute: 9 * 60 })] }),
    );
    await render(<CalendarScreen />);

    await fireEvent.press(await screen.findByText('Physics exam'));
    // The countdown, and the day shown under its date.
    expect(await screen.findAllByText('In 5 days')).toHaveLength(2);
    // Its day's list has the exam itself.
    expect(screen.getAllByText('Physics exam')).toHaveLength(2);
    expect(screen.queryByText('Study Biology')).toBeNull();
  });

  it('opens on the day in its link', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ day: inDays(3) });
    mockedCalendar.loadCalendar.mockResolvedValue(source({ reminders: [calendarReminder({ id: 'r2', title: 'Revise cells', day: inDays(3) })] }));
    await render(<CalendarScreen />);

    expect(await screen.findByText('Revise cells')).toBeOnTheScreen();
    expect(screen.getByText('In 3 days')).toBeOnTheScreen();
  });

  it('adds a reminder or an exam on the day shown', async () => {
    await render(<CalendarScreen />);
    await screen.findByText('Study Biology');

    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Exam, with revision days' }));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/calendar/reminder', params: { day: today, kind: 'exam' } });
  });

  it('plans reminders with StudyMe AI, ChatGPT or Claude from the Add sheet', async () => {
    await render(<CalendarScreen />);
    await screen.findByText('Study Biology');

    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Plan with StudyMe AI' }));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/calendar/plan', params: { day: today } });

    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Plan with ChatGPT or Claude' }));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/calendar/plan', params: { day: today, via: 'external' } });
  });

  it('offers to add a study session or a reminder on a day with nothing on it', async () => {
    mockedCalendar.loadCalendar.mockResolvedValue(source({ reminders: [], sessions: [], cardDue: [] }));
    await render(<CalendarScreen />);

    await fireEvent.press(await screen.findByText('Reminder'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/calendar/reminder', params: { day: today, kind: 'reminder' } });
    await fireEvent.press(screen.getByText('Study session'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/calendar/study', params: { day: today } });
  });
});

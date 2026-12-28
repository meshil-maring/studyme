import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import type { ReactNode } from 'react';
import { Linking } from 'react-native';

import PlanRemindersScreen from '@/app/calendar/plan';
import * as reminders from '@/data/calendar-reminders';
import { AI_AUTHOR } from '@/lib/ai';
import type { PlannedReminder } from '@/lib/calendar-plan';
import { addDays, dayKey } from '@/lib/dates';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { fetchAiStatus, runAi } from '@/services/ai-api';
import { refreshReminderAlerts } from '@/services/notifications';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
import { calendarReminder } from '@/test-utils/reminders';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/providers/account-context', () => ({ useAccount: jest.fn(), useOptionalAccount: jest.fn() }));
jest.mock('@/services/auth-client', () => ({ authFetchOptions: jest.fn() }));
jest.mock('@/services/ai-api', () => {
  const actual = jest.requireActual('@/services/ai-api');
  const { useQuery } = jest.requireActual('@tanstack/react-query');
  const fetchAiStatus = jest.fn();
  return {
    ...actual,
    fetchAiStatus,
    runAi: jest.fn(),
    useAiStatus: (userId: string | null) =>
      useQuery({ queryKey: actual.aiStatusKey(userId), queryFn: () => fetchAiStatus(), enabled: userId !== null }),
  };
});
jest.mock('@/services/connections-api', () => ({
  useConnections: jest.fn(() => ({ data: { connections: [{ clientId: 'c1', name: 'Claude' }] } })),
}));
jest.mock('@/data/calendar-reminders');
jest.mock('@/services/notifications', () => ({ refreshReminderAlerts: jest.fn(() => Promise.resolve('ok')) }));

const mockedReminders = jest.mocked(reminders);
const usage = { used: 1, limit: 30, left: 29 };
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };

const now = new Date();
const inDays = (n: number) => dayKey(addDays(now, n));
const today = inDays(0);

function planned(over: Partial<PlannedReminder>): PlannedReminder {
  return {
    kind: 'reminder',
    title: 'Study Biology',
    details: '',
    day: inDays(1),
    minute: 17 * 60,
    repeat: 'none',
    repeatDays: [],
    untilDay: null,
    alertMinutes: 0,
    link: null,
    revisionDaysBefore: [],
    revisionMinute: null,
    ...over,
  };
}

const STUDY = planned({ link: { kind: 'deck', id: 'deck-bio', title: 'Biology' } });
const EXAM = planned({
  kind: 'exam',
  title: 'Chemistry exam',
  day: inDays(12),
  minute: 9 * 60,
  alertMinutes: 1440,
  details: 'Chapters 3 to 5',
  link: { kind: 'note', id: 'note-acids', title: 'Acids and bases' },
  revisionDaysBefore: [7, 3, 1],
  revisionMinute: 18 * 60,
});
const DUE = planned({ title: 'Revise due flashcards', minute: 20 * 60 + 30, repeat: 'daily', day: today, link: { kind: 'due', id: null, title: '' } });

function wrap(children: ReactNode) {
  return <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
  mockRouter.useLocalSearchParams.mockReturnValue({ day: inDays(2) });
  mockedReminders.listReminderTargets.mockResolvedValue([
    { kind: 'deck', id: 'deck-bio', title: 'Biology' },
    { kind: 'note', id: 'note-acids', title: 'Acids and bases' },
  ]);
  mockedReminders.addCalendarReminder.mockImplementation(async (_db, draft) => calendarReminder({ ...draft, id: `saved-${draft.title}` }));
  mockedReminders.planRevisionDays.mockResolvedValue(3);
});

describe('planning the calendar with StudyMe AI', () => {
  it('turns the student\'s words into reminders to check, and adds the ones kept', async () => {
    jest.mocked(runAi).mockResolvedValue({ reminders: [STUDY, EXAM, DUE], message: 'Here is your plan.', dropped: 1, usage } as never);
    await render(wrap(<PlanRemindersScreen />));

    await fireEvent.changeText(await screen.findByLabelText('What should go on your calendar?'), 'biology tomorrow at 5, chem exam in 12 days at 9 with revision');
    await fireEvent.press(screen.getByText('Plan it'));

    expect(await screen.findByText('Here is your plan.')).toBeOnTheScreen();
    expect(runAi).toHaveBeenCalledWith('plan_reminders', {
      request: 'biology tomorrow at 5, chem exam in 12 days at 9 with revision',
      today,
      now: expect.any(Number),
      day: inDays(2),
      things: [
        { kind: 'deck', id: 'deck-bio', title: 'Biology' },
        { kind: 'note', id: 'note-acids', title: 'Acids and bases' },
      ],
    });
    expect(screen.getByText('Study: Biology')).toBeOnTheScreen();
    expect(screen.getByText('Tomorrow 5:00 pm')).toBeOnTheScreen();
    expect(screen.getByText('Exam')).toBeOnTheScreen();
    expect(screen.getByText('Open note: Acids and bases')).toBeOnTheScreen();
    expect(screen.getByText(/^Revise on .+ at 6:00 pm$/)).toBeOnTheScreen();
    expect(screen.getByText('Reminds 1 day before')).toBeOnTheScreen();
    expect(screen.getByText('Chapters 3 to 5')).toBeOnTheScreen();
    expect(screen.getByText(/1 reminder on days that have passed was left out/)).toBeOnTheScreen();

    // Leave the daily one out.
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Add Revise due flashcards' }));
    await fireEvent.press(screen.getByText('Add 2 reminders to the calendar'));

    await waitFor(() => expect(mockRouter.router.dismissTo).toHaveBeenCalledWith({ pathname: '/calendar', params: { day: inDays(1) } }));
    expect(mockedReminders.addCalendarReminder).toHaveBeenCalledTimes(2);
    expect(mockedReminders.addCalendarReminder).toHaveBeenCalledWith(
      {},
      {
        kind: 'reminder',
        title: 'Study Biology',
        details: '',
        day: inDays(1),
        minute: 17 * 60,
        endMinute: null,
        repeat: 'none',
        repeatDays: [],
        untilDay: null,
        alertMinutes: 0,
        link: { kind: 'deck', id: 'deck-bio', title: 'Biology' },
      },
      { createdBy: AI_AUTHOR },
    );
    expect(mockedReminders.planRevisionDays).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ id: 'saved-Chemistry exam' }),
      [inDays(5), inDays(9), inDays(11)],
      { minute: 18 * 60, alertMinutes: 0 },
    );
    expect(refreshReminderAlerts).toHaveBeenCalledWith({}, { ask: true });
  });

  it('shows what the AI needs to know when it could not plan anything', async () => {
    jest.mocked(runAi).mockResolvedValue({ reminders: [], message: 'When is your exam?', dropped: 0, usage } as never);
    await render(wrap(<PlanRemindersScreen />));

    await fireEvent.press(await screen.findByRole('button', { name: 'Use example: Exam with revision' }));
    expect(screen.getByDisplayValue(/My chemistry exam is on Friday in three weeks/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Plan it'));

    expect(await screen.findByText('When is your exam?')).toBeOnTheScreen();
    expect(screen.queryByText(/to the calendar/)).toBeNull();
    expect(screen.getByText('Plan again')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Start over'));
    expect(screen.getByText('Plan it')).toBeOnTheScreen();
  });
});

describe('planning the calendar with ChatGPT or Claude', () => {
  it('builds a prompt with the phone\'s time zone, to copy or open in the AI app', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ via: 'external' });
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await render(wrap(<PlanRemindersScreen />));

    expect(screen.getByText('Connected: Claude')).toBeOnTheScreen();
    expect(screen.getByText('Copy prompt')).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Use example: Study every weekday' }));

    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const prompt =
      'Using StudyMeAI, put this on my StudyMe calendar: Remind me to study my Biology deck every weekday at 17:00 until the end of next month.' +
      ` My time zone is ${zone}. If a reminder is about one of my decks, notes or learning paths, make it open that. Then tell me what you added.`;
    expect(screen.getByLabelText('Your prompt')).toHaveTextContent(prompt);

    await fireEvent.press(screen.getByText('Copy prompt'));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(prompt);
    await fireEvent.press(screen.getByText('Open Claude'));
    expect(open).toHaveBeenCalledWith(`https://claude.ai/new?q=${encodeURIComponent(prompt)}`);
    expect(runAi).not.toHaveBeenCalled();
  });
});

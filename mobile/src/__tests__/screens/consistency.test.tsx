import { fireEvent, render, screen } from '@testing-library/react-native';

import ConsistencyScreen from '@/app/consistency';
import * as analytics from '@/data/analytics';
import * as goals from '@/data/goals';
import { addDays, dayKey } from '@/lib/dates';
import { mockRouter } from '@/test-utils/mock-router';
import { activity, studyData } from '@/test-utils/study-data';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/analytics', () => ({ loadStudyData: jest.fn() }));
jest.mock('@/data/goals', () => ({ saveGoals: jest.fn() }));
jest.mock('@/services/reminders', () => ({ remindersSupported: () => false, applyReminder: jest.fn() }));

const load = jest.mocked(analytics.loadStudyData);
const today = new Date();
const twoDays = () =>
  studyData({ activity: activity([dayKey(addDays(today, -1)), 8, 3900], [dayKey(today), 4, 300]) });

beforeEach(() => jest.clearAllMocks());

describe('Consistency screen', () => {
  it('shows streaks, regularity, score and goals', async () => {
    load.mockResolvedValue(twoDays());

    await render(<ConsistencyScreen />);

    expect(await screen.findByLabelText('Current streak: 2 days')).toBeOnTheScreen();
    expect(screen.getByLabelText('Last 7 days: studied 2 of 7 days')).toBeOnTheScreen();
    expect(screen.getByLabelText('Last 30 days: studied 2 of 30 days')).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Score: \d+ of 100$/)).toBeOnTheScreen();
    expect(screen.getByLabelText('Today: 33%')).toBeOnTheScreen(); // 5 of 15 minutes
    expect(screen.getByText(/Reminders work in the newest Android app/)).toBeOnTheScreen();
  });

  it('saves changed goals', async () => {
    load.mockResolvedValue(twoDays());
    await render(<ConsistencyScreen />);

    await fireEvent.press(await screen.findByText('Change goals'));
    await fireEvent.press(screen.getByLabelText('More: Minutes a day'));
    await fireEvent.press(screen.getByText('Save goals'));

    expect(goals.saveGoals).toHaveBeenCalledWith(expect.anything(), { dailyMinutes: 20, weeklyMinutes: 90, weeklyDays: 5 });
  });

  it('invites you to study when there is no history', async () => {
    load.mockResolvedValue(studyData());

    await render(<ConsistencyScreen />);

    await fireEvent.press(await screen.findByText('Go to flashcards'));
    expect(mockRouter.router.navigate).toHaveBeenCalledWith('/flashcards');
  });

  it('says when the history could not be read, and tries again', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    load.mockRejectedValueOnce(new Error('disk')).mockResolvedValue(twoDays());
    await render(<ConsistencyScreen />);

    await fireEvent.press(await screen.findByText('Try again'));

    expect(await screen.findByLabelText('Current streak: 2 days')).toBeOnTheScreen();
  });
});

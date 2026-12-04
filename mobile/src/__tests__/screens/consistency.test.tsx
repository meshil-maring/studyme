import { fireEvent, render, screen } from '@testing-library/react-native';

import ConsistencyScreen from '@/app/consistency';
import * as analytics from '@/data/analytics';
import { addDays, dayKey } from '@/lib/dates';
import { mockRouter } from '@/test-utils/mock-router';
import { activity, studyData } from '@/test-utils/study-data';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/analytics', () => ({ loadStudyData: jest.fn() }));

const load = jest.mocked(analytics.loadStudyData);
const today = new Date();
const twoDays = () =>
  studyData({ activity: activity([dayKey(addDays(today, -1)), 8, 3900], [dayKey(today), 4, 600]) });

beforeEach(() => jest.clearAllMocks());

describe('Consistency screen', () => {
  it('shows streaks, regularity, score and goals', async () => {
    load.mockResolvedValue(twoDays());

    await render(<ConsistencyScreen />);

    // Yesterday reached the daily goal; today (10 of 30 minutes) doesn't count yet.
    expect(await screen.findByLabelText('Current streak: 1 day')).toBeOnTheScreen();
    expect(screen.getByLabelText('Last 7 days: studied 2 of 7 days')).toBeOnTheScreen();
    expect(screen.getByLabelText('Last 30 days: studied 2 of 30 days')).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Score: \d+ of 100$/)).toBeOnTheScreen();
    expect(screen.getByLabelText('Today: 33%')).toBeOnTheScreen(); // 10 of the default 30 minutes
    // The calendar reads today against the same goal.
    expect(screen.getByText('10 min · 4 cards · 20 min to go')).toBeOnTheScreen();
  });

  it('sends you to Study settings to change the goals and reminder', async () => {
    load.mockResolvedValue(twoDays());
    await render(<ConsistencyScreen />);

    await fireEvent.press(await screen.findByText('Change goals and reminder'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/progress/settings');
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

    expect(await screen.findByLabelText('Current streak: 1 day')).toBeOnTheScreen();
  });
});

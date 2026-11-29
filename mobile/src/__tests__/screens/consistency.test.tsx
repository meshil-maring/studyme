import { fireEvent, render, screen } from '@testing-library/react-native';

import ConsistencyScreen from '@/app/consistency';
import * as activity from '@/data/activity';
import { addDays, dayKey } from '@/lib/dates';
import { mockRouter } from '@/test-utils/mock-router';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/activity', () => ({ listActivity: jest.fn() }));

const mockedActivity = jest.mocked(activity);

beforeEach(() => jest.clearAllMocks());

describe('Consistency screen', () => {
  it('shows streaks, totals and records', async () => {
    const today = new Date();
    mockedActivity.listActivity.mockResolvedValue([
      { day: dayKey(addDays(today, -1)), cards: 8, seconds: 3900 },
      { day: dayKey(today), cards: 4, seconds: 300 },
    ]);

    await render(<ConsistencyScreen />);

    expect(await screen.findByLabelText('Current streak: 2 days')).toBeOnTheScreen();
    expect(screen.getByLabelText('Last 7 days: studied 2 of 7 days')).toBeOnTheScreen();
    expect(screen.getByLabelText('Last 30 days: studied 2 of 30 days')).toBeOnTheScreen();
    expect(screen.getByText('35 min')).toBeOnTheScreen(); // time per study day
    expect(screen.getByText('Longest study day')).toBeOnTheScreen();
    expect(screen.getByText('8 cards')).toBeOnTheScreen(); // most cards in a day
  });

  it('switches the weekly chart to cards', async () => {
    mockedActivity.listActivity.mockResolvedValue([{ day: dayKey(new Date()), cards: 6, seconds: 600 }]);

    await render(<ConsistencyScreen />);
    expect(await screen.findByLabelText('This week: 10 min')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Cards'));
    expect(screen.getByLabelText('This week: 6 cards')).toBeOnTheScreen();
  });

  it('invites you to study when there is no history', async () => {
    mockedActivity.listActivity.mockResolvedValue([]);

    await render(<ConsistencyScreen />);

    await fireEvent.press(await screen.findByText('Go to flashcards'));
    expect(mockRouter.router.navigate).toHaveBeenCalledWith('/flashcards');
  });
});

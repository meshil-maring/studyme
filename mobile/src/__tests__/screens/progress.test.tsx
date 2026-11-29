import { fireEvent, render, screen } from '@testing-library/react-native';

import StatsOverview from '@/app/stats';
import AchievementsScreen from '@/app/progress/achievements';
import DeckStatsScreen from '@/app/progress/deck/[id]';
import FlashcardStatsScreen from '@/app/progress/flashcards';
import InsightsScreen from '@/app/progress/insights';
import ReportsScreen from '@/app/progress/reports';
import StudyStatsScreen from '@/app/progress/study';
import SubjectsScreen from '@/app/progress/subjects';
import * as analytics from '@/data/analytics';
import { addDays, dayKey } from '@/lib/dates';
import { mockRouter } from '@/test-utils/mock-router';
import { activity, card, deck, review, studyData, timeSpent } from '@/test-utils/study-data';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/analytics', () => ({ loadStudyData: jest.fn() }));

const load = jest.mocked(analytics.loadStudyData);
const today = new Date();
const key = (offset: number) => dayKey(addDays(today, offset));

const history = () =>
  studyData({
    activity: activity([key(-1), 12, 3900], [key(0), 4, 300]),
    decks: [deck('d1', 'Biology', false, 4200)],
    cards: [card('c1'), card('c2')],
    reviews: [review(key(-1), 'hard', 'c1'), review(key(0), 'ok', 'c2')],
    time: [timeSpent(`s1:d1:${key(-1)}`, key(-1), 3900)],
  });

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.useLocalSearchParams.mockReturnValue({ id: 'd1' });
  load.mockResolvedValue(history());
});

describe('progress screens', () => {
  it('gives an overview and links to each section', async () => {
    await render(<StatsOverview />);

    expect(await screen.findByLabelText('Current Streak: 2 Days')).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Daily goal: 5 of 15 minutes$/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Study Statistics'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/progress/study');
    await fireEvent.press(screen.getByText('View Plan'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/progress/insights');
  });

  it('changes what the tiles count when another period is picked', async () => {
    load.mockResolvedValue(studyData({ activity: activity([key(0), 4, 5400]) }));
    await render(<StatsOverview />);
    expect(await screen.findByLabelText('Study Time: 1.5 h')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Period: This Week'));
    await fireEvent.press(screen.getByText('This Year'));

    expect(screen.getByLabelText('Period: This Year')).toBeOnTheScreen();
    expect(screen.getByLabelText('Cards Reviewed: 4')).toBeOnTheScreen();
    expect(screen.getByLabelText('Review Accuracy: —')).toBeOnTheScreen(); // nothing invented
  });

  it('shows zeros, not made-up figures, before any study', async () => {
    load.mockResolvedValue(studyData());
    await render(<StatsOverview />);

    expect(await screen.findByLabelText('Current Streak: 0 Days')).toBeOnTheScreen();
    expect(screen.getByText('Study a few cards and your first insight will appear here.')).toBeOnTheScreen();
  });

  it('switches study statistics between periods', async () => {
    await render(<StudyStatsScreen />);

    await fireEvent.press(await screen.findByText('Year'));
    expect(screen.getByText(String(today.getFullYear()))).toBeOnTheScreen();
    expect(screen.getByText('Longest study day')).toBeOnTheScreen();
    expect(screen.getByText('Time by subject')).toBeOnTheScreen();
  });

  it('shows flashcard statistics and offers the due cards', async () => {
    await render(<FlashcardStatsScreen />);

    expect(await screen.findByLabelText('Unique cards reviewed: 2')).toBeOnTheScreen();
    expect(screen.getByText('Needs 10 more')).toBeOnTheScreen(); // no made-up retention
    await fireEvent.press(screen.getByText('Revise 1 due card'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/revise', params: { due: '1' } });
  });

  it('opens a subject', async () => {
    await render(<SubjectsScreen />);

    await fireEvent.press((await screen.findAllByText('Biology')).at(-1)!);
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/progress/deck/[id]', params: { id: 'd1' } });
  });

  it('shows one subject, and says when it has been deleted', async () => {
    const view = await render(<DeckStatsScreen />);
    expect(await screen.findByLabelText('Accuracy: 50%')).toBeOnTheScreen();
    await view.unmount();

    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'gone' });
    await render(<DeckStatsScreen />);
    expect(await screen.findByText('This deck has been deleted.')).toBeOnTheScreen();
  });

  it('shows badges earned and not yet earned', async () => {
    await render(<AchievementsScreen />);

    expect(await screen.findByLabelText(/^First study session: earned/)).toBeOnTheScreen();
    expect(screen.getByLabelText('7-day streak: 2 of 7')).toBeOnTheScreen();
  });

  it('switches between weekly and monthly reports', async () => {
    await render(<ReportsScreen />);

    await fireEvent.press(await screen.findByText('Monthly'));
    expect(screen.getByText('Cards newly mastered')).toBeOnTheScreen();
  });

  it('plans the day from measured study, saying no AI is used', async () => {
    await render(<InsightsScreen />);

    expect(await screen.findByText(/No AI is used on this screen/)).toBeOnTheScreen();
    expect(screen.getByText('Revise 1 card due today')).toBeOnTheScreen();
    expect(screen.getByText('An estimate appears after 14 days of history.')).toBeOnTheScreen();
  });

  it('copes with no history at all', async () => {
    load.mockResolvedValue(studyData());
    await render(<SubjectsScreen />);
    expect(await screen.findByText('Create a deck to see your subjects here.')).toBeOnTheScreen();
  });
});

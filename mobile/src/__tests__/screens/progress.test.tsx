import { fireEvent, render, screen } from '@testing-library/react-native';

import StatsOverview from '@/app/stats';
import AchievementsScreen from '@/app/progress/achievements';
import DeckStatsScreen from '@/app/progress/deck/[id]';
import FlashcardStatsScreen from '@/app/progress/flashcards';
import InsightsScreen from '@/app/progress/insights';
import ReportsScreen from '@/app/progress/reports';
import StudyStatsScreen from '@/app/progress/study';
import SubjectsScreen from '@/app/progress/subjects';
import QuizStatsScreen from '@/app/progress/quizzes';
import * as analytics from '@/data/analytics';
import * as quizData from '@/data/quizzes';
import type { QuizAttempt, QuizQuestion } from '@/lib/quiz';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { fetchAiStatus, runAi } from '@/services/ai-api';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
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
jest.mock('@/data/quizzes', () => ({ loadQuizData: jest.fn() }));
jest.mock('@/providers/account-context', () => ({ useAccount: jest.fn(), useOptionalAccount: jest.fn(), useSyncVersion: () => 0 }));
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

const QUESTIONS: QuizQuestion[] = Array.from({ length: 10 }, (_, i) => ({
  id: `q${i + 1}`,
  type: 'true_false' as const,
  question: `Q${i + 1}`,
  answer: true,
  explanation: '',
}));
const attempt = (id: string, finishedAt: string, right: number, mode: 'all' | 'wrong' = 'all'): QuizAttempt => ({
  id,
  quizId: 'z1',
  mode,
  responses: QUESTIONS.map((q, i) => ({ questionId: q.id, given: true, mark: i < right ? 'correct' : 'wrong' })),
  score: right,
  total: 10,
  startedAt: finishedAt,
  finishedAt,
});
const QUIZ = {
  id: 'z1',
  title: 'Cells quiz',
  source: { kind: 'note' as const, id: 'n1', title: 'Cells' },
  difficulty: 'medium' as const,
  questions: QUESTIONS,
  createdBy: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const quizzesTaken = () => ({
  quizzes: [QUIZ],
  attempts: [attempt('a2', addDays(today, 0).toISOString(), 5), attempt('a1', addDays(today, -2).toISOString(), 3)],
});
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };
const withQueries = (children: React.ReactNode) => <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.useLocalSearchParams.mockReturnValue({ id: 'd1' });
  load.mockResolvedValue(history());
  jest.mocked(quizData.loadQuizData).mockResolvedValue({ quizzes: [], attempts: [] });
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
});

describe('progress screens', () => {
  it('gives an overview and links to each section', async () => {
    await render(<StatsOverview />);

    // Yesterday reached the daily goal; today's 5 minutes don't count yet.
    expect(await screen.findByLabelText(/^Current Streak: 1 Day$/i)).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Daily goal: 5 of 30 minutes$/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Study Statistics'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/progress/study');
    await fireEvent.press(screen.getByText('View Plan'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/progress/insights');
  });

  it('opens Study settings from the Settings button and the Daily Goal box', async () => {
    await render(<StatsOverview />);

    await fireEvent.press(await screen.findByLabelText(/^Daily goal: /));
    await fireEvent.press(screen.getByLabelText('Study settings'));
    expect(mockRouter.router.push.mock.calls).toEqual([['/progress/settings'], ['/progress/settings']]);
  });

  it('caps the weekly rise after a near-empty week', async () => {
    // A minute on this day last week, three hours today: +17,900%, shown as 999%+.
    load.mockResolvedValue(studyData({ activity: activity([key(-7), 0, 60], [key(0), 0, 3 * 3600]) }));
    await render(<StatsOverview />);

    expect(await screen.findByLabelText('Over 999% more than this time last week')).toHaveTextContent('↑ 999%+');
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
    expect(screen.getByLabelText('7-day streak: 1 of 7')).toBeOnTheScreen();
    // The long goals, a nudge for today, and the rules.
    expect(screen.getByText(/^Unbreakable · 0 of 8/)).toBeOnTheScreen();
    expect(screen.getByLabelText('Unbreakable: 365-day streak: 1 of 365')).toBeOnTheScreen();
    expect(screen.getByText('Study 25 more minutes today to count for your streak: +6 XP streak bonus.')).toBeOnTheScreen();
    expect(screen.getByText('How to earn XP')).toBeOnTheScreen();
  });

  it('switches between weekly and monthly reports', async () => {
    await render(<ReportsScreen />);

    await fireEvent.press(await screen.findByText('Monthly'));
    expect(screen.getByText('Cards newly mastered')).toBeOnTheScreen();
  });

  it('plans the day from measured study, saying only the explain part uses AI', async () => {
    await render(withQueries(<InsightsScreen />));

    expect(await screen.findByText(/Only the “Explain with AI” part uses AI/)).toBeOnTheScreen();
    expect(screen.getByText('Revise 1 card due today')).toBeOnTheScreen();
    expect(screen.getByText('An estimate appears after 14 days of history.')).toBeOnTheScreen();
    expect(screen.getByText('Learning overview')).toBeOnTheScreen();
    expect(screen.getByText('Weekly insights')).toBeOnTheScreen();
  });

  it('puts quiz results among the weak topics, with a retry, and explains the numbers with AI', async () => {
    jest.mocked(quizData.loadQuizData).mockResolvedValue(quizzesTaken());
    jest.mocked(runAi).mockResolvedValue({ summary: 'Cells is at 40%.', suggestions: ['Retry the Cells quiz.'], usage: { used: 1, limit: 30, left: 29 } } as never);
    await render(withQueries(<InsightsScreen />));

    // 8 of 20 answers right: under 60% with 10+ answers.
    expect(await screen.findByText('Quizzes · 20 quiz questions')).toBeOnTheScreen();
    // The topic's score, and this week's quiz score.
    expect(screen.getAllByText('40%')).toHaveLength(2);
    expect(screen.getByText('Retry 5 questions in Cells quiz')).toBeOnTheScreen();
    expect(screen.getByText('30% → 50%')).toBeOnTheScreen();

    await fireEvent.press(await screen.findByText('Explain my progress'));
    const stats = (jest.mocked(runAi).mock.calls[0][1] as { stats: { weak: { name: string; percent: number }[] } }).stats;
    expect(stats.weak).toEqual([expect.objectContaining({ name: 'Cells', percent: 40 })]);
    expect(await screen.findByText('Cells is at 40%.')).toBeOnTheScreen();
    expect(screen.getByText('• Retry the Cells quiz.')).toBeOnTheScreen();
  });

  it('shows quiz statistics by topic, with improvement, leaving out retries', async () => {
    jest.mocked(quizData.loadQuizData).mockResolvedValue({
      ...quizzesTaken(),
      attempts: [...quizzesTaken().attempts, attempt('r1', today.toISOString(), 1, 'wrong')],
    });
    await render(<QuizStatsScreen />);
    expect(await screen.findByLabelText(/Quizzes taken: 2/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/Average score: 40%/)).toBeOnTheScreen();
    expect(screen.getByLabelText(/Best score: 50%/)).toBeOnTheScreen();
    expect(screen.getByText('Needs work · 20 questions')).toBeOnTheScreen();
    expect(screen.getByText('30% → 50%')).toBeOnTheScreen();
  });

  it('opens quiz statistics from the overview', async () => {
    await render(<StatsOverview />);
    await fireEvent.press(await screen.findByText('Quiz Statistics'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/progress/quizzes');
  });

  it('copes with no history at all', async () => {
    load.mockResolvedValue(studyData());
    await render(<SubjectsScreen />);
    expect(await screen.findByText('Create a deck to see your subjects here.')).toBeOnTheScreen();
  });
});

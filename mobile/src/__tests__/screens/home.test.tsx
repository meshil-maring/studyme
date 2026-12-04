import { fireEvent, render, screen } from '@testing-library/react-native';

import HomeScreen from '@/app/(tabs)/index';
import * as activity from '@/data/activity';
import * as decks from '@/data/decks';
import * as notes from '@/data/notes';
import { addDays, dayKey } from '@/lib/dates';
import type { DeckWithCount } from '@/data/types';
import { mockRouter } from '@/test-utils/mock-router';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
// Keep the real pickContinueDeck; only the database calls are mocked.
jest.mock('@/data/decks', () => ({
  ...jest.requireActual('@/data/decks'),
  listDecks: jest.fn(),
}));

jest.mock('@/data/activity', () => ({ listActivity: jest.fn() }));
jest.mock('@/data/notes', () => ({ getLastReadNote: jest.fn() }));
jest.mock('@/data/goals', () => ({ listGoals: jest.fn(async () => []) }));
jest.mock('@/data/analytics', () => ({
  loadStudyData: jest.fn(async () => jest.requireActual('@/test-utils/study-data').studyData()),
}));

const mockedDecks = jest.mocked(decks);
const mockedActivity = jest.mocked(activity);
const mockedNotes = jest.mocked(notes);

function deck(overrides: Partial<DeckWithCount>): DeckWithCount {
  return {
    id: 'deck-1',
    name: 'Biology',
    description: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    lastStudiedAt: null,
    studySeconds: 0,
    cardCount: 0,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockedActivity.listActivity.mockResolvedValue([]);
  mockedNotes.getLastReadNote.mockResolvedValue(null);
});

describe('Home screen', () => {
  it('shows the level and links to where the XP came from', async () => {
    mockedDecks.listDecks.mockResolvedValue([]);
    await render(<HomeScreen />);
    expect(await screen.findByText('Study 30 minutes today to count for your streak: +3 XP streak bonus.')).toBeOnTheScreen();
    fireEvent.press(screen.getByLabelText(/^Level 1, 0 XP/));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/progress/achievements');
  });

  it('continues the most recently studied deck', async () => {
    mockedDecks.listDecks.mockResolvedValue([
      deck({ id: 'maths', name: 'Maths', cardCount: 5 }),
      deck({ id: 'chem', name: 'Chemistry', cardCount: 12, lastStudiedAt: '2026-02-01T00:00:00.000Z' }),
    ]);

    await render(<HomeScreen />);

    expect(await screen.findByText('12 flashcards')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Continue studying Chemistry'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({
      pathname: '/study/[id]',
      params: { id: 'chem' },
    });
  });

  it('continues the note read last when it was opened after the last deck studied', async () => {
    mockedDecks.listDecks.mockResolvedValue([
      deck({ id: 'chem', name: 'Chemistry', cardCount: 12, lastStudiedAt: '2026-02-01T00:00:00.000Z' }),
    ]);
    mockedNotes.getLastReadNote.mockResolvedValue({
      note: {
        id: 'n1',
        folderId: 'f1',
        title: 'Photosynthesis',
        style: 'cornell',
        body: '',
        rows: [],
        summary: '',
        createdBy: null,
        favoritedAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        deletedAt: null,
      },
      readAt: '2026-02-02T00:00:00.000Z',
      folder: 'Class 10 / Biology',
    });

    await render(<HomeScreen />);

    expect(await screen.findByText('Cornell note · Class 10 / Biology')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Continue studying Chemistry')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Continue reading Photosynthesis'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n1' } });
  });

  it('continues the deck when it was studied after the last note read', async () => {
    mockedDecks.listDecks.mockResolvedValue([
      deck({ id: 'chem', name: 'Chemistry', cardCount: 12, lastStudiedAt: '2026-02-03T00:00:00.000Z' }),
    ]);
    mockedNotes.getLastReadNote.mockResolvedValue({
      note: { id: 'n1', title: 'Photosynthesis', style: 'plain' } as notes.LastReadNote['note'],
      readAt: '2026-02-02T00:00:00.000Z',
      folder: '',
    });

    await render(<HomeScreen />);

    expect(await screen.findByLabelText('Continue studying Chemistry')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Continue reading Photosynthesis')).toBeNull();
  });

  it('shows decks as subjects and opens one', async () => {
    mockedDecks.listDecks.mockResolvedValue([deck({ id: 'phys', name: 'Physics', cardCount: 2 })]);

    await render(<HomeScreen />);

    await fireEvent.press(await screen.findByLabelText('Open subject Physics'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({
      pathname: '/deck/[id]',
      params: { id: 'phys' },
    });
  });

  it('suggests creating a deck when there is nothing to study', async () => {
    mockedDecks.listDecks.mockResolvedValue([]);

    await render(<HomeScreen />);

    await fireEvent.press(await screen.findByText('Nothing to study yet'));
    expect(mockRouter.router.navigate).toHaveBeenCalledWith({
      pathname: '/flashcards',
      params: { new: 'deck' },
    });
  });

  it('opens the AI tools from the Ask AI bar', async () => {
    mockedDecks.listDecks.mockResolvedValue([]);

    await render(<HomeScreen />);
    await screen.findByText('Nothing to study yet');

    await fireEvent.press(screen.getByText('Ask AI to make notes or flashcards...'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/ai');
  });

  it('shows the day streak and best streak, counting days the daily goal was reached', async () => {
    mockedDecks.listDecks.mockResolvedValue([]);
    const today = new Date();
    const goal = 30 * 60; // the default daily goal
    mockedActivity.listActivity.mockResolvedValue([
      { day: dayKey(addDays(today, -10)), cards: 3, seconds: goal },
      { day: dayKey(addDays(today, -9)), cards: 3, seconds: goal },
      { day: dayKey(addDays(today, -8)), cards: 3, seconds: goal },
      { day: dayKey(addDays(today, -7)), cards: 3, seconds: goal },
      { day: dayKey(addDays(today, -1)), cards: 5, seconds: goal },
      { day: dayKey(today), cards: 12, seconds: goal },
    ]);

    await render(<HomeScreen />);

    expect(await screen.findByText('2-day streak')).toBeOnTheScreen();
    expect(screen.getByText('4 days')).toBeOnTheScreen(); // best
    expect(screen.getByText('Daily goal reached: today counts. Nice work!')).toBeOnTheScreen();
  });

  it("doesn't count a day short of the daily goal, and says how much is left", async () => {
    mockedDecks.listDecks.mockResolvedValue([]);
    const today = new Date();
    mockedActivity.listActivity.mockResolvedValue([
      { day: dayKey(addDays(today, -1)), cards: 50, seconds: 20 * 60 },
      { day: dayKey(today), cards: 0, seconds: 12 * 60 },
    ]);

    await render(<HomeScreen />);

    expect(await screen.findByText('0-day streak')).toBeOnTheScreen();
    expect(screen.getByText('18 more minutes today to start a streak')).toBeOnTheScreen();
  });

  it('opens the study stats from the Consistency section', async () => {
    mockedDecks.listDecks.mockResolvedValue([]);

    await render(<HomeScreen />);

    await fireEvent.press(await screen.findByText('0-day streak'));
    await fireEvent.press(screen.getByLabelText('See all Consistency'));
    expect(mockRouter.router.push.mock.calls).toEqual([['/consistency'], ['/stats']]);
  });

  it('shows how long you studied on the day you tap', async () => {
    mockedDecks.listDecks.mockResolvedValue([]);
    const today = new Date();
    mockedActivity.listActivity.mockResolvedValue([
      { day: dayKey(addDays(today, -1)), cards: 8, seconds: 3900 },
      { day: dayKey(today), cards: 3, seconds: 600 },
    ]);

    await render(<HomeScreen />);
    await screen.findByText('1-day streak'); // today is short of the goal so far
    await fireEvent(screen.getByTestId('activity-heatmap'), 'layout', {
      nativeEvent: { layout: { width: 400, height: 200 } },
    });

    // Today is shown until another day is tapped.
    expect(screen.getByText('10 min · 3 cards')).toBeOnTheScreen();
    expect(screen.getByText('2 of', { exact: false })).toHaveTextContent(/1 h 15 min/);

    await fireEvent.press(screen.getByLabelText('Yesterday: 1 h 05 min · 8 cards'));
    expect(screen.getByText('Yesterday')).toBeOnTheScreen();
    expect(screen.getByText('1 h 05 min · 8 cards')).toBeOnTheScreen();
  });

  it('invites starting a streak when there is no study yet', async () => {
    mockedDecks.listDecks.mockResolvedValue([]);

    await render(<HomeScreen />);

    expect(await screen.findByText('Study 30 minutes a day to start a streak')).toBeOnTheScreen();
  });
});

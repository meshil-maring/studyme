import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { RecallKeeper } from '@/components/notifications/recall-keeper';
import * as cards from '@/data/cards';
import type { FavoriteCard } from '@/data/types';
import { recallsChanged } from '@/lib/recall-events';
import { mockRouter } from '@/test-utils/mock-router';

let mockPath = '/';
jest.mock('expo-router', () => ({
  ...jest.requireActual('@/test-utils/mock-router').mockRouter,
  usePathname: () => mockPath,
}));
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/data/cards');
jest.mock('@/services/notifications', () => ({
  browserNotifications: () => undefined,
  refreshRecallAlerts: jest.fn(() => Promise.resolve('ok')),
}));

const mockedCards = jest.mocked(cards);

function recallCard(id: string, front: string, at: number): FavoriteCard {
  return {
    id,
    deckId: 'deck-1',
    deckName: 'Physics',
    groupId: null,
    front,
    back: 'Answer',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    favoritedAt: null,
    rating: null,
    ratedAt: null,
    recallAt: new Date(at).toISOString(),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockPath = '/';
});

afterEach(() => {
  jest.useRealTimers();
});

/** Lets the keeper read the cards (a resolved promise) and draw. */
const settle = () => act(async () => {});

describe('RecallKeeper', () => {
  it('shows nothing until a card is due, then reminds when its time comes', async () => {
    const card = recallCard('c1', 'What is its resistance?', Date.now() + 60_000);
    mockedCards.listRecallCards.mockResolvedValue([card]);

    await render(<RecallKeeper />);
    await settle();
    expect(screen.queryByText('Time to recall')).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(61_000);
    });
    await settle();
    expect(screen.getByText('Time to recall')).toBeOnTheScreen();
    expect(screen.getByText('What is its resistance?')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Recall now' }));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/study/deck-1?cards=c1');
    expect(screen.queryByText('Time to recall')).toBeNull();
  });

  it('puts several due cards in one reminder, and snoozes them for 10 minutes', async () => {
    const past = Date.now() - 1000;
    mockedCards.listRecallCards.mockResolvedValue([recallCard('c1', 'A', past), recallCard('c2', 'B', past)]);

    await render(<RecallKeeper />);
    await settle();
    expect(screen.getByText('2 cards to recall')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Snooze 10 minutes' }));
    await settle();
    const later = (Date.now() + 10 * 60_000) / 1000;
    for (const id of ['c1', 'c2']) {
      const call = mockedCards.setRecall.mock.calls.find((c) => c[1] === id)!;
      expect(new Date(call[2] as string).getTime() / 1000).toBeCloseTo(later, -1);
    }
    expect(screen.queryByText('2 cards to recall')).toBeNull();
  });

  it('waits while studying, and shows once the study screen is left', async () => {
    mockPath = '/study/deck-1';
    mockedCards.listRecallCards.mockResolvedValue([recallCard('c1', 'A', Date.now() - 1000)]);

    const view = await render(<RecallKeeper />);
    await settle();
    expect(screen.queryByText('Time to recall')).toBeNull();

    mockPath = '/';
    await view.rerender(<RecallKeeper />);
    await settle();
    expect(screen.getByText('Time to recall')).toBeOnTheScreen();
  });

  it('looks again when a recall is set, and drops cards no longer waiting', async () => {
    mockedCards.listRecallCards.mockResolvedValue([recallCard('c1', 'A', Date.now() - 1000)]);
    await render(<RecallKeeper />);
    await settle();
    expect(screen.getByText('Time to recall')).toBeOnTheScreen();

    // Studied somewhere else: its recall is gone.
    mockedCards.listRecallCards.mockResolvedValue([]);
    await act(async () => {
      recallsChanged();
    });
    await settle();
    expect(screen.queryByText('Time to recall')).toBeNull();
  });
});

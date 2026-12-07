import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import RecallScreen from '@/app/recall';
import * as cards from '@/data/cards';
import type { FavoriteCard } from '@/data/types';
import { mockRouter } from '@/test-utils/mock-router';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/data/cards');
jest.mock('@/services/notifications', () => ({ refreshRecallAlerts: jest.fn(() => Promise.resolve('ok')) }));

const mockedCards = jest.mocked(cards);

function recallCard(id: string, front: string, minutesFromNow: number): FavoriteCard {
  return {
    id,
    deckId: 'deck-1',
    deckName: 'Biology',
    groupId: null,
    front,
    back: 'Answer',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    favoritedAt: null,
    rating: null,
    ratedAt: null,
    recallAt: new Date(Date.now() + minutesFromNow * 60_000).toISOString(),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('Recall screen', () => {
  it('says how to use it when nothing is waiting', async () => {
    mockedCards.listRecallCards.mockResolvedValue([]);
    await render(<RecallScreen />);
    expect(await screen.findByText('Nothing to recall')).toBeOnTheScreen();
  });

  it('lists cards ready now and those to come by day, and studies the ready ones', async () => {
    mockedCards.listRecallCards.mockResolvedValue([
      recallCard('c1', 'What is ATP?', -2),
      recallCard('c2', 'Name the organelle', 3 * 24 * 60),
    ]);

    await render(<RecallScreen />);

    expect(await screen.findByText('Ready to recall')).toBeOnTheScreen();
    expect(screen.getByText('What is ATP?')).toBeOnTheScreen();
    expect(screen.getByText('Name the organelle')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Recall now (1)'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/revise', params: { recall: '1' } });
  });

  it('moves a card to another day and time', async () => {
    mockedCards.listRecallCards.mockResolvedValue([recallCard('c1', 'What is ATP?', 2 * 24 * 60)]);
    await render(<RecallScreen />);

    await fireEvent.press(await screen.findByLabelText('Change when What is ATP? comes back'));
    await fireEvent.press(screen.getByRole('radio', { name: 'Tomorrow' }));
    await fireEvent.press(screen.getByText('Move it'));

    await waitFor(() => expect(mockedCards.setRecall).toHaveBeenCalledWith(expect.anything(), 'c1', expect.any(String)));
    const at = new Date(mockedCards.setRecall.mock.calls[0][2] as string);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect(at.toDateString()).toBe(tomorrow.toDateString());
  });

  it('stops recalling a card', async () => {
    mockedCards.listRecallCards.mockResolvedValueOnce([recallCard('c1', 'What is ATP?', 10)]).mockResolvedValue([]);

    await render(<RecallScreen />);
    await fireEvent.press(await screen.findByLabelText('Stop recalling What is ATP?'));

    expect(mockedCards.setRecall).toHaveBeenCalledWith(expect.anything(), 'c1', null);
    await waitFor(() => expect(screen.getByText('Nothing to recall')).toBeOnTheScreen());
  });
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ReactNode } from 'react';

import AiCardsScreen from '@/app/ai-cards';
import CardCoachScreen from '@/app/card-coach';
import { loadStudyData } from '@/data/analytics';
import { createCard, getCard, listCards } from '@/data/cards';
import { createDeck, listDecks } from '@/data/decks';
import { newEventId, saveReview } from '@/data/events';
import { AI_AUTHOR } from '@/lib/ai';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { fetchAiStatus, runAi } from '@/services/ai-api';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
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

const usage = { used: 1, limit: 30, left: 29 };
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };
const wrap = (children: ReactNode) => <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;

let deckId: string;
let hardCard: string;
let easyCard: string;
beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  deckId = await createDeck(mockDb, { name: 'Parallel computing' });
  hardCard = await createCard(mockDb, deckId, { front: 'What is efficiency?', back: 'Speedup divided by p.' });
  easyCard = await createCard(mockDb, deckId, { front: 'What is speedup?', back: 'T1 / Tp' });
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
  await saveReview(mockDb, { id: newEventId(), cardId: hardCard, deckId, rating: 'hard' }, daysAgo(3));
  await saveReview(mockDb, { id: newEventId(), cardId: hardCard, deckId, rating: 'hard' }, daysAgo(2));
  await saveReview(mockDb, { id: newEventId(), cardId: easyCard, deckId, rating: 'easy' }, daysAgo(1));
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
});

describe('flashcard coach', () => {
  it('lists the hard cards from the reviews, with their answers and why they are hard', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ deckId });
    await render(wrap(<CardCoachScreen />));
    expect(await screen.findByText('What is efficiency?')).toBeTruthy();
    expect(await screen.findByText('Speedup divided by p.')).toBeTruthy();
    expect(screen.getByText('Hard 2 of 2 reviews')).toBeTruthy();
    expect(screen.queryByText('What is speedup?')).toBeNull();
    expect(screen.getByText('1 card is due today')).toBeTruthy();

    await fireEvent.press(screen.getByText('Study these'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/study/[id]', params: { id: deckId, cards: hardCard } });
    await fireEvent.press(screen.getByText('Make related cards'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/ai-cards', params: { mode: 'related', deckId, cardIds: hardCard } });
  });

  it('explains a hard card differently, and can add it to the card without touching its reviews', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ deckId });
    jest.mocked(runAi).mockResolvedValue({ text: 'Think of busy workers.', usage } as never);
    await render(wrap(<CardCoachScreen />));
    await fireEvent.press(await screen.findByLabelText('Explain differently: What is efficiency?'));
    await fireEvent.press(await screen.findByText('Analogy'));
    await fireEvent.press(screen.getByText('Explain'));
    expect(runAi).toHaveBeenCalledWith('explain_card', {
      front: 'What is efficiency?',
      back: 'Speedup divided by p.',
      deck: 'Parallel computing',
      style: 'analogy',
    });
    expect(await screen.findByText('Think of busy workers.')).toBeTruthy();

    const reviewsBefore = (await loadStudyData(mockDb)).reviews.length;
    await fireEvent.press(screen.getByText('Add to card'));
    await waitFor(async () => expect((await getCard(mockDb, hardCard))!.back).toContain('**Another way to see it:**\nThink of busy workers.'));
    expect((await getCard(mockDb, hardCard))!.front).toBe('What is efficiency?');
    expect((await loadStudyData(mockDb)).reviews.length).toBe(reviewsBefore);
  });

  it('says when nothing is hard', async () => {
    const empty = await createDeck(mockDb, { name: 'New' });
    mockRouter.useLocalSearchParams.mockReturnValue({ deckId: empty });
    await render(wrap(<CardCoachScreen />));
    expect(await screen.findByText(/Study some cards first/)).toBeTruthy();
  });
});

describe('AI cards', () => {
  it('makes related cards for hard ones, skipping what the deck has, and adds the ticked ones', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ mode: 'related', deckId, cardIds: hardCard });
    jest.mocked(runAi).mockResolvedValue({
      cards: [
        { front: 'What does E = 1 mean?', back: 'Every processor fully used.' },
        { front: 'Can E be above 1?', back: 'Not normally.' },
      ],
      usage,
    } as never);
    await render(wrap(<AiCardsScreen />));
    await fireEvent.press(await screen.findByText('Make cards'));
    expect(runAi).toHaveBeenCalledWith('related_cards', {
      deck: 'Parallel computing',
      weak: [{ front: 'What is efficiency?', back: 'Speedup divided by p.' }],
      existing: ['What is efficiency?', 'What is speedup?'],
      count: 5,
    });

    await fireEvent.press(await screen.findByLabelText('Include card 2'));
    await fireEvent.changeText(screen.getByLabelText('Card 1 back'), 'Every processor is fully used.');
    await fireEvent.press(screen.getByText('Add 1 card'));

    await waitFor(async () => expect(await listCards(mockDb, deckId)).toHaveLength(3));
    const added = (await listCards(mockDb, deckId)).find((c) => c.front === 'What does E = 1 mean?');
    expect(added).toMatchObject({ back: 'Every processor is fully used.', createdBy: AI_AUTHOR });
    // The hard card and its progress are untouched.
    expect((await getCard(mockDb, hardCard))!.back).toBe('Speedup divided by p.');
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/deck/[id]', params: { id: deckId } });
  });

  it('makes cards on a topic into a new deck named after it', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ mode: 'topic' });
    jest.mocked(runAi).mockResolvedValue({ cards: [{ front: 'What is a cell?', back: 'The unit of life.' }], usage } as never);
    await render(wrap(<AiCardsScreen />));
    await fireEvent.changeText(await screen.findByLabelText('Topic'), 'Cells');
    await fireEvent.changeText(screen.getByLabelText('Level (optional)'), 'Class 8');
    await fireEvent.press(screen.getByText('Make cards'));
    expect(runAi).toHaveBeenCalledWith('topic_cards', { topic: 'Cells', level: 'Class 8', count: 10, existing: [], instructions: undefined });
    await fireEvent.press(await screen.findByText('Add 1 card'));
    await waitFor(async () => expect((await listDecks(mockDb)).map((d) => d.name)).toContain('Cells'));
  });
});

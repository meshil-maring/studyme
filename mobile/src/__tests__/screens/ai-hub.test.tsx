import { fireEvent, render, screen } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ReactNode } from 'react';

import AiHubScreen from '@/app/ai';
import { createChat } from '@/data/assistant';
import { createNote } from '@/data/notes';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { fetchAiStatus } from '@/services/ai-api';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/providers/account-context', () => ({ useAccount: jest.fn(), useOptionalAccount: jest.fn() }));
jest.mock('@/services/auth-client', () => ({ authFetchOptions: jest.fn() }));
jest.mock('@/services/ai-api', () => {
  const actual = jest.requireActual('@/services/ai-api');
  const { useQuery } = jest.requireActual('@tanstack/react-query');
  const fetchAiStatus = jest.fn();
  return {
    ...actual,
    fetchAiStatus,
    useAiStatus: (userId: string | null) =>
      useQuery({ queryKey: actual.aiStatusKey(userId), queryFn: () => fetchAiStatus(), enabled: userId !== null }),
  };
});

const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };
const wrap = (children: ReactNode) => <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;

beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 4, limit: 30, left: 26 } });
});

describe('AI hub', () => {
  it('lists every AI tool, the AI credits left, and recent chats', async () => {
    await createChat(mockDb, { kind: 'all' }, 'What is speedup?');
    await render(wrap(<AiHubScreen />));

    expect(await screen.findByText('What is speedup?')).toBeTruthy();
    expect(await screen.findByText('26 of 30 AI credits left today')).toBeTruthy();
    for (const tool of ['Study assistant', 'Summarize', 'Make a quiz', 'Your quizzes', 'Flashcard coach', 'Cards on a topic', 'Make a note with AI', 'Type your handwriting', 'Learning insights']) {
      expect(screen.getByText(tool)).toBeTruthy();
    }

    await fireEvent.press(screen.getByText('Flashcard coach'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/card-coach');
    await fireEvent.press(screen.getByText('Cards on a topic'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/ai-cards', params: { mode: 'topic' } });
    await fireEvent.press(screen.getByText('What is speedup?'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/assistant/[id]', params: { id: expect.any(String) } });
  });

  it('asks which note to summarize, then opens the summarizer', async () => {
    const noteId = await createNote(mockDb, null, { title: 'Photosynthesis', style: 'plain', body: 'Light to sugar.' });
    await render(wrap(<AiHubScreen />));
    await fireEvent.press(await screen.findByText('Summarize'));
    await fireEvent.press(screen.getByText('One note…'));
    await fireEvent.press(await screen.findByText('Photosynthesis'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/summarize', params: { noteId } });
  });

  it('lists only handwritten notes to type out, then opens the note to type', async () => {
    await createNote(mockDb, null, { title: 'Photosynthesis', style: 'plain', body: 'Light to sugar.' });
    const drawn = await createNote(mockDb, null, { title: 'Cell diagram', style: 'handwritten', body: '{"strokes":[]}' });
    await render(wrap(<AiHubScreen />));
    await fireEvent.press(await screen.findByText('Type your handwriting'));
    expect(await screen.findByText('Cell diagram')).toBeTruthy();
    expect(screen.queryByText('Photosynthesis')).toBeNull();
    await fireEvent.press(screen.getByText('Cell diagram'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/handwriting-ai', params: { noteId: drawn, from: 'ai' } });
  });

  it('says when there is no handwritten note to type out', async () => {
    await createNote(mockDb, null, { title: 'Photosynthesis', style: 'plain', body: 'Light to sugar.' });
    await render(wrap(<AiHubScreen />));
    await fireEvent.press(await screen.findByText('Type your handwriting'));
    expect(await screen.findByText(/No handwritten notes yet/)).toBeTruthy();
  });

  it('asks a guest to sign in, still showing what the tools are', async () => {
    jest.mocked(useAccount).mockReturnValue({ user: null, isPending: false } as never);
    jest.mocked(useOptionalAccount).mockReturnValue({ user: null, isPending: false } as never);
    await render(wrap(<AiHubScreen />));
    expect(await screen.findByText('These tools need a free StudyMeAI account.')).toBeTruthy();
    expect(screen.getByText('Study assistant')).toBeTruthy();
    await fireEvent.press(screen.getByText('Sign in'));
    expect(mockRouter.router.push).toHaveBeenCalledWith('/account');
  });
});

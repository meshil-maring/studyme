import { fireEvent, render, screen } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ReactNode } from 'react';

import AssistantChatScreen from '@/app/assistant/[id]';
import AssistantChatsScreen from '@/app/assistant';
import { createChat, getChat, listChats, saveChatMessages } from '@/data/assistant';
import { createFolder } from '@/data/folders';
import { createNote, getNote, listNotesInside } from '@/data/notes';
import { AI_AUTHOR } from '@/lib/ai';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { AiRequestError, fetchAiStatus, runAi } from '@/services/ai-api';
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
jest.mock('@/providers/account-context', () => ({ useAccount: jest.fn(), useOptionalAccount: jest.fn() }));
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

let biology: string;
let cells: string;
beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  biology = await createFolder(mockDb, { parentId: null, name: 'Biology' });
  cells = await createNote(mockDb, biology, { title: 'Cells', style: 'plain', body: 'Every cell has a membrane and a nucleus.' });
  await createNote(mockDb, null, { title: 'Speedup', style: 'plain', body: 'Speedup is T1 over Tp.' });
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
});

async function ask(question: string) {
  await fireEvent.changeText(await screen.findByLabelText('Your question'), question);
  await fireEvent.press(screen.getByLabelText('Send'));
}

describe('study assistant chat', () => {
  it('answers about a note, says where the answer came from, and saves the chat', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'new', noteId: cells });
    jest.mocked(runAi).mockResolvedValue({ answer: 'Cells have a **nucleus**.', sources: ['N1'], basis: 'notes', usage } as never);
    await render(wrap(<AssistantChatScreen />));

    expect(await screen.findByLabelText('About: Cells. Change')).toBeTruthy();
    await ask('What is inside a cell?');

    expect(runAi).toHaveBeenCalledWith('chat', {
      messages: [{ role: 'user', content: 'What is inside a cell?' }],
      sources: [{ ref: 'N1', title: 'Cells', body: 'Every cell has a membrane and a nucleus.' }],
      scope: 'the note "Cells"',
    });
    expect(await screen.findByText('From your notes')).toBeTruthy();

    // The cited note opens from the answer.
    await fireEvent.press(screen.getByLabelText('Open note Cells'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: cells } });

    const [chat] = await listChats(mockDb);
    expect(chat).toMatchObject({ title: 'What is inside a cell?', scope: { kind: 'note', id: cells } });
    expect(chat.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(chat.messages[1]).toMatchObject({ sources: [{ noteId: cells, title: 'Cells' }], basis: 'notes' });
  });

  it('sends the conversation for a follow-up, and picks matching notes from all notes', async () => {
    const id = await createChat(mockDb, { kind: 'all' }, 'Speedup');
    await saveChatMessages(mockDb, id, [
      { id: 'q', role: 'user', content: 'What is speedup?', createdAt: '' },
      { id: 'a', role: 'assistant', content: 'T1 / Tp.', createdAt: '', basis: 'notes' },
    ]);
    mockRouter.useLocalSearchParams.mockReturnValue({ id });
    jest.mocked(runAi).mockResolvedValue({ answer: 'Like 4 cores, 3x faster.', sources: [], basis: 'general', usage } as never);
    await render(wrap(<AssistantChatScreen />));

    await ask('Give an example');
    const input = jest.mocked(runAi).mock.calls[0][1] as { messages: unknown[]; sources: { title: string }[] };
    expect(input.messages).toEqual([
      { role: 'user', content: 'What is speedup?' },
      { role: 'assistant', content: 'T1 / Tp.' },
      { role: 'user', content: 'Give an example' },
    ]);
    // "speedup" from the question before keeps the subject.
    expect(input.sources.map((s) => s.title)).toEqual(['Speedup']);
    expect(await screen.findByText('General knowledge, not from your notes')).toBeTruthy();
  });

  it("says plainly when the answer isn't in the notes", async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'new', folderId: biology });
    jest.mocked(runAi).mockResolvedValue({ answer: "This isn't in your notes.", sources: [], basis: 'not_found', usage } as never);
    await render(wrap(<AssistantChatScreen />));
    expect(await screen.findByLabelText('About: Biology. Change')).toBeTruthy();
    await ask('What is a black hole?');
    expect(await screen.findByText('Not found in your notes')).toBeTruthy();
  });

  it('saves an answer as a note in the folder the chat is about', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'new', folderId: biology });
    jest.mocked(runAi).mockResolvedValue({ answer: '## Membrane\nIt controls what enters.', sources: ['N1'], basis: 'notes', usage } as never);
    await render(wrap(<AssistantChatScreen />));
    await ask('What does the membrane do?');
    await fireEvent.press(await screen.findByText('Save as note'));
    expect(await screen.findByText('Saved · Open note')).toBeTruthy();

    const saved = (await listNotesInside(mockDb, biology)).find((n) => n.title === 'What does the membrane do?');
    expect(saved).toMatchObject({ body: '## Membrane\nIt controls what enters.', createdBy: AI_AUTHOR });
    expect(await getNote(mockDb, saved!.id)).not.toBeNull();
  });

  it('keeps the question when the AI fails, and can try again', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'new' });
    jest
      .mocked(runAi)
      .mockRejectedValueOnce(new AiRequestError('The AI is busy right now. Try again in a minute.', 429, usage))
      .mockResolvedValueOnce({ answer: 'Now it works.', sources: [], basis: 'general', usage } as never);
    await render(wrap(<AssistantChatScreen />));
    await ask('Hello?');
    expect(await screen.findByText(/busy right now/)).toBeTruthy();
    expect(screen.getByText('Hello?')).toBeTruthy();

    await fireEvent.press(screen.getByText('Try again'));
    expect(await screen.findByText('Now it works.')).toBeTruthy();
    const [chat] = await listChats(mockDb);
    expect((await getChat(mockDb, chat.id))!.messages.map((m) => m.content)).toEqual(['Hello?', 'Now it works.']);
  });
});

describe('study assistant chats list', () => {
  it('lists chats and starts a new one', async () => {
    await createChat(mockDb, { kind: 'folder', id: biology, name: 'Biology' }, 'Cell parts');
    await render(wrap(<AssistantChatsScreen />));
    expect(await screen.findByText('Cell parts')).toBeTruthy();
    expect(screen.getByText(/Biology · /)).toBeTruthy();
    await fireEvent.press(screen.getByText('New chat'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/assistant/[id]', params: { id: 'new' } });
  });
});

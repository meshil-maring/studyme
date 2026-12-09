import { fireEvent, render, screen } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ReactNode } from 'react';

import SummarizeScreen from '@/app/summarize';
import { createFolder } from '@/data/folders';
import { listNoteTabs } from '@/data/note-tabs';
import { createNote, getNote, listNotesInside } from '@/data/notes';
import { AI_AUTHOR } from '@/lib/ai';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { fetchAiStatus, runAi } from '@/services/ai-api';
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
    runAi: jest.fn(),
    useAiStatus: (userId: string | null) =>
      useQuery({ queryKey: actual.aiStatusKey(userId), queryFn: () => fetchAiStatus(), enabled: userId !== null }),
  };
});

const usage = { used: 1, limit: 30, left: 29 };
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };
const wrap = (children: ReactNode) => <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;

let folder: string;
let noteId: string;
beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  folder = await createFolder(mockDb, { parentId: null, name: 'Parallel computing' });
  noteId = await createNote(mockDb, folder, { title: 'Speedup', style: 'plain', body: 'Speedup S(p) = T(1) / T(p).' });
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
});

describe('Summarize', () => {
  it('summarizes a note in the chosen format and length, and saves it as a new note', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId });
    jest.mocked(runAi).mockResolvedValue({ body: '## Key concepts\n- **Speedup**', usage } as never);
    await render(wrap(<SummarizeScreen />));

    await fireEvent.press(await screen.findByLabelText(/^Exam preparation:/));
    await fireEvent.press(screen.getByText('Long'));
    await fireEvent.changeText(screen.getByLabelText('Anything else? (optional)'), 'Focus on formulas');
    await fireEvent.press(screen.getByText('Summarize'));

    expect(runAi).toHaveBeenCalledWith(
      'summarize',
      { title: 'Speedup', body: 'Speedup S(p) = T(1) / T(p).', format: 'exam', length: 'long', source: 'note', instructions: 'Focus on formulas' },
      { fresh: false },
    );
    expect(await screen.findByText('Check it before you save it. AI can make mistakes.')).toBeTruthy();

    await fireEvent.press(screen.getByText('Save as a new note'));
    const saved = (await listNotesInside(mockDb, folder)).find((n) => n.title === 'Speedup: Exam preparation');
    expect(saved).toMatchObject({ body: '## Key concepts\n- **Speedup**', createdBy: AI_AUTHOR, folderId: folder });
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: saved!.id } });
  });

  it('says when a summary is the one kept from before, and regenerates a fresh one', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId });
    jest
      .mocked(runAi)
      .mockResolvedValueOnce({ body: '- old', cached: true, usage } as never)
      .mockResolvedValueOnce({ body: '- new', usage } as never);
    await render(wrap(<SummarizeScreen />));
    await fireEvent.press(await screen.findByText('Summarize'));
    expect(await screen.findByText(/no AI credits used/)).toBeTruthy();

    await fireEvent.press(screen.getByText('Regenerate'));
    expect(jest.mocked(runAi).mock.calls[1][2]).toEqual({ fresh: true });
    expect(await screen.findByText('new')).toBeTruthy();
  });

  it('adds key points to the note as a Key points tab', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId });
    jest.mocked(runAi).mockResolvedValue({ body: '- One\n- Two', usage } as never);
    await render(wrap(<SummarizeScreen />));
    await fireEvent.press(await screen.findByLabelText(/^Key points:/));
    await fireEvent.press(screen.getByText('Summarize'));
    await fireEvent.press(await screen.findByText('Add as a tab on this note'));
    expect(await listNoteTabs(mockDb, noteId)).toMatchObject([{ kind: 'key_points', title: 'Key points', body: '- One\n- Two', createdBy: AI_AUTHOR }]);
    expect(mockRouter.router.back).toHaveBeenCalled();
    expect(await getNote(mockDb, noteId)).toMatchObject({ body: 'Speedup S(p) = T(1) / T(p).' });
  });

  it("summarizes a folder's notes together as a chapter", async () => {
    await createNote(mockDb, folder, { title: 'Efficiency', style: 'plain', body: 'E(p) = S(p) / p.' });
    mockRouter.useLocalSearchParams.mockReturnValue({ folderId: folder });
    jest.mocked(runAi).mockResolvedValue({ body: '- chapter', usage } as never);
    await render(wrap(<SummarizeScreen />));
    expect(await screen.findByText(/2 notes/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Summarize'));
    const input = jest.mocked(runAi).mock.calls[0][1] as { title: string; body: string; source: string };
    expect(input).toMatchObject({ title: 'Parallel computing', source: 'folder' });
    expect(input.body).toContain('# Speedup');
    expect(input.body).toContain('# Efficiency');
    // A folder summary can't be a tab.
    expect(await screen.findByText('Save as a new note')).toBeTruthy();
    expect(screen.queryByText('Add as a tab on this note')).toBeNull();
  });

  it('offers to type a handwritten note out before summarizing it', async () => {
    const drawn = await createNote(mockDb, null, { title: 'Sketch', style: 'handwritten', body: '{"strokes":[]}' });
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: drawn });
    await render(wrap(<SummarizeScreen />));
    expect(await screen.findByText('Type it out first')).toBeTruthy();
    await fireEvent.press(screen.getByText('Type it with AI'));
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/handwriting-ai', params: { noteId: drawn, from: 'ai' } });
  });

  it('says when a note is empty', async () => {
    const empty = await createNote(mockDb, folder, { title: 'Later', style: 'plain', body: '' });
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: empty });
    await render(wrap(<SummarizeScreen />));
    expect(await screen.findByText('Nothing to summarize yet')).toBeTruthy();
    expect(screen.queryByText('Type it with AI')).toBeNull();
  });
});

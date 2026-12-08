import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ReactNode } from 'react';

import HandwritingAiScreen from '@/app/handwriting-ai';
import { createFolder } from '@/data/folders';
import { listNotePages, ORIGINAL_HANDWRITING } from '@/data/note-pages';
import { createNote, getNote, listNotesInside } from '@/data/notes';
import { AI_AUTHOR } from '@/lib/ai';
import { emptyInk, serializeSheets, type Ink } from '@/lib/ink';
import { useAccount, useOptionalAccount } from '@/providers/account-context';
import { AiRequestError, fetchAiStatus, runAi } from '@/services/ai-api';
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

const usage = { used: 3, limit: 30, left: 27 };
const signedIn = { user: { id: 'u1', name: 'Asha', email: 'asha@example.com' }, isPending: false };
const wrap = (children: ReactNode) => <TestQueryProvider client={createTestQueryClient()}>{children}</TestQueryProvider>;

/** A page with a line of writing on it. */
const written = (): Ink => ({ ...emptyInk(), strokes: [{ c: '#1f2933', w: 3, p: [100, 200, 300, 210, 500, 200] }] });

let folder: string;
beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  folder = await createFolder(mockDb, { parentId: null, name: 'Biology' });
  jest.mocked(useAccount).mockReturnValue(signedIn as never);
  jest.mocked(useOptionalAccount).mockReturnValue(signedIn as never);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
});

/** A handwritten note with these pages, opened in the screen. */
async function handwrittenNote(pages: Ink[]) {
  const id = await createNote(mockDb, folder, { title: 'Cells', style: 'handwritten', body: serializeSheets(pages) });
  mockRouter.useLocalSearchParams.mockReturnValue({ noteId: id });
  return id;
}

describe('Type with AI', () => {
  it('reads the handwriting, then makes the note a typed one that keeps the writing', async () => {
    const id = await handwrittenNote([written()]);
    jest.mocked(runAi).mockResolvedValue({ body: '- Mitochondria make energy\n- The nucleus holds the DNA', usage } as never);
    await render(wrap(<HandwritingAiScreen />));

    expect(await screen.findByText(/Handwritten, 1 page/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Type it with AI'));
    expect(runAi).toHaveBeenCalledWith('read_handwriting', {
      title: 'Cells',
      ink: expect.any(String),
      firstPage: 1,
      pageCount: 1,
      style: 'tidy',
      instructions: undefined,
    });
    expect(await screen.findByText('Mitochondria make energy')).toBeTruthy();

    await fireEvent.press(screen.getByText('Make this a typed note'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    expect(await getNote(mockDb, id)).toMatchObject({ style: 'plain', body: '- Mitochondria make energy\n- The nucleus holds the DNA' });
    expect(await listNotePages(mockDb, id)).toMatchObject([{ page: ORIGINAL_HANDWRITING.page, title: ORIGINAL_HANDWRITING.title }]);
  });

  it('types it word for word with the wishes given, and saves it as a new note instead', async () => {
    const id = await handwrittenNote([written()]);
    jest.mocked(runAi).mockResolvedValue({ body: 'cells r the basic unit of life', usage } as never);
    await render(wrap(<HandwritingAiScreen />));

    await fireEvent.press(await screen.findByLabelText(/^Word for word:/));
    await fireEvent.changeText(screen.getByLabelText('Anything else? (optional)'), ' It is in Hindi ');
    await fireEvent.press(screen.getByText('Type it with AI'));
    expect(runAi).toHaveBeenCalledWith('read_handwriting', expect.objectContaining({ style: 'exact', instructions: 'It is in Hindi' }));

    await fireEvent.press(await screen.findByText('Save as a new note'));
    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalled());
    const saved = (await listNotesInside(mockDb, folder)).find((n) => n.title === 'Cells (typed)');
    expect(saved).toMatchObject({ style: 'plain', body: 'cells r the basic unit of life', createdBy: AI_AUTHOR, folderId: folder });
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: saved!.id } });
    expect(await getNote(mockDb, id)).toMatchObject({ style: 'handwritten' });
  });

  it('reads a long note a few pages at a time, and carries on where it stopped', async () => {
    await handwrittenNote([written(), written(), written(), written(), written(), written()]);
    jest
      .mocked(runAi)
      .mockResolvedValueOnce({ body: 'From pages one to four', usage } as never)
      .mockRejectedValueOnce(new AiRequestError('The AI is busy. Try again in a minute.', 503, usage))
      .mockResolvedValueOnce({ body: 'From pages five and six', usage } as never);
    await render(wrap(<HandwritingAiScreen />));

    await fireEvent.press(await screen.findByText('Type it with AI'));
    expect(await screen.findByText('The AI is busy. Try again in a minute.')).toBeTruthy();
    expect(screen.getByText(/Pages 1–4 are typed\. Tap Carry on to read pages 5–6/)).toBeTruthy();

    await fireEvent.press(screen.getByText('Carry on'));
    expect(await screen.findByText('From pages five and six')).toBeTruthy();
    expect(screen.getByText('From pages one to four')).toBeTruthy();
    const asked = jest.mocked(runAi).mock.calls.map(([, input]) => input as { firstPage: number; pageCount: number });
    expect(asked.map((input) => input.firstPage)).toEqual([1, 5, 5]);
    expect(asked.every((input) => input.pageCount === 6)).toBe(true);
  });

  it("marks the words it couldn't read, and shows the handwriting to check against", async () => {
    await handwrittenNote([written()]);
    jest.mocked(runAi).mockResolvedValue({ body: 'The [?] holds the [?]', usage } as never);
    await render(wrap(<HandwritingAiScreen />));

    await fireEvent.press(await screen.findByText('Type it with AI'));
    expect(await screen.findByText(/\[\?\] marks 2 words the AI couldn't read/)).toBeTruthy();
    await fireEvent.press(screen.getByText('My handwriting'));
    expect(screen.getByLabelText('Your handwriting, page 1 of 1')).toBeTruthy();
  });

  it('opens the note once it is typed, when it came from the AI tools', async () => {
    const id = await handwrittenNote([written()]);
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: id, from: 'ai' });
    jest.mocked(runAi).mockResolvedValue({ body: 'Typed out', usage } as never);
    await render(wrap(<HandwritingAiScreen />));

    await fireEvent.press(await screen.findByText('Type it with AI'));
    await fireEvent.press(await screen.findByText('Make this a typed note'));
    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id } }));
    expect(mockRouter.router.back).not.toHaveBeenCalled();
  });

  it('leaves a note that was changed meanwhile as it is', async () => {
    const id = await handwrittenNote([written()]);
    jest.mocked(runAi).mockResolvedValue({ body: 'Typed out', usage } as never);
    await render(wrap(<HandwritingAiScreen />));
    await fireEvent.press(await screen.findByText('Type it with AI'));
    await screen.findByText('Typed out');

    // Typed on another device while this was being read.
    await mockDb.runAsync("UPDATE notes SET style = 'plain', body = 'Typed by hand' WHERE id = ?", id);
    await fireEvent.press(screen.getByText('Make this a typed note'));
    expect(await screen.findByText(/This note isn't handwritten any more/)).toBeTruthy();
    expect(await getNote(mockDb, id)).toMatchObject({ body: 'Typed by hand' });
    expect(await listNotePages(mockDb, id)).toEqual([]);
    expect(mockRouter.router.back).not.toHaveBeenCalled();
  });

  it('says when there is nothing written to type', async () => {
    await handwrittenNote([emptyInk()]);
    await render(wrap(<HandwritingAiScreen />));
    expect(await screen.findByText('Nothing written yet')).toBeTruthy();
    expect(runAi).not.toHaveBeenCalled();
  });

  it('says when the note is typed already', async () => {
    const id = await createNote(mockDb, folder, { title: 'Typed', style: 'plain', body: 'Hello' });
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: id });
    await render(wrap(<HandwritingAiScreen />));
    expect(await screen.findByText('This note is typed already')).toBeTruthy();
    await fireEvent.press(screen.getByText('Open the note'));
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id } });
  });
});

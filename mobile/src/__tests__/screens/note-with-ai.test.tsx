// The note screen while AI works on the note, with the app's real data layer: closing the Ask AI
// pop-up, undo and redo, and deleting the pictures a note was typed from.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ReactNode } from 'react';

import NoteScreen from '@/app/note/[id]';
import { saveImportedNote } from '@/data/handwriting-import';
import { createNoteTab, getNoteTab } from '@/data/note-tabs';
import { createNote, getNote, listNoteAttachments, updateNote } from '@/data/notes';
import { setNoteView } from '@/data/settings';
import { confirm } from '@/lib/confirm';
import { AccountContext, type AccountContextValue } from '@/providers/account-context';
import { fetchAiStatus, runAi } from '@/services/ai-api';
import { clearNoteAiJob, getWriteJob, startWriting } from '@/services/note-ai-jobs';
import { mockRouter } from '@/test-utils/mock-router';
import { createTestQueryClient, TestQueryProvider } from '@/test-utils/query';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(async () => true) }));
jest.mock('@/components/study/focus-sound', () => ({ FocusSoundButton: () => null }));
jest.mock('@/components/cards/audio-recorder', () => ({ AudioRecorderModal: () => null }));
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

type Picked = { text: string; position: number | null; section: string | null };
const mockReader: { select?: (action: string, selection: Picked) => void; openImage?: (id: string) => void } = {};
// The reader runs in a web view: here it only shows its text, and takes what a test does in it.
jest.mock('@/components/textbook/textbook-reader', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: (given: { data: string; onSelectionAction: typeof mockReader.select; onOpenImage: typeof mockReader.openImage }) => {
      mockReader.select = given.onSelectionAction;
      mockReader.openImage = given.onOpenImage;
      return <Text testID="reader">{jest.requireActual('@/components/textbook/types').decodeReaderData(given.data).chapter.body}</Text>;
    },
  };
});

const usage = { used: 1, limit: 30, left: 29 };
const account = {
  user: { id: 'u1', name: 'Asha', email: 'asha@example.com' },
  isPending: false,
  syncStatus: 'idle',
  syncError: null,
  lastSyncedAt: null,
  syncNow: jest.fn(async () => {}),
  signOut: jest.fn(),
} as unknown as AccountContextValue;
const wrap = (children: ReactNode) => (
  <TestQueryProvider client={createTestQueryClient()}>
    <AccountContext.Provider value={account}>{children}</AccountContext.Provider>
  </TestQueryProvider>
);

beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
  jest.mocked(confirm).mockResolvedValue(true);
  jest.mocked(fetchAiStatus).mockResolvedValue({ enabled: true, actions: [], usage: { used: 0, limit: 30, left: 30 } });
});

/** The note in the textbook reader. */
async function open(noteId: string) {
  await setNoteView(mockDb, noteId, 'textbook');
  mockRouter.useLocalSearchParams.mockReturnValue({ id: noteId });
  const shown = await render(wrap(<NoteScreen />));
  await screen.findByTestId('reader');
  return shown;
}

/** Asks AI about some text in the reader; returns how to answer. */
async function ask(text: string, suggestion: string) {
  let answer: (value: unknown) => void = () => {};
  jest.mocked(runAi).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)) as never);
  await act(async () => mockReader.select?.('ai', { text, position: null, section: null }));
  await fireEvent.press(await screen.findByText(suggestion));
  return (value: object) => act(async () => answer({ ...value, usage }));
}
const closePopUp = () => fireEvent.press(screen.getAllByLabelText('Close').at(-1)!);
const bodyOf = async (id: string) => (await getNote(mockDb, id))!.body;
const plants = (body = 'Plants make glucose.') => createNote(mockDb, null, { title: 'Plants', style: 'plain', body });

describe('a note AI is working on', () => {
  it('shows the request after the pop-up is closed, then opens the answer to put it in, with undo and redo', async () => {
    const id = await plants();
    await open(id);
    expect(screen.queryByTestId('note-ai-bar')).toBeNull();
    const answer = await ask('glucose', 'Simplify it');
    await closePopUp();

    expect(await screen.findByText('Working on “Simplify it”…')).toBeOnTheScreen();
    await answer({ kind: 'rewrite', text: 'sugar' });
    expect(await screen.findByText('“Simplify it” is ready')).toBeOnTheScreen();
    expect(await bodyOf(id)).toBe('Plants make glucose.');

    await fireEvent.press(screen.getByText('“Simplify it” is ready'));
    await fireEvent.press(await screen.findByText('Replace selected text'));
    await waitFor(async () => expect(await bodyOf(id)).toBe('Plants make sugar.'));
    expect(screen.queryByText('“Simplify it” is ready')).toBeNull();

    expect(await screen.findByText('Changed with AI')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.getByTestId('reader')).toHaveTextContent('Plants make glucose.'));
    expect(await bodyOf(id)).toBe('Plants make glucose.');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();

    await fireEvent.press(screen.getByRole('button', { name: 'Redo' }));
    await waitFor(() => expect(screen.getByTestId('reader')).toHaveTextContent('Plants make sugar.'));
    expect(await bodyOf(id)).toBe('Plants make sugar.');

    await fireEvent.press(screen.getByLabelText('Keep the note as it is and hide Undo and Redo'));
    expect(screen.queryByTestId('note-ai-bar')).toBeNull();
  });

  it('is still there when the note is left and opened again, and can be thrown away', async () => {
    const id = await plants();
    const first = await open(id);
    const answer = await ask('glucose', 'Explain it');
    await closePopUp();
    await first.unmount();
    await answer({ kind: 'answer', text: 'A sugar.' });

    await open(id);
    expect(screen.getByText('Tap to read the answer')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Throw away “Explain it”'));
    expect(screen.queryByTestId('note-ai-bar')).toBeNull();
  });

  it('puts an answer about a tab in that tab, whatever is open when it is ready, and undoes it there', async () => {
    const id = await plants();
    const tabId = (await createNoteTab(mockDb, id, { kind: 'key_points', title: 'Key points', body: '- Needs light' }))!;
    await open(id);
    await fireEvent.press(screen.getByRole('tab', { name: /Key points/ }));
    await waitFor(() => expect(screen.getByTestId('reader')).toHaveTextContent('- Needs light'));
    const answer = await ask('light', 'Expand it');
    await closePopUp();
    await fireEvent.press(screen.getByRole('tab', { name: /Notes/ }));
    await answer({ kind: 'rewrite', text: 'sunlight' });

    await fireEvent.press(await screen.findByText('“Expand it” is ready'));
    await fireEvent.press(await screen.findByText('Replace selected text'));
    await waitFor(async () => expect((await getNoteTab(mockDb, tabId))!.body).toBe('- Needs sunlight'));
    expect(await bodyOf(id)).toBe('Plants make glucose.');

    await fireEvent.press(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(async () => expect((await getNoteTab(mockDb, tabId))!.body).toBe('- Needs light'));
    // The note itself was not changed by AI.
    await fireEvent.press(screen.getByRole('tab', { name: /Notes/ }));
    expect(screen.queryByText('Changed with AI')).toBeNull();
  });

  it('has no undo for a note edited somewhere else since', async () => {
    const id = await plants();
    const first = await open(id);
    const answer = await ask('glucose', 'Simplify it');
    await answer({ kind: 'rewrite', text: 'sugar' });
    await fireEvent.press(await screen.findByText('Replace selected text'));
    expect(await screen.findByText('Changed with AI')).toBeOnTheScreen();
    await first.unmount();

    await updateNote(mockDb, id, { title: 'Plants', style: 'plain', body: 'Plants make sugar. Written in the editor.' });
    await open(id);
    await waitFor(() => expect(screen.queryByText('Changed with AI')).toBeNull());
    expect(await bodyOf(id)).toBe('Plants make sugar. Written in the editor.');
  });

  it('shows what the AI assistant is writing, and opens it', async () => {
    const id = await plants();
    jest.mocked(runAi).mockResolvedValueOnce({ body: 'Plants make sugar.', usage } as never);
    startWriting({
      noteId: id,
      tabId: null,
      task: { kind: 'enhance', mode: 'simplify' },
      instructions: '',
      count: 10,
      request: { title: 'Plants', body: 'Plants make glucose.' },
    });
    await open(id);
    await fireEvent.press(await screen.findByText('“Simplify” is ready'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note-ai', params: { noteId: id } });
    await act(async () => clearNoteAiJob(getWriteJob(id)!.id));
  });
});

describe('the pages a note was typed from', () => {
  /** A note imported from two photos, kept with it after its text, with a drawing shown in the text. */
  const imported = () =>
    saveImportedNote(mockDb, {
      folderId: null,
      title: 'Array ADT',
      body: 'Add(x) puts x at the end.\n\n:::image drawing-1\n\nLength goes up by 1.',
      tabs: [],
      files: ['drawing-1', 'page-1', 'page-2'].map((fileId) => ({
        fileId,
        key: `u/u1/${fileId}`,
        kind: 'image',
        name: `${fileId}.jpeg`,
        mimeType: 'image/jpeg',
        caption: '',
        altText: '',
        sourceUrl: null,
        uri: `data:image/jpeg;base64,${fileId}`,
      })) as never,
    });
  const names = async (id: string) => (await listNoteAttachments(mockDb, id)).map((a) => a.name);

  it('are deleted from the full-screen viewer, after asking', async () => {
    const id = await imported();
    await open(id);
    await act(async () => mockReader.openImage?.('page-2'));
    await screen.findByText(/page-2\.jpeg.*3 of 3/);

    jest.mocked(confirm).mockResolvedValueOnce(false);
    await fireEvent.press(screen.getByLabelText('Delete image'));
    expect(confirm).toHaveBeenCalledWith('Delete this image?', expect.stringContaining('"page-2.jpeg"'));
    expect(await names(id)).toEqual(['drawing-1.jpeg', 'page-1.jpeg', 'page-2.jpeg']);

    // The last one: the one before it shows.
    const text = await bodyOf(id);
    await fireEvent.press(screen.getByLabelText('Delete image'));
    expect(await screen.findByText(/page-1\.jpeg.*2 of 2/)).toBeOnTheScreen();
    expect(await names(id)).toEqual(['drawing-1.jpeg', 'page-1.jpeg']);
    expect(await bodyOf(id)).toBe(text);
  });

  it('take a drawing out of the text with it, and close the viewer after the only image', async () => {
    const id = await imported();
    await open(id);
    await act(async () => mockReader.openImage?.('drawing-1'));
    await fireEvent.press(await screen.findByLabelText('Delete image'));
    await screen.findByText(/page-1\.jpeg.*1 of 2/);
    expect(await bodyOf(id)).not.toContain(':::image');
    await fireEvent.press(screen.getByLabelText('Delete image'));
    await screen.findByText(/page-2\.jpeg/);
    await fireEvent.press(screen.getByLabelText('Delete image'));
    await waitFor(() => expect(screen.queryByLabelText('Close image')).toBeNull());
    expect(await names(id)).toEqual([]);
    expect(await bodyOf(id)).toContain('Length goes up by 1.');
  });

  it('can be deleted in the standard view too', async () => {
    const id = await imported();
    await setNoteView(mockDb, id, 'standard');
    mockRouter.useLocalSearchParams.mockReturnValue({ id });
    await render(wrap(<NoteScreen />));
    await fireEvent.press(await screen.findByLabelText('page-1.jpeg. Open full screen'));
    await fireEvent.press(screen.getByLabelText('Delete image'));
    await waitFor(async () => expect(await names(id)).toEqual(['drawing-1.jpeg', 'page-2.jpeg']));
  });
});

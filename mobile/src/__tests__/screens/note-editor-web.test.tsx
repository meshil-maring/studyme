import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';

import * as folders from '@/data/folders';
import * as notes from '@/data/notes';
import * as tags from '@/data/tags';
import * as dialogs from '@/lib/dialogs';
import { mockRouter } from '@/test-utils/mock-router';

// The browser's window, as far as the editor uses it: asking before the page is closed.
const asks = new Set<(e: { preventDefault: () => void }) => void>();
Object.assign(globalThis.window ?? (globalThis.window = globalThis as never), {
  addEventListener: (event: string, ask: never) => void (event === 'beforeunload' && asks.add(ask)),
  removeEventListener: (_event: string, ask: never) => void asks.delete(ask),
});
// The page is picked when the screen loads, so the web is set before it is required. (Its text box
// is the plain one here: the web's own needs a browser, see markdown-view.test.ts.)
Object.defineProperty(Platform, 'OS', { get: () => 'web' });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const NoteEditorScreen = (require('@/app/note-editor') as typeof import('@/app/note-editor')).default;

jest.mock('expo-router', () => {
  const { mockRouter } = jest.requireActual('@/test-utils/mock-router');
  return { ...mockRouter, Stack: { Screen: () => null } };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/folders', () => ({ ...jest.requireActual('@/data/folders'), getFolderPath: jest.fn(async () => []) }));
jest.mock('@/data/notes', () => ({ ...jest.requireActual('@/data/notes'), createNote: jest.fn(async () => 'n-new') }));
jest.mock('@/data/tags', () => ({ ...jest.requireActual('@/data/tags'), listTags: jest.fn(async () => []), setNoteTags: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.router.canGoBack.mockReturnValue(true);
  jest.mocked(folders.getFolderPath).mockResolvedValue([]);
  jest.mocked(tags.listTags).mockResolvedValue([]);
  jest.mocked(notes.createNote).mockResolvedValue('n-new');
});

async function write(text: string) {
  const page = await render(<NoteEditorScreen />);
  await fireEvent.press(await screen.findByLabelText('Start writing'));
  if (text) await fireEvent.changeText(screen.getByLabelText('Note'), text);
  return page;
}
/** Whether the browser would ask before closing the page. */
function asksToClose() {
  const preventDefault = jest.fn();
  asks.forEach((ask) => ask({ preventDefault }));
  return preventDefault.mock.calls.length > 0;
}

describe('Note editor on the web', () => {
  it('is Android’s plain page, with its toolbar always there', async () => {
    await write('');
    expect(screen.getByPlaceholderText('Untitled')).toBeOnTheScreen();
    expect(screen.getByTestId('command-toolbar')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Preview')).toBeNull();
    expect(screen.queryByText('Attachments')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Lists'));
    await fireEvent.press(screen.getByLabelText('Bulleted list'));
    await fireEvent.press(screen.getByLabelText('Back (keeps the note)'));
    await waitFor(() => expect(notes.createNote).toHaveBeenCalledWith(expect.anything(), null, expect.objectContaining({ title: 'Untitled', body: '- ' })));
    expect(mockRouter.router.back).toHaveBeenCalled();
    // The first test also loads the whole screen, which takes a busy computer a while.
  }, 20000);

  it('keeps the note when the browser’s own back button takes the page away, once', async () => {
    const page = await write('F = ma');
    await act(async () => page.unmount());
    expect(notes.createNote).toHaveBeenCalledTimes(1);
    expect(notes.createNote).toHaveBeenCalledWith(expect.anything(), null, expect.objectContaining({ body: 'F = ma' }));
  });

  it('makes no second note after the arrow saved it, and none when nothing was written', async () => {
    const page = await write('F = ma');
    await fireEvent.press(screen.getByLabelText('Back (keeps the note)'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    await act(async () => page.unmount());
    expect(notes.createNote).toHaveBeenCalledTimes(1);

    const empty = await write('');
    await act(async () => empty.unmount());
    expect(notes.createNote).toHaveBeenCalledTimes(1);
  });

  it('keeps nothing of a note that was discarded', async () => {
    jest.spyOn(dialogs, 'openDialog').mockResolvedValue(true);
    const page = await write('F = ma');
    await fireEvent.press(screen.getByLabelText('Note settings'));
    await fireEvent.press(screen.getByLabelText('Discard note'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    await act(async () => page.unmount());
    expect(notes.createNote).not.toHaveBeenCalled();
  });

  it('asks before the tab is closed only while something isn’t saved', async () => {
    await write('');
    expect(asksToClose()).toBe(false);
    await fireEvent.changeText(screen.getByLabelText('Note'), 'F = ma');
    expect(asksToClose()).toBe(true);
  });

  it('goes to the notes when there is no page to go back to', async () => {
    mockRouter.router.canGoBack.mockReturnValue(false);
    await write('F = ma');
    await fireEvent.press(screen.getByLabelText('Back (keeps the note)'));
    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalledWith('/notes'));
    expect(notes.createNote).toHaveBeenCalledTimes(1);
  });
});

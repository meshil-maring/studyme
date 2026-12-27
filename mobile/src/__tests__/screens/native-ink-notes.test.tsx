import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { BackHandler, Keyboard, Platform } from 'react-native';

import * as notePages from '@/data/note-pages';
import * as notes from '@/data/notes';
import * as tags from '@/data/tags';
import type { Note } from '@/data/types';
import * as dialogs from '@/lib/dialogs';
import { emptyInk, MAX_INK_LENGTH, parseSheets, serializeSheets, type Ink } from '@/lib/ink';
import { mockRouter } from '@/test-utils/mock-router';

jest.mock('expo-router', () => {
  const { mockRouter } = jest.requireActual('@/test-utils/mock-router');
  return { ...mockRouter, Stack: { Screen: () => null } };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/notes', () => ({
  ...jest.requireActual('@/data/notes'),
  getNote: jest.fn(),
  createNote: jest.fn(),
  updateNote: jest.fn(),
  listNoteAttachments: jest.fn(),
}));
jest.mock('@/data/note-pages', () => ({
  ...jest.requireActual('@/data/note-pages'),
  getNotePage: jest.fn(),
  saveNotePage: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/data/folders', () => ({ ...jest.requireActual('@/data/folders'), getFolderPath: jest.fn(() => Promise.resolve([])) }));
jest.mock('@/data/tags', () => ({
  ...jest.requireActual('@/data/tags'),
  listTags: jest.fn(),
  listTagsForNotes: jest.fn(),
  setNoteTags: jest.fn(),
}));
// A build whose native page opens and saves notes' pages: here a stand-in that keeps its props and
// the calls made to it.
jest.mock('expo', () => {
  const { Component } = jest.requireActual('react');
  const page = { props: {} as Record<string, unknown>, calls: [] as string[], loaded: [] as { json: string; seq: number }[] };
  class FakePage extends Component<Record<string, unknown>> {
    undo = () => this.call('undo');
    redo = () => this.call('redo');
    clear = () => this.call('clear');
    deleteSelection = () => this.call('deleteSelection');
    duplicateSelection = () => this.call('duplicateSelection');
    deselect = () => this.call('deselect');
    styleSelection = (style: Record<string, unknown>) => this.call(`styleSelection ${JSON.stringify(style)}`);
    beginTextEdit = (id: number) => this.call(`beginTextEdit ${id}`);
    finishTextEdit = (id: number) => this.call(`finishTextEdit ${id}`);
    scrollPage = () => this.call('scrollPage');
    loadPage = (json: string, seq: number) => {
      page.loaded.push({ json, seq });
      return this.call(`loadPage ${seq}`);
    };
    call(name: string) {
      page.calls.push(name);
      return Promise.resolve();
    }
    render() {
      page.props = this.props;
      return null;
    }
  }
  return {
    ...jest.requireActual('expo'),
    requireOptionalNativeModule: (name: string) => (name === 'InkCanvas' ? { notePages: 1 } : null),
    requireNativeView: () => FakePage,
    fakeInkPage: page,
  };
});

// The native page is only on Android, so Android is set before the screens are required.
Object.defineProperty(Platform, 'OS', { get: () => 'android' });
/* eslint-disable @typescript-eslint/no-require-imports */
const NotePageScreen = (require('@/app/note-page') as typeof import('@/app/note-page')).default;
const NoteEditorScreen = (require('@/app/note-editor') as typeof import('@/app/note-editor')).default;
const page = (require('expo') as { fakeInkPage: { props: Record<string, unknown>; calls: string[]; loaded: { json: string; seq: number }[] } })
  .fakeInkPage;
/* eslint-enable @typescript-eslint/no-require-imports */

type Handler = (event: { nativeEvent: Record<string, unknown> }) => void;
const send = (name: string, nativeEvent: Record<string, unknown>) => act(() => (page.props[name] as Handler)({ nativeEvent }));
/** The native page sends the page it has now, as it does after each change. */
const pageChanged = (ink: Ink, seq = page.loaded.at(-1)!.seq) => send('onPageChanged', { page: JSON.stringify(ink), seq });
/** The page the native page was last opened with. */
const lastLoaded = () => JSON.parse(page.loaded.at(-1)!.json) as Ink;

const line = (p: number[]) => ({ c: '#1f2933', w: 3, p });
const written = (...strokes: ReturnType<typeof line>[]): Ink => ({ ...emptyInk(), strokes });
/** A line made on the native page: a shape, with the times it was drawn at. */
const box = {
  c: '#1f2933',
  w: 3,
  p: [10, 10, 90, 10, 90, 60, 10, 60, 10, 10],
  t: [0, 20, 40, 60, 80],
  sh: { k: 'rectangle', g: 'g1', p: 0, b: [10, 10, 90, 60] as [number, number, number, number], r: 0, f: '#4d2563eb' },
};

/** What the screen does on Android's back key or gesture. */
let pressBack: () => boolean = () => false;
/** What the screen does when the phone's keyboard comes up or goes down. */
let keyboardListeners: Record<string, (() => void)[]> = {};
const keyboard = (event: 'keyboardDidShow' | 'keyboardDidHide') =>
  act(async () => {
    for (const listener of keyboardListeners[event] ?? []) listener();
  });

beforeEach(() => {
  jest.clearAllMocks();
  page.calls = [];
  page.loaded = [];
  page.props = {};
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    pressBack = handler as () => boolean;
    return { remove: jest.fn() };
  });
  keyboardListeners = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((event: string, listener: () => void) => {
    (keyboardListeners[event] ??= []).push(listener);
    return { remove: jest.fn() };
  }) as unknown as typeof Keyboard.addListener);
  jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
  jest.spyOn(dialogs, 'toast').mockImplementation(() => {});
  jest.mocked(tags.listTags).mockResolvedValue([]);
  jest.mocked(tags.listTagsForNotes).mockResolvedValue(new Map());
  jest.mocked(notes.listNoteAttachments).mockResolvedValue([]);
});

afterEach(() => jest.restoreAllMocks());

const note = (fields: Partial<Note>): Note =>
  ({
    id: 'n-1',
    folderId: 'f-1',
    title: 'Cells',
    style: 'handwritten',
    body: '',
    rows: [],
    summary: '',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...fields,
  }) as Note;

describe('A heading’s handwriting page on the native page', () => {
  beforeEach(() => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1', page: 'h:objectives', title: 'Objectives' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ style: 'plain', body: '## Objectives\nName the parts.' }));
  });

  it('opens the saved page on the native page, and saves what it sends back', async () => {
    jest.mocked(notePages.getNotePage).mockResolvedValue([written(line([20, 20, 80, 80]))]);
    await render(<NotePageScreen />);
    await waitFor(() => expect(page.loaded).toHaveLength(1));
    expect(lastLoaded().strokes).toEqual([line([20, 20, 80, 80])]);
    // The page moves itself: the screen around it doesn't scroll.
    expect(screen.queryByLabelText(/^Handwriting page/)).toBeNull();

    await pageChanged(written(line([20, 20, 80, 80]), box));
    await waitFor(() =>
      expect(notePages.saveNotePage).toHaveBeenCalledWith(expect.anything(), 'n-1', 'h:objectives', 'Objectives', [
        expect.objectContaining({ strokes: [line([20, 20, 80, 80]), box] }),
      ]),
    );
    expect(await screen.findByText('Saved')).toBeOnTheScreen();
    // What the native page sent is not sent back to it.
    expect(page.loaded).toHaveLength(1);
  });

  it('works the native page from the toolbar: undo and redo once it has them', async () => {
    jest.mocked(notePages.getNotePage).mockResolvedValue(null);
    await render(<NotePageScreen />);
    await waitFor(() => expect(page.loaded).toHaveLength(1));
    expect(screen.getByLabelText('Undo')).toBeDisabled();

    await send('onHistory', { canUndo: true, canRedo: false });
    await fireEvent.press(screen.getByLabelText('Undo'));
    expect(page.calls).toContain('undo');
    expect(screen.getByLabelText('Redo')).toBeDisabled();
    await send('onHistory', { canUndo: false, canRedo: true });
    await fireEvent.press(screen.getByLabelText('Redo'));
    expect(page.calls).toContain('redo');
  });

  it('opens each of the heading’s pages on the native page, and drops what comes late from the one before', async () => {
    jest.mocked(notePages.getNotePage).mockResolvedValue([written(line([20, 20, 80, 80]))]);
    await render(<NotePageScreen />);
    await waitFor(() => expect(page.loaded).toHaveLength(1));

    await fireEvent.press(screen.getByLabelText('Add'));
    await fireEvent.press(screen.getByLabelText('Add page'));
    expect(page.loaded).toHaveLength(2);
    expect(lastLoaded().strokes).toEqual([]);
    // Sent by the first page just before the second came: not the second's.
    await pageChanged(written(line([20, 20, 80, 80]), line([1, 1, 2, 2])), page.loaded[0].seq);
    await pageChanged(written(line([300, 300, 310, 310])));
    await waitFor(() =>
      expect(notePages.saveNotePage).toHaveBeenLastCalledWith(expect.anything(), 'n-1', 'h:objectives', 'Objectives', [
        expect.objectContaining({ strokes: [line([20, 20, 80, 80])] }),
        expect.objectContaining({ strokes: [line([300, 300, 310, 310])] }),
      ]),
    );

    await fireEvent.press(screen.getByLabelText('Add'));
    await fireEvent.press(screen.getByLabelText('Previous page'));
    expect(page.loaded).toHaveLength(3);
    expect(lastLoaded().strokes).toEqual([line([20, 20, 80, 80])]);
  });

  it('takes back a change that makes the page too long to save, and says the note is full', async () => {
    jest.mocked(notePages.getNotePage).mockResolvedValue(null);
    await render(<NotePageScreen />);
    await waitFor(() => expect(page.loaded).toHaveLength(1));
    const long = written(...Array.from({ length: 400 }, () => line(Array.from({ length: 600 }, (_, i) => 100 + (i % 50)))));
    expect(JSON.stringify(long).length).toBeGreaterThan(MAX_INK_LENGTH);

    await pageChanged(long);
    expect(page.calls).toContain('undo');
    expect(screen.getByText('This note is full. Start a new handwritten note to keep writing.')).toBeOnTheScreen();
    expect(notePages.saveNotePage).not.toHaveBeenCalled();
  });
});

describe('A handwritten note on the native page (Android note editor)', () => {
  it('opens the note’s page there and saves what it sends back when going back', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: serializeSheets([written(line([5, 5, 50, 50]))]) }));
    await render(<NoteEditorScreen />);
    await waitFor(() => expect(page.loaded).toHaveLength(1));
    expect(lastLoaded().strokes).toEqual([line([5, 5, 50, 50])]);

    await pageChanged(written(line([5, 5, 50, 50]), box));
    await act(async () => {
      pressBack();
    });
    await waitFor(() => expect(notes.updateNote).toHaveBeenCalled());
    const body = (jest.mocked(notes.updateNote).mock.calls[0][2] as { body: string }).body;
    expect(parseSheets(body)[0].strokes).toEqual([line([5, 5, 50, 50]), box]);
  });

  it('opens a new page there when a typed note becomes handwriting (Doodle)', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ folderId: 'f-1' });
    await render(<NoteEditorScreen />);
    await fireEvent.press(await screen.findByLabelText('Start writing'));
    expect(page.loaded).toHaveLength(0);
    await fireEvent(screen.getByLabelText('Note'), 'focus');
    await keyboard('keyboardDidShow');
    await fireEvent.press(screen.getByLabelText('Attach'));
    await fireEvent.press(screen.getByLabelText('Doodle'));
    await waitFor(() => expect(page.loaded).toHaveLength(1));
    expect(lastLoaded().strokes).toEqual([]);
  });
});

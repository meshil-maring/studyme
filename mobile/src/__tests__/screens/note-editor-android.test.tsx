import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { BackHandler, Platform } from 'react-native';

import * as folders from '@/data/folders';
import * as notes from '@/data/notes';
import * as tags from '@/data/tags';
import type { Note } from '@/data/types';
import { mockRouter } from '@/test-utils/mock-router';

// The note editor picks its Android page when it loads, so Android is set before it is required.
Object.defineProperty(Platform, 'OS', { get: () => 'android' });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const NoteEditorScreen = (require('@/app/note-editor') as typeof import('@/app/note-editor')).default;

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
jest.mock('@/data/folders', () => ({ ...jest.requireActual('@/data/folders'), getFolderPath: jest.fn() }));
jest.mock('@/data/notes', () => ({
  ...jest.requireActual('@/data/notes'),
  getNote: jest.fn(),
  createNote: jest.fn(),
  updateNote: jest.fn(),
  listNoteAttachments: jest.fn(),
}));
jest.mock('@/data/tags', () => ({
  ...jest.requireActual('@/data/tags'),
  listTags: jest.fn(),
  listTagsForNotes: jest.fn(),
  setNoteTags: jest.fn(),
}));

/** What the screen does on Android's back key or gesture. */
let pressBack: () => boolean = () => false;

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.useLocalSearchParams.mockReturnValue({ folderId: 'f-2' });
  jest.mocked(folders.getFolderPath).mockResolvedValue([{ id: 'f-2', name: 'Physics' }]);
  jest.mocked(tags.listTags).mockResolvedValue([]);
  jest.mocked(tags.listTagsForNotes).mockResolvedValue(new Map());
  jest.mocked(notes.listNoteAttachments).mockResolvedValue([]);
  jest.mocked(notes.createNote).mockResolvedValue('n-new');
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    pressBack = handler as () => boolean;
    return { remove: jest.fn() };
  });
});

const saved = (note: Partial<Note>): Note => ({
  id: 'n-1',
  folderId: 'f-2',
  title: 'Forces',
  style: 'plain',
  body: 'Push and pull',
  rows: [],
  summary: '',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  ...note,
} as Note);

describe('Note editor on Android', () => {
  it('is a plain page: a title, Upload PDF and Record, and the text with its tools on the keyboard', async () => {
    await render(<NoteEditorScreen />);
    expect(await screen.findByPlaceholderText('Untitled')).toBeOnTheScreen();
    expect(screen.getByText('Upload PDF')).toBeOnTheScreen();
    expect(screen.getByText('Record')).toBeOnTheScreen();
    expect(screen.getByPlaceholderText('Start writing…')).toBeOnTheScreen();
    expect(screen.getByLabelText('Bold')).toBeOnTheScreen();
    // No form: the style cards, tags box and Save bar are behind ⋯ and the way out.
    expect(screen.queryByText('Add a title to save this note')).toBeNull();
    expect(screen.queryByText('Attachments')).toBeNull();
  });

  it('keeps what was written when going back, as "Untitled" without a title', async () => {
    await render(<NoteEditorScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Note'), 'Speed: distance ÷ time');
    await act(async () => {
      expect(pressBack()).toBe(true);
    });

    await waitFor(() =>
      expect(notes.createNote).toHaveBeenCalledWith(expect.anything(), 'f-2', {
        title: 'Untitled',
        style: 'plain',
        body: 'Speed: distance ÷ time',
        rows: [{ cue: '', notes: '' }],
        summary: '',
      }),
    );
    expect(mockRouter.router.back).toHaveBeenCalled();
    expect(mockRouter.router.replace).not.toHaveBeenCalled();
  });

  it('makes no note when nothing was written', async () => {
    await render(<NoteEditorScreen />);
    await screen.findByLabelText('Note');
    await fireEvent.press(screen.getByLabelText('Back (keeps the note)'));
    expect(notes.createNote).not.toHaveBeenCalled();
    expect(mockRouter.router.back).toHaveBeenCalled();
  });

  it('Done saves the new note and opens it', async () => {
    await render(<NoteEditorScreen />);
    // A new note starts with a sheet for its title and kind.
    // (The page's own title box is behind the sheet, so the sheet's is the last.)
    await fireEvent.changeText((await screen.findAllByLabelText('Title')).at(-1)!, 'Forces');
    await fireEvent.press(screen.getByLabelText('Start writing'));
    expect(screen.getByLabelText('Title')).toHaveDisplayValue('Forces');
    await fireEvent.press(screen.getByLabelText('Done'));
    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-new' } }));
  });

  it('leaves an unchanged note as it was, and saves one that changed', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(saved({}));
    await render(<NoteEditorScreen />);
    expect(await screen.findByDisplayValue('Push and pull')).toBeOnTheScreen();

    await act(async () => {
      pressBack();
    });
    expect(notes.updateNote).not.toHaveBeenCalled();
    expect(mockRouter.router.back).toHaveBeenCalledTimes(1);

    await fireEvent.changeText(screen.getByLabelText('Note'), 'Push and pull. F = ma');
    await act(async () => {
      pressBack();
    });
    await waitFor(() =>
      expect(notes.updateNote).toHaveBeenCalledWith(expect.anything(), 'n-1', expect.objectContaining({ title: 'Forces', body: 'Push and pull. F = ma' })),
    );
  });

  it('changes the kind of note from ⋯', async () => {
    await render(<NoteEditorScreen />);
    await fireEvent.press(await screen.findByLabelText('Start writing'));
    await fireEvent.press(screen.getByLabelText('More'));
    expect(screen.getByText('Adding to Notes › Physics')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Cornell'));
    expect(screen.getByLabelText('Cue 1')).toBeOnTheScreen();
    expect(screen.queryByPlaceholderText('Start writing…')).toBeNull();
  });
});

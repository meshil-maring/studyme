import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { BackHandler, Keyboard, Platform } from 'react-native';

import * as folders from '@/data/folders';
import * as notes from '@/data/notes';
import * as tags from '@/data/tags';
import type { Note } from '@/data/types';
import * as dialogs from '@/lib/dialogs';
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
/** What the screen does when the phone's keyboard comes up or goes down. */
let keyboardListeners: Record<string, (() => void)[]> = {};
const keyboard = (event: 'keyboardDidShow' | 'keyboardDidHide') =>
  act(async () => {
    for (const listener of keyboardListeners[event] ?? []) listener();
  });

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
  keyboardListeners = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((event: string, listener: () => void) => {
    (keyboardListeners[event] ??= []).push(listener);
    return { remove: jest.fn() };
  }) as unknown as typeof Keyboard.addListener);
  jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
  jest.spyOn(dialogs, 'toast').mockImplementation(() => {});
});

/** Opens a new note's page (past its title sheet), with the cursor in the text and the keyboard up. */
async function startTyping(text = '') {
  await render(<NoteEditorScreen />);
  await fireEvent.press(await screen.findByLabelText('Start writing'));
  const note = screen.getByLabelText('Note');
  await fireEvent(note, 'focus');
  await keyboard('keyboardDidShow');
  if (text) await fireEvent.changeText(note, text);
  return note;
}

const select = (note: ReturnType<typeof screen.getByLabelText>, start: number, end = start) =>
  fireEvent(note, 'selectionChange', { nativeEvent: { selection: { start, end } } });

/** Goes back (which saves) and gives the text the note was saved with. */
async function savedBody(): Promise<string> {
  await act(async () => {
    pressBack();
  });
  await waitFor(() => expect(notes.createNote).toHaveBeenCalled());
  return (jest.mocked(notes.createNote).mock.calls[0][2] as { body: string }).body;
}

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
  it('is a plain page: the title in the top bar with undo, redo and settings, then the text, with no Preview', async () => {
    await render(<NoteEditorScreen />);
    expect(await screen.findByPlaceholderText('Untitled')).toBeOnTheScreen();
    expect(screen.getByPlaceholderText('Start writing…')).toBeOnTheScreen();
    expect(screen.getByLabelText('Back (keeps the note)')).toBeOnTheScreen();
    expect(screen.getByLabelText('Undo')).toBeDisabled();
    expect(screen.getByLabelText('Redo')).toBeDisabled();
    expect(screen.getByLabelText('Note settings')).toBeOnTheScreen();
    expect(screen.queryByText('Upload PDF')).toBeNull();
    expect(screen.queryByLabelText('Preview')).toBeNull();
    // No form: the style cards, tags box and Save bar are behind settings and the way out.
    expect(screen.queryByText('Add a title to save this note')).toBeNull();
    expect(screen.queryByText('Attachments')).toBeNull();
  });

  it('shows the command toolbar only while the text has the cursor and the keyboard is up', async () => {
    await render(<NoteEditorScreen />);
    await fireEvent.press(await screen.findByLabelText('Start writing'));
    const note = screen.getByLabelText('Note');
    expect(screen.queryByTestId('command-toolbar')).toBeNull();
    await fireEvent(note, 'focus');
    expect(screen.queryByTestId('command-toolbar')).toBeNull();
    await keyboard('keyboardDidShow');
    for (const key of ['Text formatting', 'Lists', 'Indent and alignment', 'Blocks', 'Insert', 'Attach']) {
      expect(screen.getByLabelText(key)).toBeOnTheScreen();
    }
    await keyboard('keyboardDidHide');
    expect(screen.queryByTestId('command-toolbar')).toBeNull();
  });

  it('opens a key’s menu above the toolbar and formats the selected words, keeping the keyboard up', async () => {
    const note = await startTyping('a word');
    await select(note, 2, 6);
    await fireEvent.press(screen.getByLabelText('Text formatting'));
    expect(screen.getByTestId('command-menu')).toBeOnTheScreen();
    expect(screen.getByText('Headings')).toBeOnTheScreen();
    expect(screen.getByText('Text styling')).toBeOnTheScreen();
    // Nothing used yet.
    expect(screen.queryByText('Recently used')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Bold'));
    expect(screen.queryByTestId('command-menu')).toBeNull();
    expect(Keyboard.dismiss).not.toHaveBeenCalled();
    expect(await savedBody()).toBe('a **word**');
  });

  it('shows the commands used last at the top of every menu, as icons', async () => {
    const note = await startTyping('milk');
    await select(note, 0);
    await fireEvent.press(screen.getByLabelText('Lists'));
    await fireEvent.press(screen.getByLabelText('To-do list'));
    await fireEvent.press(screen.getByLabelText('Insert'));
    expect(screen.getByText('Recently used')).toBeOnTheScreen();
    // The recent one is its tile only; its label is for screen readers.
    expect(screen.getAllByLabelText('To-do list')).toHaveLength(1);
    expect(screen.queryByText('To-do list')).toBeNull();
  });

  it('opens the formatting menu when "/" is typed at the start of a line, and takes the "/" away', async () => {
    const note = await startTyping('Forces');
    await select(note, 0);
    await fireEvent.changeText(note, '/Forces');
    expect(screen.getByTestId('command-menu')).toBeOnTheScreen();
    await select(note, 1);
    await fireEvent.press(screen.getByLabelText('Heading 1'));
    expect(await savedBody()).toBe('# Forces');
  });

  it.each([
    ['\\', 'Bulleted list', '- Forces'],
    ['<', 'Increase indent', '  Forces'],
    ['>', 'Divider', null],
    ['@', 'Mark this place', null],
  ])('opens its menu when "%s" is typed too, and takes the sign away', async (sign, command, body) => {
    const note = await startTyping('Forces');
    await select(note, 0);
    await fireEvent.changeText(note, `${sign}Forces`);
    await select(note, 1);
    await fireEvent.press(screen.getByLabelText(command));
    const saved = await savedBody();
    expect(saved).not.toContain(sign);
    if (body !== null) expect(saved).toBe(body);
  });

  it('takes the "@" away before "Link to a note" opens its list', async () => {
    const note = await startTyping('see ');
    await select(note, 4);
    await fireEvent.changeText(note, 'see @');
    await select(note, 5);
    await fireEvent.press(screen.getByLabelText('Link to a note'));
    expect(screen.queryByTestId('command-menu')).toBeNull();
    expect(await savedBody()).toBe('see ');
  });

  it('keeps a "<" or ">" that is part of the words', async () => {
    const note = await startTyping('a ');
    await fireEvent.changeText(note, 'a <');
    expect(screen.getByTestId('command-menu')).toBeOnTheScreen();
    await fireEvent.changeText(note, 'a < ');
    expect(screen.queryByTestId('command-menu')).toBeNull();
    // "+" opens nothing: sums are written with it.
    await fireEvent.changeText(note, 'a < +');
    expect(screen.queryByTestId('command-menu')).toBeNull();
    expect(await savedBody()).toBe('a < +');
  });

  it('closes the "/" menu when typing goes on, and leaves a "/" in a word alone', async () => {
    const note = await startTyping('1');
    await fireEvent.changeText(note, '1/');
    expect(screen.queryByTestId('command-menu')).toBeNull();
    await fireEvent.changeText(note, '1/ ');
    await fireEvent.changeText(note, '1/ /');
    expect(screen.getByTestId('command-menu')).toBeOnTheScreen();
    await fireEvent.changeText(note, '1/ /x');
    expect(screen.queryByTestId('command-menu')).toBeNull();
  });

  it('closes a menu when the keyboard goes down, or on a second tap of its key', async () => {
    await startTyping();
    // Indent and alignment share the < menu.
    await fireEvent.press(screen.getByLabelText('Indent and alignment'));
    expect(screen.getByLabelText('Align center')).toBeOnTheScreen();
    expect(screen.getByLabelText('Increase indent')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Indent and alignment'));
    expect(screen.queryByTestId('command-menu')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Blocks'));
    expect(screen.getByLabelText('Limitations box')).toBeOnTheScreen();
    await keyboard('keyboardDidHide');
    expect(screen.queryByTestId('command-menu')).toBeNull();
  });

  it('undoes and redoes commands and typing', async () => {
    const note = await startTyping('word');
    await select(note, 0, 4);
    await fireEvent.press(screen.getByLabelText('Text formatting'));
    await fireEvent.press(screen.getByLabelText('Italic'));
    const [, toolbarUndo] = screen.getAllByLabelText('Undo');
    await fireEvent.press(toolbarUndo);
    await fireEvent.press(screen.getAllByLabelText('Redo')[1]);
    await fireEvent.press(screen.getAllByLabelText('Undo')[0]);
    expect(await savedBody()).toBe('word');
  });

  it('keeps attachments in +, and says which are coming soon', async () => {
    await startTyping();
    await fireEvent.press(screen.getByLabelText('Attach'));
    for (const label of ['Photos', 'Take photo', 'Doodle', 'File', 'Record audio']) expect(screen.getByLabelText(label)).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Scan documents, coming soon'));
    expect(dialogs.toast).toHaveBeenCalledWith('Scan documents is coming soon');
  });

  it('turns the note into a handwritten page from Doodle', async () => {
    await startTyping();
    await fireEvent.press(screen.getByLabelText('Attach'));
    await fireEvent.press(screen.getByLabelText('Doodle'));
    expect(screen.queryByPlaceholderText('Start writing…')).toBeNull();
    // Handwriting has its own undo and redo.
    expect(screen.queryByLabelText('Note settings')).toBeOnTheScreen();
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

  it('Save and open, in settings, saves the new note and opens it', async () => {
    await render(<NoteEditorScreen />);
    // A new note starts with a sheet for its title and kind.
    // (The page's own title box is behind the sheet, so the sheet's is the last.)
    await fireEvent.changeText((await screen.findAllByLabelText('Title')).at(-1)!, 'Forces');
    await fireEvent.press(screen.getByLabelText('Start writing'));
    expect(screen.getByLabelText('Title')).toHaveDisplayValue('Forces');
    await fireEvent.press(screen.getByLabelText('Note settings'));
    await fireEvent.press(screen.getByLabelText('Save and open'));
    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-new' } }));
  });

  it('leaves an unchanged note as it was, and saves one that changed', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(saved({}));
    await render(<NoteEditorScreen />);
    // The text is drawn styled inside its box.
    expect(await screen.findByText('Push and pull')).toBeOnTheScreen();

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

  it('changes the kind of note from settings', async () => {
    await render(<NoteEditorScreen />);
    await fireEvent.press(await screen.findByLabelText('Start writing'));
    await fireEvent.press(screen.getByLabelText('Note settings'));
    expect(screen.getByText('Adding to Notes › Physics')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Cornell'));
    expect(screen.getByLabelText('Cue 1')).toBeOnTheScreen();
    expect(screen.queryByPlaceholderText('Start writing…')).toBeNull();
  });
});

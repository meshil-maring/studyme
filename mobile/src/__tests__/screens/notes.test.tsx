import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import * as Clipboard from 'expo-clipboard';
import * as Speech from 'expo-speech';
import type { ReactElement } from 'react';
import { Share } from 'react-native';

import NoteScreen from '@/app/note/[id]';
import NotesScreen from '@/app/(tabs)/notes';
import FolderScreen from '@/app/folder/[id]';
import NoteCardsScreen from '@/app/note-cards';
import NoteEditorScreen from '@/app/note-editor';
import NoteLinkScreen from '@/app/note-link';
import NotePageScreen from '@/app/note-page';
import NoteTabScreen from '@/app/note-tab';
import * as noteTabs from '@/data/note-tabs';
import * as notePages from '@/data/note-pages';
import * as cards from '@/data/cards';
import * as decks from '@/data/decks';
import * as copies from '@/data/copy';
import * as folders from '@/data/folders';
import * as notes from '@/data/notes';
import * as settings from '@/data/settings';
import * as tags from '@/data/tags';
import type { FolderWithCounts, Note, Tag } from '@/data/types';
import * as attachmentFiles from '@/lib/attachment-files';
import * as dialogs from '@/lib/dialogs';
import type { NoteTab } from '@/lib/note-tabs';
import type { QuizQuestion } from '@/lib/quiz';
import { confirm } from '@/lib/confirm';
import { formatTabQuiz, parseTabQuiz } from '@/lib/tab-quiz';
import * as noteImport from '@/services/note-import';
import * as noteShare from '@/services/note-share';
import { mockRouter } from '@/test-utils/mock-router';

// The header's right-hand buttons are drawn, so the note screen's Textbook switch can be pressed.
jest.mock('expo-router', () => {
  const { mockRouter } = jest.requireActual('@/test-utils/mock-router');
  return {
    ...mockRouter,
    Stack: { Screen: ({ options }: { options?: { headerRight?: () => unknown } }) => options?.headerRight?.() ?? null },
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/copy');
jest.mock('@/data/folders', () => ({
  ...jest.requireActual('@/data/folders'),
  listFolders: jest.fn(),
  getFolder: jest.fn(),
  getFolderPath: jest.fn(),
  createFolder: jest.fn(),
  countFolderContents: jest.fn(),
  deleteFolder: jest.fn(),
  setFolderFavorite: jest.fn(),
  moveFolders: jest.fn(),
  listAllFolders: jest.fn(),
  filterFolders: jest.fn(),
}));
jest.mock('@/data/about', () => ({
  ...jest.requireActual('@/data/about'),
  getAbout: jest.fn(async () => ({ bytes: 2048, tags: ['Exam'] })),
}));
jest.mock('@/data/notes', () => ({
  ...jest.requireActual('@/data/notes'),
  listNotes: jest.fn(),
  markNoteRead: jest.fn(),
  getNote: jest.fn(),
  createNote: jest.fn(),
  listNoteAttachments: jest.fn(),
  searchNotes: jest.fn(),
  filterNotes: jest.fn(),
  listFavorites: jest.fn(),
  setNoteFavorite: jest.fn(),
  setStudyMark: jest.fn(),
  moveNotes: jest.fn(),
  deleteNote: jest.fn(),
  renameNote: jest.fn(),
  updateNote: jest.fn(),
  findLinkedNote: jest.fn(),
  listNoteTitles: jest.fn(),
}));
jest.mock('@/data/tags', () => ({
  ...jest.requireActual('@/data/tags'),
  listTags: jest.fn(),
  listTagsForNotes: jest.fn(),
  searchTags: jest.fn(),
  setNoteTags: jest.fn(),
  createTag: jest.fn(),
  findTagByName: jest.fn(),
}));
jest.mock('@/data/decks');
jest.mock('@/data/cards');
jest.mock('@/data/settings', () => ({
  ...jest.requireActual('@/data/settings'),
  isTipDismissed: jest.fn(),
  getNoteFocusSize: jest.fn(),
  setNoteFocusSize: jest.fn(),
  getNoteHandwriting: jest.fn(() => Promise.resolve(true)),
  setNoteHandwriting: jest.fn(() => Promise.resolve()),
  getShowNotePages: jest.fn(() => Promise.resolve(true)),
  setShowNotePages: jest.fn(() => Promise.resolve()),
  getViewLayout: jest.fn(() => Promise.resolve('list')),
  getNoteSections: jest.fn(() => Promise.resolve(true)),
  setNoteSections: jest.fn(() => Promise.resolve()),
  setViewLayout: jest.fn(() => Promise.resolve()),
  getNoteView: jest.fn(() => Promise.resolve(null)),
  getNoteViewDefault: jest.fn(() => Promise.resolve('auto')),
  setNoteView: jest.fn(() => Promise.resolve()),
  getTextbookPrefs: jest.fn(() => Promise.resolve(null)),
  setTextbookPrefs: jest.fn(() => Promise.resolve()),
  getNoteBookmarks: jest.fn(() => Promise.resolve([])),
  setNoteBookmarks: jest.fn(() => Promise.resolve()),
}));
// What the stand-in reader below was last given to call back with, so a test can act as the
// reader does (an action picked on selected text).
const mockReader: {
  onSelectionAction?: (action: string, selection: { text: string; position: number | null; section: string | null }) => void;
  onOpenNote?: (link: { target: string; note: string; section: string | null }) => void;
} = {};
// The textbook reader runs in a web view on phones; here it is a stand-in that shows what it was given.
jest.mock('@/components/textbook/textbook-reader', () => {
  const { Pressable, Text, View } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: (given: {
      // On Android the reader's data arrives as one encoded string (types.ts encodeReaderData).
      data: string;
      onUseStandard: () => void;
      onNavigate: (to: 'previous' | 'next') => void;
      onFocusChange: (on: boolean) => void;
      onSelectionAction?: typeof mockReader.onSelectionAction;
      onOpenNote?: typeof mockReader.onOpenNote;
    }) => {
      const props = { ...given, ...jest.requireActual('@/components/textbook/types').decodeReaderData(given.data) };
      mockReader.onSelectionAction = given.onSelectionAction;
      mockReader.onOpenNote = given.onOpenNote;
      return (
      <View testID="textbook-reader">
        <Pressable onPress={() => props.onFocusChange(!props.focus)} accessibilityRole="button">
          <Text>{props.focus ? 'Exit focus' : 'Focus'}</Text>
        </Pressable>
        <Text>Textbook: {props.chapter.title}</Text>
        <Text testID="textbook-body">{props.chapter.body}</Text>
        {props.jumpTo ? <Text testID="reader-jump-to">{JSON.stringify(props.jumpTo)}</Text> : null}
        <Pressable onPress={props.onUseStandard} accessibilityRole="button">
          <Text>Standard view</Text>
        </Pressable>
        {props.next ? (
          <Pressable onPress={() => props.onNavigate('next')} accessibilityRole="button">
            <Text>Next chapter</Text>
          </Pressable>
        ) : null}
      </View>
      );
    },
  };
});
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  maxSpeechInputLength: 4000,
}));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(() => Promise.resolve(true)) }));
// The recorder needs the microphone; it isn't opened in these tests.
jest.mock('@/components/cards/audio-recorder', () => ({ AudioRecorderModal: () => null }));
// Study sounds have their own tests (components/study/__tests__/focus-sound.test.tsx).
jest.mock('@/components/study/focus-sound', () => ({ FocusSoundButton: () => null }));

const NOW = '2026-01-01T00:00:00.000Z';

function folder(overrides: Partial<FolderWithCounts>): FolderWithCounts {
  return {
    id: 'f-1',
    parentId: null,
    name: 'Class 10',
    favoritedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    folderCount: 0,
    noteCount: 0,
    ...overrides,
  };
}

function tag(overrides: Partial<Tag>): Tag {
  return { id: 't-1', name: 'Exam 1', color: 'red', createdAt: NOW, updatedAt: NOW, deletedAt: null, ...overrides };
}

function note(overrides: Partial<Note>): Note {
  return {
    id: 'n-1',
    folderId: null,
    title: 'Speed',
    style: 'plain',
    body: '',
    rows: [],
    summary: '',
    createdBy: null,
    favoritedAt: null,
    studyMarks: [],
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.useLocalSearchParams.mockReturnValue({});
  jest.mocked(settings.isTipDismissed).mockResolvedValue(true);
  jest.mocked(settings.getNoteFocusSize).mockResolvedValue('lg');
  jest.mocked(settings.setNoteFocusSize).mockResolvedValue();
  jest.mocked(folders.listFolders).mockResolvedValue([]);
  jest.mocked(folders.getFolderPath).mockResolvedValue([]);
  jest.mocked(notes.listNotes).mockResolvedValue([]);
  jest.mocked(notes.listNoteAttachments).mockResolvedValue([]);
  jest.mocked(notes.searchNotes).mockResolvedValue({ folders: [], notes: [] });
  jest.mocked(decks.listDecks).mockResolvedValue([]);
  jest.mocked(notes.listFavorites).mockResolvedValue({ folders: [], notes: [] });
  jest.mocked(tags.listTags).mockResolvedValue([]);
  jest.mocked(tags.listTagsForNotes).mockResolvedValue(new Map());
  jest.mocked(tags.searchTags).mockResolvedValue([]);
  jest.mocked(tags.findTagByName).mockResolvedValue(null);
});

describe('Notes tab', () => {
  it('explains how to start when there is nothing yet', async () => {
    await render(<NotesScreen />);
    expect(await screen.findByText('Nothing here yet')).toBeOnTheScreen();
  });

  it('ends the notes with a Good to know card that says how to fill it', async () => {
    jest.mocked(notes.listNotes).mockResolvedValue([note({ id: 'n-1' }), note({ id: 'n-2', title: 'Velocity' })]);

    await render(<NotesScreen />);

    expect(await screen.findByLabelText('Good to know, not made yet')).toBeOnTheScreen();
    expect(screen.getByText(/these 2 notes will collect here/)).toBeOnTheScreen();

    // Tapping it makes the (empty) note there and opens it.
    jest.mocked(notes.createNote).mockResolvedValue('n-gtk');
    await fireEvent.press(screen.getByLabelText('Good to know, not made yet'));
    expect(notes.createNote).toHaveBeenCalledWith(expect.anything(), null, { title: 'Good to know', style: 'plain' });
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-gtk' } });
  });

  it('shows the Good to know note as its own card, not counted with the notes', async () => {
    jest.mocked(notes.listNotes).mockResolvedValue([
      note({ id: 'n-1' }),
      note({ id: 'n-gtk', title: 'Good to know', body: '## Speed\n- Fast\n\n## Velocity\n- Speed with direction' }),
    ]);

    await render(<NotesScreen />);

    expect(await screen.findByText('Key points from 2 notes in one place')).toBeOnTheScreen();
    expect(screen.getByText('1')).toBeOnTheScreen(); // the Notes count leaves it out
    await fireEvent.press(screen.getByLabelText('Good to know: key points from this folder'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-gtk' } });
  });

  it('lists top-level folders with what is in them, then notes', async () => {
    jest.mocked(folders.listFolders).mockResolvedValue([folder({ folderCount: 3, noteCount: 1 })]);
    jest.mocked(notes.listNotes).mockResolvedValue([note({ style: 'cornell', rows: [{ cue: 'Inertia', notes: 'Keeps moving' }] })]);

    await render(<NotesScreen />);

    expect(await screen.findByText('Class 10')).toBeOnTheScreen();
    expect(screen.getByText('3 folders · 1 note')).toBeOnTheScreen();
    expect(screen.getByText('Speed')).toBeOnTheScreen();
    expect(screen.getByText('Inertia: Keeps moving')).toBeOnTheScreen();
    expect(screen.queryByText(/^AI ·/)).toBeNull();

    await fireEvent.press(screen.getByLabelText('Class 10, 3 folders · 1 note'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/folder/[id]', params: { id: 'f-1' } });
  });

  it('has a back button to Home, as the bottom bar is hidden on Notes', async () => {
    await render(<NotesScreen />);

    await fireEvent.press(await screen.findByLabelText('Back to Home'));

    expect(mockRouter.router.replace).toHaveBeenCalledWith('/');
  });

  it('switches between list, grid and compact views, and remembers it', async () => {
    jest.mocked(notes.listNotes).mockResolvedValue([note({ body: 'Distance over time', createdBy: 'Claude' })]);

    await render(<NotesScreen />);
    expect(await screen.findByText('Distance over time')).toBeOnTheScreen();

    // The views are in the Options sheet, with sort and select.
    await fireEvent.press(screen.getByLabelText('List options'));
    expect(screen.getByLabelText('List view')).toBeSelected();
    await fireEvent.press(screen.getByLabelText('Compact view'));
    expect(screen.queryByText('Distance over time')).toBeNull(); // just the title
    expect(screen.getByText('Speed')).toBeOnTheScreen();
    expect(settings.setViewLayout).toHaveBeenLastCalledWith(expect.anything(), 'notes', 'compact');

    await fireEvent.press(screen.getByLabelText('List options'));
    await fireEvent.press(screen.getByLabelText('Grid view'));
    // A grid tile has only the picture and the title.
    expect(screen.getByText('Speed')).toBeOnTheScreen();
    expect(screen.queryByText(/^AI ·/)).toBeNull();
    expect(screen.queryByText('Distance over time')).toBeNull();
    await fireEvent.press(screen.getByLabelText('List options'));
    expect(screen.getByLabelText('Grid view')).toBeSelected();
  });

  it('creates a folder at the top level', async () => {
    await render(<NotesScreen />);
    await fireEvent.press(await screen.findByLabelText('Create'));
    await fireEvent.press(screen.getByText('New folder'));
    await fireEvent.changeText(screen.getByPlaceholderText(/e\.g\. Class 10/), 'Class 10');
    await fireEvent.press(screen.getByText('Save'));

    expect(folders.createFolder).toHaveBeenCalledWith(expect.anything(), { parentId: null, name: 'Class 10' });
  });

  it('shows favourites from every folder from the chips at the top, until All', async () => {
    jest.mocked(notes.listNotes).mockResolvedValue([note({})]);
    jest.mocked(notes.listFavorites).mockResolvedValue({
      folders: [],
      notes: [{ ...note({ id: 'n-9', title: 'Inertia', favoritedAt: NOW }), path: [] }],
    });
    await render(<NotesScreen />);
    expect(await screen.findByText('Speed')).toBeOnTheScreen();
    expect(screen.queryByText('Inertia')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Show favourite'));
    expect(await screen.findByText('Inertia')).toBeOnTheScreen();
    expect(screen.queryByText('Speed')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Show all'));
    expect(await screen.findByText('Speed')).toBeOnTheScreen();
  });

  it('shows only folders or only files from the chips at the top', async () => {
    jest.mocked(folders.listFolders).mockResolvedValue([folder({})]);
    jest.mocked(notes.listNotes).mockResolvedValue([note({})]);
    await render(<NotesScreen />);
    await screen.findByText('Speed');

    await fireEvent.press(screen.getByLabelText('Show folder'));
    expect(screen.getByText('Class 10')).toBeOnTheScreen();
    expect(screen.queryByText('Speed')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Show files'));
    expect(screen.getByText('Speed')).toBeOnTheScreen();
    expect(screen.queryByText('Class 10')).toBeNull();
  });

  it('stars a folder with its star button', async () => {
    jest.mocked(folders.listFolders).mockResolvedValue([folder({})]);
    await render(<NotesScreen />);
    await fireEvent.press(await screen.findByLabelText('Add Class 10 to favourites'));
    await waitFor(() => expect(folders.setFolderFavorite).toHaveBeenCalledWith(expect.anything(), 'f-1', true));
  });

  it('stars a note with its star button, without opening it', async () => {
    jest.mocked(notes.listNotes).mockResolvedValue([note({})]);
    await render(<NotesScreen />);

    await fireEvent.press(await screen.findByLabelText('Add Speed to favourites'));

    await waitFor(() => expect(notes.setNoteFavorite).toHaveBeenCalledWith(expect.anything(), 'n-1', true));
    expect(mockRouter.router.push).not.toHaveBeenCalled();
  });

  it('shows what a note is marked as, by name and down its left edge', async () => {
    jest.mocked(notes.listNotes).mockResolvedValue([
      note({ studyMarks: ['important', 'read'] }),
      note({ id: 'n-2', title: 'Force' }),
    ]);
    await render(<NotesScreen />);

    expect(await screen.findByText('Important')).toBeOnTheScreen();
    expect(screen.getByText('Read')).toBeOnTheScreen();
    expect(screen.getAllByTestId('study-mark-edge')).toHaveLength(1);
  });

  it('marks the picked notes from More', async () => {
    jest.mocked(notes.listNotes).mockResolvedValue([note({}), note({ id: 'n-2', title: 'Force' })]);
    await render(<NotesScreen />);
    await fireEvent(await screen.findByText('Speed'), 'longPress');
    await fireEvent.press(screen.getByText('Force'));
    await fireEvent.press(screen.getByText('More'));
    await fireEvent.press(screen.getByText('Mark as…'));

    await fireEvent.press(await screen.findByLabelText('Need to recall'));
    await waitFor(() =>
      expect(notes.setStudyMark).toHaveBeenCalledWith(expect.anything(), ['n-1', 'n-2'], 'recall', true),
    );
  });

  it('drops the Folders and Notes headings when their switch is turned off', async () => {
    jest.mocked(folders.listFolders).mockResolvedValue([folder({})]);
    jest.mocked(notes.listNotes).mockResolvedValue([note({})]);
    await render(<NotesScreen />);
    expect(await screen.findByLabelText('Folders section, 1')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('List options'));
    await fireEvent.press(screen.getByRole('switch', { name: /Separate folders and notes/ }));

    expect(screen.queryByLabelText('Folders section, 1')).toBeNull();
    expect(screen.queryByLabelText('Notes section, 1')).toBeNull();
    expect(screen.getByText('Class 10')).toBeOnTheScreen();
    expect(screen.getByText('Speed')).toBeOnTheScreen();
    expect(settings.setNoteSections).toHaveBeenCalledWith(expect.anything(), false);
  });

  it('renames a selected note from More', async () => {
    jest.mocked(notes.listNotes).mockResolvedValue([note({})]);
    await render(<NotesScreen />);
    await fireEvent(await screen.findByText('Speed'), 'longPress');

    await fireEvent.press(screen.getByText('More'));
    await fireEvent.press(screen.getByText('Rename'));
    await fireEvent.changeText(screen.getByDisplayValue('Speed'), 'Velocity');
    await fireEvent.press(screen.getByText('Save'));

    await waitFor(() => expect(notes.renameNote).toHaveBeenCalledWith(expect.anything(), 'n-1', 'Velocity'));
  });

  it('opens the summarizer or the study assistant for one selected note', async () => {
    jest.mocked(notes.listNotes).mockResolvedValue([note({})]);
    await render(<NotesScreen />);
    await fireEvent(await screen.findByText('Speed'), 'longPress');
    await fireEvent.press(screen.getByText('More'));
    await fireEvent.press(screen.getByText('Summarize with AI'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/summarize', params: { noteId: 'n-1' } });

    await fireEvent(await screen.findByText('Speed'), 'longPress');
    await fireEvent.press(screen.getByText('More'));
    await fireEvent.press(screen.getByText('Ask the study assistant'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/assistant/[id]', params: { id: 'new', noteId: 'n-1' } });

    await fireEvent(await screen.findByText('Speed'), 'longPress');
    await fireEvent.press(screen.getByText('More'));
    await fireEvent.press(screen.getByText('Make a quiz'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/quiz-new', params: { noteId: 'n-1' } });
  });

  it('copies a selected note, and pastes it into the folder being shown', async () => {
    jest.mocked(notes.listNotes).mockResolvedValue([note({})]);
    await render(<NotesScreen />);
    await fireEvent(await screen.findByText('Speed'), 'longPress');

    await fireEvent.press(screen.getByText('More'));
    await fireEvent.press(screen.getByText('Details'));
    expect(screen.getByText('Created by')).toBeOnTheScreen();
    expect(await screen.findByText('2 KB')).toBeOnTheScreen();
    expect(screen.getByText('Exam')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Close details'));

    await fireEvent.press(screen.getByText('Copy'));
    expect(screen.getByText('1 item copied')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Paste here'));

    await waitFor(() =>
      expect(copies.copyItems).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ noteIds: ['n-1'] }), null),
    );
    await waitFor(() => expect(screen.queryByText('Paste here')).toBeNull());
  });

  it('keeps the form open when the folder name is already used', async () => {
    const { FolderNameTakenError } = jest.requireActual('@/data/folders');
    jest.mocked(folders.createFolder).mockRejectedValue(new FolderNameTakenError('Class 10'));
    const alert = jest.spyOn(dialogs, 'tell').mockImplementation(() => {});

    await render(<NotesScreen />);
    await fireEvent.press(await screen.findByLabelText('Create'));
    await fireEvent.press(screen.getByText('New folder'));
    await fireEvent.changeText(screen.getByPlaceholderText(/e\.g\. Class 10/), 'class 10');
    await fireEvent.press(screen.getByText('Save'));

    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith('Name already used', 'There is already a folder called "Class 10" here.'),
    );
    expect(screen.getByDisplayValue('class 10')).toBeOnTheScreen();
  });

  it('warns how much is inside before deleting a folder', async () => {
    jest.mocked(folders.listFolders).mockResolvedValue([folder({})]);
    jest.mocked(folders.countFolderContents).mockResolvedValue({ folders: 4, notes: 9 });
    const { confirm } = jest.requireMock('@/lib/confirm');

    await render(<NotesScreen />);
    await fireEvent(await screen.findByText('Class 10'), 'longPress');
    await fireEvent.press(screen.getByText('Delete'));

    await waitFor(() => expect(folders.deleteFolder).toHaveBeenCalledWith(expect.anything(), 'f-1'));
    expect(confirm).toHaveBeenCalledWith(
      'Delete selected?',
      '1 folder will be moved to the recycle bin, with everything inside (4 folders and 9 notes). You can restore it from there for 30 days.',
    );
  });

  describe('select mode', () => {
    beforeEach(() => {
      jest.mocked(folders.listFolders).mockResolvedValue([folder({}), folder({ id: 'f-2', name: 'Class 9' })]);
      jest.mocked(notes.listNotes).mockResolvedValue([note({ id: 'n-1' }), note({ id: 'n-2', title: 'Velocity' })]);
    });

    it('ticks folders and notes and deletes them together', async () => {
      jest.mocked(folders.countFolderContents).mockResolvedValue({ folders: 0, notes: 3 });
      const { confirm } = jest.requireMock('@/lib/confirm');

      await render(<NotesScreen />);
      await fireEvent.press(await screen.findByLabelText('List options'));
      await fireEvent.press(screen.getByLabelText('Select'));
      expect(screen.getByText('Tap to select')).toBeOnTheScreen();

      await fireEvent.press(screen.getByLabelText('Class 10, Empty'));
      await fireEvent.press(screen.getByText('Velocity'));
      expect(screen.getByText('2 selected')).toBeOnTheScreen();
      expect(mockRouter.router.push).not.toHaveBeenCalled(); // tapping ticks, it doesn't open

      await fireEvent.press(screen.getByText('Delete'));
      await waitFor(() => expect(notes.deleteNote).toHaveBeenCalledWith(expect.anything(), 'n-2'));
      expect(confirm).toHaveBeenCalledWith(
        'Delete selected?',
        '1 folder and 1 note will be moved to the recycle bin, with everything inside (3 notes). You can restore them from there for 30 days.',
      );
      expect(folders.deleteFolder).toHaveBeenCalledWith(expect.anything(), 'f-1');
      expect(folders.deleteFolder).toHaveBeenCalledTimes(1);
      expect(await screen.findByLabelText('Create')).toBeOnTheScreen(); // back out of select mode
    });

    it('starts with a long press, selects all, and stars everything', async () => {
      await render(<NotesScreen />);
      await fireEvent(await screen.findByText('Speed'), 'longPress');
      expect(screen.getByText('1 selected')).toBeOnTheScreen();

      await fireEvent.press(screen.getByText('Select all'));
      expect(screen.getByText('4 selected')).toBeOnTheScreen();

      await fireEvent.press(screen.getByText('More'));
      await fireEvent.press(screen.getByText('Favourite'));
      await waitFor(() => expect(notes.setNoteFavorite).toHaveBeenCalledTimes(2));
      expect(folders.setFolderFavorite).toHaveBeenCalledWith(expect.anything(), 'f-2', true);
      expect(notes.setNoteFavorite).toHaveBeenCalledWith(expect.anything(), 'n-1', true);
    });

    it('moves the ticked items into a folder, leaving out the ones being moved', async () => {
      jest.mocked(folders.listAllFolders).mockResolvedValue([
        folder({}),
        folder({ id: 'f-2', name: 'Class 9' }),
        folder({ id: 'f-3', name: 'Physics', parentId: 'f-1' }),
      ]);

      await render(<NotesScreen />);
      await fireEvent.press(await screen.findByLabelText('List options'));
      await fireEvent.press(screen.getByLabelText('Select'));
      await fireEvent.press(screen.getByLabelText('Class 9, Empty'));
      await fireEvent.press(screen.getByText('Speed'));
      await fireEvent.press(screen.getByText('More'));
      await fireEvent.press(screen.getByText('Move'));

      expect(await screen.findByText('Move 1 folder and 1 note to')).toBeOnTheScreen();
      expect(screen.getByLabelText('Move to Class 10 › Physics')).toBeOnTheScreen();
      expect(screen.queryByLabelText('Move to Class 9')).toBeNull();
      await fireEvent.press(screen.getByLabelText('Move to Class 10'));

      await waitFor(() => expect(notes.moveNotes).toHaveBeenCalledWith(expect.anything(), ['n-1'], 'f-1'));
      expect(folders.moveFolders).toHaveBeenCalledWith(expect.anything(), ['f-2'], 'f-1');
    });

    it('groups the ticked items together in a new folder', async () => {
      jest.mocked(folders.createFolder).mockResolvedValue('f-new');

      await render(<NotesScreen />);
      await fireEvent.press(await screen.findByLabelText('List options'));
      await fireEvent.press(screen.getByLabelText('Select'));
      await fireEvent.press(screen.getByLabelText('Class 10, Empty'));
      await fireEvent.press(screen.getByText('Speed'));
      await fireEvent.press(screen.getByLabelText('Put selected items in a new folder'));

      expect(screen.getByText('New folder for 1 folder and 1 note')).toBeOnTheScreen();
      await fireEvent.changeText(screen.getByPlaceholderText(/e\.g\. Class 10/), 'Term 1');
      await fireEvent.press(screen.getByText('Save'));

      await waitFor(() => expect(notes.moveNotes).toHaveBeenCalledWith(expect.anything(), ['n-1'], 'f-new'));
      expect(folders.createFolder).toHaveBeenCalledWith(expect.anything(), { parentId: null, name: 'Term 1' });
      expect(folders.moveFolders).toHaveBeenCalledWith(expect.anything(), ['f-1'], 'f-new');
      expect(screen.queryByText('2 selected')).toBeNull(); // select mode is over
    });

    it('says why a move failed and keeps the selection', async () => {
      const { FolderNameTakenError } = jest.requireActual('@/data/folders');
      jest.mocked(folders.listAllFolders).mockResolvedValue([folder({}), folder({ id: 'f-2', name: 'Class 9' })]);
      jest.mocked(folders.moveFolders).mockRejectedValue(new FolderNameTakenError('Class 9'));
      const alert = jest.spyOn(dialogs, 'tell').mockImplementation(() => {});

      await render(<NotesScreen />);
      await fireEvent.press(await screen.findByLabelText('List options'));
      await fireEvent.press(screen.getByLabelText('Select'));
      await fireEvent.press(screen.getByLabelText('Class 9, Empty'));
      await fireEvent.press(screen.getByText('More'));
      await fireEvent.press(screen.getByText('Move'));
      await fireEvent.press(await screen.findByLabelText('Move to Class 10'));

      await waitFor(() =>
        expect(alert).toHaveBeenCalledWith(
          'Name already used',
          'There is already a folder called "Class 9" here. Rename one of them first.',
        ),
      );
      expect(notes.moveNotes).not.toHaveBeenCalled();
      expect(screen.getByText('1 selected')).toBeOnTheScreen();
    });
  });

  it('searches every note and shows where each one is', async () => {
    jest.useFakeTimers();
    jest.mocked(notes.searchNotes).mockResolvedValue({
      folders: [],
      notes: [{ ...note({ body: 'Velocity has a direction' }), path: [{ id: 'f-1', name: 'Class 10' }, { id: 'f-2', name: 'Physics' }] }],
    });

    await render(<NotesScreen />);
    await fireEvent.press(screen.getByLabelText('Search'));
    await fireEvent.changeText(screen.getByLabelText('Search notes'), 'velocity');
    await act(async () => {
      jest.advanceTimersByTime(200);
    });

    expect(await screen.findByText('Notes › Class 10 › Physics')).toBeOnTheScreen();
    expect(screen.getByText('Velocity has a direction')).toBeOnTheScreen();
    expect(notes.searchNotes).toHaveBeenCalledWith(expect.anything(), 'velocity', undefined);
    jest.useRealTimers();
  });

  it('filters notes from every folder, and clears back to the folders', async () => {
    jest.mocked(tags.listTags).mockResolvedValue([{ ...tag({}), noteCount: 1 }]);
    jest.mocked(notes.filterNotes).mockResolvedValue({
      notes: [{ ...note({ title: 'Inertia' }), path: [{ id: 'f-1', name: 'Class 10' }] }],
      total: 5,
    });

    await render(<NotesScreen />);
    await fireEvent.press(await screen.findByLabelText('Filter notes'));
    await fireEvent.press(screen.getByLabelText('Cornell'));
    await fireEvent.press(await screen.findByLabelText('Tag Exam 1'));
    await fireEvent.press(screen.getByText('Done'));

    expect(await screen.findByText('Showing 1 of 5 notes')).toBeOnTheScreen();
    expect(screen.getByText('Notes › Class 10')).toBeOnTheScreen();
    expect(screen.getByLabelText('Filter notes, 2 on')).toBeOnTheScreen();
    await waitFor(() =>
      expect(notes.filterNotes).toHaveBeenLastCalledWith(expect.anything(), '', {
        favoritesOnly: false,
        aiOnly: false,
        styles: ['cornell'],
        marks: [],
        tagIds: ['t-1'],
      }, undefined),
    );

    await fireEvent.press(screen.getByText('Clear filters'));
    expect(await screen.findByLabelText('Create')).toBeOnTheScreen();
    expect(screen.queryByText('Showing 1 of 5 notes')).toBeNull();
  });

  it('opens the search box over the title and back button, and closes it again', async () => {
    await render(<NotesScreen />);
    expect(screen.queryByLabelText('Search notes')).toBeNull();

    await fireEvent.press(await screen.findByLabelText('Search'));
    expect(screen.getByLabelText('Search notes')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Back to Home')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Close search'));
    expect(screen.queryByLabelText('Search notes')).toBeNull();
    expect(screen.getByLabelText('Back to Home')).toBeOnTheScreen();
  });

  it('collapses and shows the folders and notes sections', async () => {
    jest.mocked(folders.listFolders).mockResolvedValue([folder({ folderCount: 3, noteCount: 1 })]);
    jest.mocked(notes.listNotes).mockResolvedValue([note({})]);

    await render(<NotesScreen />);
    await fireEvent.press(await screen.findByLabelText('Folders section, 1'));

    expect(screen.queryByText('Class 10')).toBeNull();
    expect(screen.getByText('Speed')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Notes section, 1'));
    expect(screen.queryByText('Speed')).toBeNull();

    // Select mode shows everything, so nothing hidden gets ticked.
    await fireEvent.press(screen.getByLabelText('List options'));
    await fireEvent.press(screen.getByLabelText('Select'));
    expect(screen.getByText('Class 10')).toBeOnTheScreen();
    expect(screen.getByText('Speed')).toBeOnTheScreen();
  });

  it('goes straight to any folder in the path at the top', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'f-3' });
    jest.mocked(folders.getFolder).mockResolvedValue(folder({ id: 'f-3', name: 'Topic 1' }));
    jest.mocked(folders.getFolderPath).mockResolvedValue([
      { id: 'f-1', name: 'History' },
      { id: 'f-2', name: 'Chapter 1' },
      { id: 'f-3', name: 'Topic 1' },
    ]);
    jest.mocked(folders.listFolders).mockResolvedValue([]);
    jest.mocked(notes.listNotes).mockResolvedValue([]);

    await render(<FolderScreen />);
    await fireEvent.press(await screen.findByLabelText('Go to History'));
    expect(mockRouter.router.dismissTo).toHaveBeenLastCalledWith({ pathname: '/folder/[id]', params: { id: 'f-1' } });

    await fireEvent.press(screen.getByLabelText('Go to Notes'));
    expect(mockRouter.router.dismissTo).toHaveBeenLastCalledWith('/notes');
    // The folder being shown is not a link.
    expect(screen.queryByLabelText('Go to Topic 1')).toBeNull();
  });

  it('searches only inside the folder it is opened from', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'f-1' });
    jest.mocked(folders.getFolder).mockResolvedValue(folder({ name: 'History' }));
    jest.mocked(folders.getFolderPath).mockResolvedValue([{ id: 'f-1', name: 'History' }]);
    jest.mocked(folders.listFolders).mockResolvedValue([]);
    jest.mocked(notes.listNotes).mockResolvedValue([]);
    jest.mocked(notes.searchNotes).mockResolvedValue({
      folders: [],
      notes: [{ ...note({ title: 'Independence' }), path: [{ id: 'f-1', name: 'History' }] }],
    });

    await render(<FolderScreen />);
    await fireEvent.press(await screen.findByLabelText('Search'));
    await fireEvent.changeText(screen.getByLabelText('Search in History'), 'indep');

    expect(await screen.findByText('Independence')).toBeOnTheScreen();
    expect(notes.searchNotes).toHaveBeenLastCalledWith(expect.anything(), 'indep', 'f-1');
    expect(screen.queryByLabelText('Create')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Close search'));
    expect(screen.getByLabelText('Create')).toBeOnTheScreen();
  });

  it('filters only inside the folder, and its back button goes back', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'f-1' });
    jest.mocked(folders.getFolder).mockResolvedValue(folder({ name: 'History' }));
    jest.mocked(folders.getFolderPath).mockResolvedValue([{ id: 'f-1', name: 'History' }]);
    jest.mocked(folders.listFolders).mockResolvedValue([]);
    jest.mocked(notes.listNotes).mockResolvedValue([]);
    jest.mocked(tags.listTags).mockResolvedValue([]);
    jest.mocked(notes.filterNotes).mockResolvedValue({ notes: [], total: 2 });

    await render(<FolderScreen />);
    await fireEvent.press(await screen.findByLabelText('Back'));
    expect(mockRouter.router.back).toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Filter notes'));
    await fireEvent.press(screen.getByLabelText('Cornell'));

    expect(await screen.findByText('Showing 0 of 2 notes')).toBeOnTheScreen();
    expect(notes.filterNotes).toHaveBeenLastCalledWith(
      expect.anything(),
      '',
      expect.objectContaining({ styles: ['cornell'] }),
      'f-1',
    );
  });

  it('can show only folders or only notes', async () => {
    jest.mocked(folders.filterFolders).mockResolvedValue({
      folders: [{ ...folder({ name: 'Physics' }), path: [{ id: 'f-1', name: 'Class 10' }] }],
      total: 3,
    });
    jest.mocked(notes.filterNotes).mockResolvedValue({ notes: [{ ...note({ title: 'Inertia' }), path: [] }], total: 1 });

    await render(<NotesScreen />);
    await fireEvent.press(await screen.findByLabelText('Filter notes'));
    await fireEvent.press(screen.getByLabelText('Folders only'));
    // Folders have no type, so that filter goes away.
    expect(screen.queryByLabelText('Cornell')).toBeNull();

    expect(await screen.findByText('Showing 1 of 3 folders')).toBeOnTheScreen();
    expect(screen.getByText('Physics')).toBeOnTheScreen();
    expect(screen.queryByText('Inertia')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Notes only'));

    expect(await screen.findByText('Showing 1 of 1 note')).toBeOnTheScreen();
    expect(screen.getByText('Inertia')).toBeOnTheScreen();
    expect(screen.queryByText('Physics')).toBeNull();
  });
});

describe('Note editor', () => {
  it('saves a new Cornell note in the folder it was opened from', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ folderId: 'f-2' });
    jest.mocked(notes.createNote).mockResolvedValue('n-new');
    jest.mocked(tags.listTags).mockResolvedValue([{ ...tag({}), noteCount: 0 }]);
    jest.mocked(tags.createTag).mockResolvedValue('t-new');

    await render(<NoteEditorScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Forces');
    await fireEvent.press(screen.getByLabelText('Cornell notes: Cues, notes and a summary'));
    await fireEvent.changeText(screen.getByLabelText('Cue 1'), 'What is inertia?');
    await fireEvent.changeText(screen.getByLabelText('Notes 1'), 'Objects keep moving');
    await fireEvent.press(screen.getByText('Add row'));
    await fireEvent.changeText(screen.getByLabelText('Cue 2'), 'F = ?');
    await fireEvent.changeText(screen.getByLabelText('Summary'), 'Newton');
    // Pick an existing tag and make a new one.
    await fireEvent.press(screen.getByLabelText('Tag Exam 1'));
    await fireEvent.changeText(screen.getByLabelText('New tag'), 'Hard');
    await fireEvent.press(screen.getByLabelText('Add tag'));
    expect(screen.getByLabelText('Tag Hard')).toBeChecked();
    await fireEvent.press(screen.getByLabelText('Save'));

    await waitFor(() =>
      expect(notes.createNote).toHaveBeenCalledWith(expect.anything(), 'f-2', {
        title: 'Forces',
        style: 'cornell',
        body: '',
        rows: [
          { cue: 'What is inertia?', notes: 'Objects keep moving' },
          { cue: 'F = ?', notes: '' },
        ],
        summary: 'Newton',
      }),
    );
    expect(tags.createTag).toHaveBeenCalledWith(expect.anything(), { name: 'Hard', color: 'teal' }); // next colour after the one tag
    expect(tags.setNoteTags).toHaveBeenCalledWith(expect.anything(), 'n-new', ['t-1', 't-new']);
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-new' } });
  });

  it('needs a title to save', async () => {
    await render(<NoteEditorScreen />);
    expect(await screen.findByText('Add a title to save this note')).toBeOnTheScreen();
    expect(screen.getByLabelText('Save')).toBeDisabled();
  });
});

describe('Note screen', () => {
  it('shows images an AI app attached, with captions, apart from other files', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Where roads meet.' }));
    const attachment = {
      noteId: 'n-1',
      mimeType: null,
      createdAt: '2026-11-27T10:00:00.000Z',
      caption: null,
      altText: null,
      sourceUrl: null,
      remoteKey: 'u/user-1/x',
    };
    jest.mocked(notes.listNoteAttachments).mockResolvedValue([
      { ...attachment, id: 'a', kind: 'image', uri: 'file:///a.png', name: 'a.png', position: 0, caption: 'Figure 1: A crossroads' },
      { ...attachment, id: 'b', kind: 'image', uri: '', name: 'b.png', position: 1 },
      { ...attachment, id: 'c', kind: 'pdf', uri: 'file:///c.pdf', name: 'Signal timing.pdf', position: 2 },
    ]);

    await render(<NoteScreen />);

    expect(await screen.findByText('Images')).toBeOnTheScreen();
    expect(screen.getByText('Figure 1: A crossroads')).toBeOnTheScreen();
    expect(screen.getByText('This image appears after the next sync.')).toBeOnTheScreen();
    expect(screen.getByText('Attachments')).toBeOnTheScreen();
    expect(screen.getByText('Signal timing.pdf')).toBeOnTheScreen();
  });

  it('shows a plain note like an article: reading time, and contents for a longer note', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(
      note({ body: '# What is a wave\nEnergy moves.\n## Types\n- Transverse\n## Speed of sound\n340 m/s in air' }),
    );

    await render(<NoteScreen />);

    expect(await screen.findByText('1 min read · 3 sections')).toBeOnTheScreen();
    expect(screen.getByText('Contents')).toBeOnTheScreen();
    expect(screen.getByLabelText('Go to Speed of sound')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Go to Types'));
    // The sections themselves are all there, headings included.
    expect(screen.getByText('340 m/s in air')).toBeOnTheScreen();
    expect(screen.getAllByText('Types').length).toBeGreaterThanOrEqual(2);
  });

  it('leaves out the contents for a short plain note', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Speed: distance ÷ time' }));

    await render(<NoteScreen />);

    expect(await screen.findByText('1 min read')).toBeOnTheScreen();
    expect(screen.queryByText('Contents')).toBeNull();
  });

  it('shows an image inside its Cornell row, and every image in focus mode', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(
      note({
        style: 'cornell',
        rows: [
          { cue: 'Layout?', notes: '- Four arms\n:::image upload-1' },
          { cue: 'Control?', notes: '- Signals' },
        ],
        summary: 'Where roads meet.',
      }),
    );
    const attachment = { noteId: 'n-1', kind: 'image' as const, mimeType: 'image/png', createdAt: '2026-11-27T10:00:00.000Z', altText: null, sourceUrl: null };
    jest.mocked(notes.listNoteAttachments).mockResolvedValue([
      { ...attachment, id: 'row-1', uri: 'file:///a.png', name: 'a.png', position: 0, caption: 'Figure 1: Layout', remoteKey: 'u/user-1/upload-1' },
      { ...attachment, id: 'row-2', uri: 'file:///b.png', name: 'b.png', position: 1, caption: 'Figure 2: Extra', remoteKey: 'u/user-1/b' },
    ]);

    await render(<NoteScreen />);

    // In the row, and not again at the end; the other image is at the end.
    expect(await screen.findByText('Figure 1: Layout')).toBeOnTheScreen();
    expect(screen.getAllByText('Figure 1: Layout')).toHaveLength(1);
    expect(screen.getByText('Image')).toBeOnTheScreen();
    expect(screen.getByText('Figure 2: Extra')).toBeOnTheScreen();
    expect(screen.queryByText(/:::image/)).toBeNull();

    await fireEvent.press(screen.getByText('Focus'));
    expect(await screen.findByLabelText('Exit focus mode')).toBeOnTheScreen();
    expect(screen.getByText('Figure 1: Layout')).toBeOnTheScreen();
    expect(screen.getByText('Figure 2: Extra')).toBeOnTheScreen();
  });

  it('shows the tags on a note and opens one', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Speed: distance ÷ time' }));
    jest.mocked(tags.listTagsForNotes).mockResolvedValue(new Map([['n-1', [tag({})]]]));

    await render(<NoteScreen />);

    expect(await screen.findByText('Exam 1')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Open tag Exam 1'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/tag/[id]', params: { id: 't-1' } });
  });

  it('highlights a section from the first word tapped to the last, and undoes it', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Roads meet at junctions.' }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('Highlight words'));
    await fireEvent.press(screen.getByText('meet'));
    await fireEvent.press(screen.getByText('junctions.'));

    expect(notes.updateNote).toHaveBeenLastCalledWith(
      expect.anything(),
      'n-1',
      expect.objectContaining({ body: 'Roads ==meet at junctions.==' }),
    );

    await fireEvent.press(screen.getByText('Undo'));
    expect(notes.updateNote).toHaveBeenLastCalledWith(
      expect.anything(),
      'n-1',
      expect.objectContaining({ body: 'Roads meet at junctions.' }),
    );

    await fireEvent.press(screen.getByText('Done'));
    expect(await screen.findByText('Focus')).toBeOnTheScreen();
  });

  it('opens focus mode with only the note, resizes text, and exits', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Speed: distance ÷ time' }));
    jest.mocked(tags.listTagsForNotes).mockResolvedValue(new Map([['n-1', [tag({})]]]));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByText('Focus'));

    expect(await screen.findByLabelText('Exit focus mode')).toBeOnTheScreen();
    expect(screen.getByText('Speed: distance ÷ time')).toBeOnTheScreen();
    expect(screen.queryByText('Exam 1')).toBeNull();
    expect(screen.queryByText(/Make flashcards/)).toBeNull();

    await fireEvent.press(screen.getByLabelText('Larger text'));
    expect(settings.setNoteFocusSize).toHaveBeenCalledWith(expect.anything(), 'xl');
    expect(screen.getByLabelText('Larger text')).toBeDisabled();

    await fireEvent.press(screen.getByLabelText('Exit focus mode'));
    expect(await screen.findByText('Exam 1')).toBeOnTheScreen();
  });

  it('covers Cornell notes in focus mode until each one is tapped', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(
      note({ style: 'cornell', rows: [{ cue: 'What is speed?', notes: 'Distance over time' }] }),
    );

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByText('Focus'));
    await fireEvent.press(await screen.findByLabelText('Cover notes to test yourself'));

    expect(screen.getByText('What is speed?')).toBeOnTheScreen();
    expect(screen.queryByText('Distance over time')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Show notes for What is speed?'));
    expect(screen.getByText('Distance over time')).toBeOnTheScreen();
  });

  it('shows a Cornell note with its diagram and boxes', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(
      note({
        style: 'cornell',
        title: 'Rotary',
        rows: [
          {
            cue: 'What does it look like?',
            notes: ':::diagram Rotary layout\n<svg viewBox="0 0 400 300"><circle r="50"/></svg>\n:::',
          },
          { cue: 'Pros and cons?', notes: ':::good Advantages\n- Smooth flow\n:::\n:::bad Limitations\n- Needs land\n:::' },
        ],
        summary: 'A large circular intersection.',
      }),
    );

    await render(<NoteScreen />);

    // A classic Cornell sheet: cue and notes columns, the summary along the bottom.
    expect(await screen.findByText('Cues')).toBeOnTheScreen();
    expect(screen.getByText('Summary')).toBeOnTheScreen();
    expect(screen.getByText('A large circular intersection.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Diagram: Rotary layout. Tap to enlarge.')).toBeOnTheScreen();
    expect(screen.getByText('Smooth flow')).toBeOnTheScreen();
    expect(screen.getByText('Needs land')).toBeOnTheScreen();
    expect(screen.queryByText(/<svg|:::/)).toBeNull();
  });

  it('turns off focus mode for an empty note', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({}));

    await render(<NoteScreen />);

    expect(await screen.findByText('This note is empty. Tap to start writing.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Focus'));
    expect(screen.queryByLabelText('Exit focus mode')).toBeNull();
  });

  it('steps to the previous and next note in the same folder', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-2' });
    const inFolder = [
      note({ id: 'n-1', folderId: 'f-1', title: 'Speed' }),
      note({ id: 'n-2', folderId: 'f-1', title: 'Velocity', body: 'Speed with a direction' }),
      note({ id: 'n-3', folderId: 'f-1', title: 'Acceleration' }),
    ];
    jest.mocked(notes.getNote).mockResolvedValue(inFolder[1]);
    jest.mocked(notes.listNotes).mockResolvedValue(inFolder);

    await render(<NoteScreen />);

    expect(await screen.findByText('2 / 3')).toBeOnTheScreen();
    expect(notes.listNotes).toHaveBeenCalledWith(expect.anything(), 'f-1');
    await fireEvent.press(screen.getByLabelText('Next note: Acceleration'));
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-3' } });
    await fireEvent.press(screen.getByLabelText('Previous note: Speed'));
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-1' } });
  });

  it('steps through the folder in focus mode, staying in focus mode', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    const inFolder = [
      note({ id: 'n-1', folderId: 'f-1', title: 'Speed', body: 'Distance ÷ time' }),
      note({ id: 'n-2', folderId: 'f-1', title: 'Velocity' }),
    ];
    jest.mocked(notes.getNote).mockResolvedValue(inFolder[0]);
    jest.mocked(notes.listNotes).mockResolvedValue(inFolder);

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByText('Focus'));

    expect(await screen.findByLabelText('Exit focus mode')).toBeOnTheScreen();
    expect(screen.getByText('1 / 2')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Next note: Velocity'));
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-2', focus: '1' } });
  });

  it('opens straight into focus mode when asked to', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-2', focus: '1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ id: 'n-2', title: 'Velocity', body: 'Speed with a direction' }));

    await render(<NoteScreen />);

    expect(await screen.findByLabelText('Exit focus mode')).toBeOnTheScreen();
  });

  it('hides previous and next for a note on its own', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Speed: distance ÷ time' }));

    await render(<NoteScreen />);

    expect(await screen.findByText('Speed: distance ÷ time')).toBeOnTheScreen();
    expect(screen.queryByText('Previous')).toBeNull();
    expect(notes.listNotes).toHaveBeenCalledWith(expect.anything(), null); // top level
  });
});

describe('Make flashcards', () => {
  it('suggests cards from the note and adds the ticked ones to a new deck', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(
      note({
        title: 'Motion',
        style: 'cornell',
        rows: [
          { cue: 'Speed?', notes: 'distance ÷ time' },
          { cue: 'Velocity?', notes: 'speed with direction' },
        ],
      }),
    );
    jest.mocked(decks.createDeck).mockResolvedValue('d-new');

    await render(<NoteCardsScreen />);

    expect(await screen.findByDisplayValue('Speed?')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Include card 2'));
    expect(screen.getByDisplayValue('Motion')).toBeOnTheScreen(); // new deck named after the note
    await fireEvent.press(screen.getByText('Add 1 card'));

    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/deck/[id]', params: { id: 'd-new' } }));
    expect(decks.createDeck).toHaveBeenCalledWith(expect.anything(), { name: 'Motion' });
    expect(cards.createCard).toHaveBeenCalledTimes(1);
    expect(cards.createCard).toHaveBeenCalledWith(expect.anything(), 'd-new', { front: 'Speed?', back: 'distance ÷ time', noteId: 'n-1' });
  });
});

describe('Note header: read aloud and the ⋮ menu', () => {
  // The speaker and menu sit in the header, which the test router doesn't normally draw.
  const plainScreen = mockRouter.Stack.Screen;
  beforeEach(() => {
    mockRouter.Stack.Screen = (({ options }: { options?: { headerRight?: () => React.ReactNode } }) =>
      options?.headerRight?.() ?? null) as typeof plainScreen;
  });
  afterEach(() => {
    mockRouter.Stack.Screen = plainScreen;
  });

  /** What the voice was asked to say, in order. */
  const said = () => jest.mocked(Speech.speak).mock.calls.map((call) => call[0]);
  /** Finishes the sentence the voice is on. */
  const finishSentence = () => act(() => jest.mocked(Speech.speak).mock.calls.at(-1)?.[1]?.onDone?.());

  it('reads the note out sentence by sentence and stops when tapped again', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: '**Speed**: distance ÷ time' }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('Read note aloud'));

    expect(said()).toEqual(['Speed']);
    expect(screen.getByLabelText('Reading: Speed')).toBeOnTheScreen();
    await finishSentence();
    expect(said()).toEqual(['Speed', 'Speed: distance ÷ time']);
    expect(screen.getByLabelText('Reading: Speed: distance ÷ time')).toBeOnTheScreen(); // the player follows the voice
    expect(screen.getByText('2 / 2')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Stop reading'));
    expect(Speech.stop).toHaveBeenCalled();
    expect(screen.getByLabelText('Read note aloud')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Pause reading')).toBeNull();
  });

  it('pauses and plays on from the same sentence', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'One. Two. Three.' }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('Read note aloud'));
    await finishSentence(); // now on "One."
    await fireEvent.press(screen.getByLabelText('Pause reading'));

    expect(Speech.stop).toHaveBeenCalled();
    await finishSentence(); // a late callback from the stopped voice changes nothing
    expect(said()).toEqual(['Speed', 'One.']);

    await fireEvent.press(screen.getByLabelText('Play reading'));
    expect(said().at(-1)).toBe('One.');
  });

  it('skips sentences and changes the speed', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'One. Two. Three.' }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('Read note aloud'));
    await fireEvent.press(screen.getByLabelText('Next sentence'));
    await fireEvent.press(screen.getByLabelText('Next sentence'));
    expect(said().at(-1)).toBe('Two.');
    expect(screen.getByText('3 / 4')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Previous sentence'));
    expect(said().at(-1)).toBe('One.');

    await fireEvent.press(screen.getByLabelText('Reading speed 1×'));
    expect(screen.getByLabelText('Reading speed 1.25×')).toBeOnTheScreen();
    // The sentence starts again at the new speed.
    expect(jest.mocked(Speech.speak).mock.calls.at(-1)).toEqual(['One.', expect.objectContaining({ rate: 1.25 })]);
    await fireEvent.press(screen.getByLabelText('Reading speed 1.25×'));
    await fireEvent.press(screen.getByLabelText('Reading speed 1.5×'));
    await fireEvent.press(screen.getByLabelText('Reading speed 0.75×')); // back to 1×
  });

  it('jumps when the bar is tapped, on phones (locationX) and on the web (offsetX)', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'One. Two. Three.' }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('Read note aloud'));
    const bar = screen.getByLabelText('Reading position');
    await fireEvent(bar, 'layout', { nativeEvent: { layout: { width: 200, height: 24, x: 0, y: 0 } } });

    await fireEvent.press(bar, { nativeEvent: { locationX: 190 } });
    expect(said().at(-1)).toBe('Three.');
    await fireEvent.press(bar, { nativeEvent: { locationX: undefined, offsetX: 60 } });
    expect(said().at(-1)).toBe('One.');

    // A press with no position at all does nothing, rather than asking the voice to read nothing.
    const before = said().length;
    await fireEvent.press(bar, { nativeEvent: { locationX: undefined } });
    expect(said()).toHaveLength(before);
    expect(said()).not.toContain(undefined);
  });

  it('stays open at the end so it can be played again from the top', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Distance ÷ time' }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('Read note aloud'));
    await finishSentence();
    await finishSentence();

    expect(screen.getByLabelText('Play reading')).toBeOnTheScreen();
    expect(said()).toEqual(['Speed', 'Distance ÷ time']);
    await fireEvent.press(screen.getByLabelText('Play reading'));
    expect(said().at(-1)).toBe('Speed');

    await fireEvent.press(screen.getByLabelText('Close player'));
    expect(screen.getByLabelText('Read note aloud')).toBeOnTheScreen();
  });

  it('reads aloud from focus mode too, with the player', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1', focus: '1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Distance ÷ time' }));

    await render(<NoteScreen />);
    expect(await screen.findByLabelText('Exit focus mode')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Read note aloud'));

    expect(said()).toEqual(['Speed']);
    expect(screen.getByLabelText('Stop reading')).toBeOnTheScreen();
    expect(screen.getByLabelText('Pause reading')).toBeOnTheScreen();
  });

  it('puts make flashcards, favourite, edit and delete in the ⋮ menu', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Speed: distance ÷ time' }));

    await render(<NoteScreen />);
    expect(screen.queryByText(/Make flashcards/)).toBeNull();

    await fireEvent.press(await screen.findByLabelText('More options'));
    expect(screen.getByText('Add to favourites')).toBeOnTheScreen();
    expect(screen.getByText('Edit note')).toBeOnTheScreen();
    expect(screen.getByText('Delete note')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText(/Make flashcards/));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note-cards', params: { noteId: 'n-1' } });
    // Only Cornell notes have the handwritten font, so a plain note doesn't offer the switch.
    expect(screen.queryByText('Use normal font')).toBeNull();
  });

  it('marks the note from the ⋮ menu, and takes a mark off', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Distance', studyMarks: ['read'] }));

    await render(<NoteScreen />);
    expect(await screen.findByLabelText('Marked Read')).toBeOnTheScreen();
    await fireEvent.press(await screen.findByLabelText('More options'));
    await fireEvent.press(screen.getByText('Mark as…'));

    await fireEvent.press(await screen.findByLabelText('Important'));
    await waitFor(() => expect(notes.setStudyMark).toHaveBeenCalledWith(expect.anything(), ['n-1'], 'important', true));
    await fireEvent.press(screen.getByLabelText('Read'));
    await waitFor(() => expect(notes.setStudyMark).toHaveBeenCalledWith(expect.anything(), ['n-1'], 'read', false));
  });

  it('gathers the AI tools for the note under one menu item', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Speed: distance ÷ time' }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('More options'));
    expect(screen.queryByText('Summarize')).toBeNull();
    await fireEvent.press(screen.getByText('AI tools'));

    expect(await screen.findByText('Ask about this note')).toBeOnTheScreen();
    expect(screen.getByText('Make a quiz')).toBeOnTheScreen();
    expect(screen.getByText('Improve, or add key points and Q&A')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Summarize'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/summarize', params: { noteId: 'n-1' } });
  });

  it('switches the handwritten font of Cornell notes off from the ⋮ menu', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ style: 'cornell', rows: [{ cue: 'Speed?', notes: 'Fast' }] }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('More options'));
    await fireEvent.press(screen.getByText('Use normal font'));

    expect(settings.setNoteHandwriting).toHaveBeenCalledWith(expect.anything(), false);
  });

  it('has no speaker on an empty note', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({}));

    await render(<NoteScreen />);

    expect(await screen.findByText('This note is empty. Tap to start writing.')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Read note aloud')).toBeNull();
  });
});

describe('Note screen: standard and textbook views', () => {
  beforeEach(() => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(settings.getNoteView).mockResolvedValue(null);
    jest.mocked(settings.getNoteViewDefault).mockResolvedValue('auto');
  });

  it('has a Textbook switch at the top that turns the view on and off, and remembers it', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Plain words.' }));

    await render(<NoteScreen />);
    const toggle = await screen.findByRole('switch', { name: 'Textbook view' });
    expect(toggle).not.toBeChecked();

    await fireEvent.press(toggle);
    expect(await screen.findByTestId('textbook-reader')).toBeOnTheScreen();
    expect(screen.getByRole('switch', { name: 'Textbook view' })).toBeChecked();
    expect(settings.setNoteView).toHaveBeenLastCalledWith(expect.anything(), 'n-1', 'textbook');

    await fireEvent.press(screen.getByRole('switch', { name: 'Textbook view' }));
    expect(await screen.findByText('Plain words.')).toBeOnTheScreen();
    expect(screen.queryByTestId('textbook-reader')).toBeNull();
    expect(settings.setNoteView).toHaveBeenLastCalledWith(expect.anything(), 'n-1', 'standard');
  });

  it('has a focus mode: the app header goes, and the next chapter opens in focus mode too', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ id: 'n-1', body: '$x$' }));
    jest.mocked(notes.listNotes).mockResolvedValue([note({ id: 'n-1' }), note({ id: 'n-2', title: 'Chapter 2' })]);

    await render(<NoteScreen />);
    expect(await screen.findByRole('switch', { name: 'Textbook view' })).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Focus'));

    expect(await screen.findByText('Exit focus')).toBeOnTheScreen();
    expect(screen.queryByRole('switch', { name: 'Textbook view' })).toBeNull();
    expect(screen.getByTestId('textbook-reader')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Next chapter'));
    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-2', focus: '1' } });

    await fireEvent.press(screen.getByText('Exit focus'));
    expect(await screen.findByRole('switch', { name: 'Textbook view' })).toBeOnTheScreen();
  });

  it('opens a textbook note in focus mode when Previous / Next came from focus mode', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1', focus: '1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: '$x$' }));

    await render(<NoteScreen />);

    expect(await screen.findByText('Exit focus')).toBeOnTheScreen();
  });

  it('has no Textbook switch on an empty note', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: '' }));

    await render(<NoteScreen />);

    expect(await screen.findByText('This note is empty. Tap to start writing.')).toBeOnTheScreen();
    expect(screen.queryByRole('switch', { name: 'Textbook view' })).toBeNull();
  });

  it('opens notes the way Settings says, unless a note was switched itself', async () => {
    jest.mocked(settings.getNoteViewDefault).mockResolvedValue('textbook');
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Plain words.' }));
    const first = await render(<NoteScreen />);
    expect(await screen.findByTestId('textbook-reader')).toBeOnTheScreen();
    await first.unmount();

    jest.mocked(settings.getNoteViewDefault).mockResolvedValue('standard');
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: '$$E=mc^2$$' }));
    const second = await render(<NoteScreen />);
    expect(await screen.findByTestId('math-block')).toBeOnTheScreen();
    await second.unmount();

    jest.mocked(settings.getNoteView).mockResolvedValue('textbook');
    await render(<NoteScreen />);
    expect(await screen.findByTestId('textbook-reader')).toBeOnTheScreen();
  });

  it('opens a note with maths in the textbook reader, without a heading that repeats the title', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(
      note({ title: 'Quadratics', body: '# Quadratics\n## Formula\n$$x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}$$' }),
    );

    await render(<NoteScreen />);

    expect(await screen.findByText('Textbook: Quadratics')).toBeOnTheScreen();
    expect(screen.getByTestId('textbook-body')).toHaveTextContent('## Formula $$x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}$$');
  });

  it('opens a note with textbook blocks (a definition) in the textbook reader', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: ':::definition Derivative\nThe rate of change.\n:::' }));

    await render(<NoteScreen />);

    expect(await screen.findByTestId('textbook-reader')).toBeOnTheScreen();
  });

  it('keeps an ordinary note in the standard view (existing notes look as before)', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: '# Waves\nEnergy moves. It costs $5 and $10.' }));

    await render(<NoteScreen />);

    expect(await screen.findByText('Energy moves. It costs $5 and $10.')).toBeOnTheScreen();
    expect(screen.queryByTestId('textbook-reader')).toBeNull();
  });

  it('switches to the standard view from the reader, remembers it, and typesets the maths there too', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Pythagoras: $a^2+b^2=c^2$\n\n$$E=mc^2$$' }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByText('Standard view'));

    expect(settings.setNoteView).toHaveBeenCalledWith(expect.anything(), 'n-1', 'standard');
    // Typeset formulas, which screen readers read as text.
    expect(await screen.findByLabelText('E=mc²')).toBeOnTheScreen();
    expect(screen.getByLabelText('a²+b²=c²')).toBeOnTheScreen();
    expect(screen.queryByTestId('textbook-reader')).toBeNull();
  });

  it('respects a note set to the standard view, even with maths', async () => {
    jest.mocked(settings.getNoteView).mockResolvedValue('standard');
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: '$$\int_0^1 x\,dx$$' }));

    await render(<NoteScreen />);

    expect(await screen.findByTestId('math-block')).toBeOnTheScreen();
    expect(screen.queryByTestId('textbook-reader')).toBeNull();
  });

  it('opens a note set to the textbook view, even without maths', async () => {
    jest.mocked(settings.getNoteView).mockResolvedValue('textbook');
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Just words.' }));

    await render(<NoteScreen />);

    expect(await screen.findByTestId('textbook-reader')).toBeOnTheScreen();
  });

  it('goes to the next note in the folder from the end of a chapter', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ id: 'n-1', body: '$x$' }));
    jest.mocked(notes.listNotes).mockResolvedValue([note({ id: 'n-1' }), note({ id: 'n-2', title: 'Chapter 2' })]);

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByText('Next chapter'));

    expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-2' } });
  });

  it('reads a Cornell note with maths as a chapter: cues become sections, the summary a summary block', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(
      note({ style: 'cornell', body: '', rows: [{ cue: 'Area', notes: '$A=\pi r^2$' }], summary: 'Circles.' }),
    );

    await render(<NoteScreen />);

    expect(await screen.findByTestId('textbook-body')).toHaveTextContent('## Area $A=\pi r^2$ :::summary Circles. :::');
  });
});

describe('Handwritten notes', () => {
  it('writes on the page with a finger or pen, undoes, and saves the drawing', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ folderId: 'f-2' });
    jest.mocked(notes.createNote).mockResolvedValue('n-hand');
    jest.mocked(tags.listTags).mockResolvedValue([]);

    await render(<NoteEditorScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Leaf sketch');
    await fireEvent.press(screen.getByLabelText('Handwritten notes: Write with your finger or a pen'));
    expect(screen.getByLabelText('Pen')).toBeSelected();

    const paper = screen.getByLabelText(/^Handwriting page/);
    await fireEvent(paper, 'layout', { nativeEvent: { layout: { width: 500, height: 707 } } });
    // Page units are twice screen units on a 500-wide page.
    const touch = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y, touches: [{}] } });
    const line = async (points: [number, number][]) => {
      await fireEvent(paper, 'responderGrant', touch(...points[0]));
      for (const p of points.slice(1)) await fireEvent(paper, 'responderMove', touch(...p));
      await fireEvent(paper, 'responderRelease', touch(...points[points.length - 1]));
    };
    await line([[10, 10], [20, 15], [30, 30]]);
    await fireEvent.press(screen.getByLabelText('Colour'));
    await fireEvent.press(screen.getByLabelText('Red'));
    await fireEvent.press(screen.getByLabelText('Close colours'));
    await line([[100, 100], [120, 100]]);
    expect(screen.getByLabelText('Handwriting page. 2 lines written.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Undo'));
    expect(screen.getByLabelText('Handwriting page. 1 lines written.')).toBeOnTheScreen();
    // A pencil line, made less solid.
    await fireEvent.press(screen.getByLabelText('Pencil'));
    await fireEvent.press(screen.getByLabelText('Colour'));
    const opacity = screen.getByLabelText('Opacity 100%');
    for (let i = 0; i < 2; i++) {
      await act(async () => opacity.props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } }));
    }
    await fireEvent.press(screen.getByLabelText('Close colours'));
    await line([[200, 200], [220, 200]]);
    await fireEvent.press(screen.getByLabelText('Add'));
    await fireEvent.press(screen.getByLabelText('Squared paper'));
    await fireEvent.press(screen.getByLabelText('Save'));

    await waitFor(() => expect(notes.createNote).toHaveBeenCalled());
    const [, folderId, input] = jest.mocked(notes.createNote).mock.calls[0];
    expect(folderId).toBe('f-2');
    expect(input.style).toBe('handwritten');
    expect(JSON.parse(input.body!)).toEqual({
      v: 1,
      paper: 'grid',
      height: 1414,
      strokes: [
        { c: '#1f2933', w: 5, p: [20, 20, 40, 30, 60, 60] },
        { c: '#d64545', w: 5, p: [400, 400, 440, 400], k: 'pencil', o: 0.9 },
      ],
    });
  });

  it('keeps the tags in the handwriting tools’ ⋮ menu, not under the page', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ folderId: 'f-2' });
    jest.mocked(tags.listTags).mockResolvedValue([]);

    await render(<NoteEditorScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Leaf sketch');
    expect(screen.getByLabelText('New tag')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Handwritten notes: Write with your finger or a pen'));
    expect(screen.queryByLabelText('New tag')).toBeNull();

    await fireEvent.press(screen.getByLabelText('More'));
    await fireEvent.press(screen.getByLabelText('Tags'));
    expect(screen.getByLabelText('New tag')).toBeOnTheScreen();
    expect(screen.getByLabelText('Close tags')).toBeOnTheScreen();
  });

  it('keeps the attachments in the handwriting tools’ + menu, not under the page', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ folderId: 'f-2' });
    jest.mocked(tags.listTags).mockResolvedValue([]);
    const pick = jest
      .spyOn(attachmentFiles, 'pickPdf')
      .mockResolvedValue({ kind: 'pdf', uri: 'file:///notes.pdf', name: 'notes.pdf', mimeType: 'application/pdf' });

    await render(<NoteEditorScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Leaf sketch');
    expect(screen.getByText('Attachments')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Handwritten notes: Write with your finger or a pen'));
    expect(screen.queryByText('Attachments')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Add'));
    await fireEvent.press(screen.getByLabelText('Attach a PDF'));
    expect(pick).toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('Add'));
    await fireEvent.press(await screen.findByLabelText('Attachments: 1'));
    expect(screen.getByText('notes.pdf')).toBeOnTheScreen();
    expect(screen.getByLabelText('Close attachments')).toBeOnTheScreen();
    pick.mockRestore();
  });

  it('selects writing with a loop or a tap, then moves, recolours, copies and deletes it', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ folderId: 'f-2' });
    jest.mocked(notes.createNote).mockResolvedValue('n-hand');
    jest.mocked(tags.listTags).mockResolvedValue([]);

    await render(<NoteEditorScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Selecting');
    await fireEvent.press(screen.getByLabelText('Handwritten notes: Write with your finger or a pen'));
    const paper = screen.getByLabelText(/^Handwriting page/);
    await fireEvent(paper, 'layout', { nativeEvent: { layout: { width: 500, height: 707 } } });
    const touch = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y, touches: [{}] } });
    const line = async (points: [number, number][]) => {
      await fireEvent(paper, 'responderGrant', touch(...points[0]));
      for (const p of points.slice(1)) await fireEvent(paper, 'responderMove', touch(...p));
      await fireEvent(paper, 'responderRelease', touch(...points[points.length - 1]));
    };
    await line([[10, 10], [30, 30]]); // page [20, 20, 60, 60]
    await line([[200, 200], [220, 200]]); // page [400, 400, 440, 400]

    await fireEvent.press(screen.getByLabelText('Select'));
    expect(screen.getByText(/Draw a loop round your writing/)).toBeOnTheScreen();
    // A loop round the first line.
    await line([[0, 0], [50, 0], [50, 50], [0, 50], [0, 1]]);
    expect(screen.getByText('1 selected')).toBeOnTheScreen();
    // Drag it 100 page units right.
    await line([[20, 20], [70, 20]]);
    await fireEvent.press(screen.getByLabelText('Colour'));
    expect(screen.getByLabelText('Colour of the selection')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Red'));
    await fireEvent.press(screen.getByLabelText('Close colours'));
    await fireEvent.press(screen.getByLabelText('Duplicate the selection'));
    // Tap the second line, then delete it.
    await line([[210, 200]]);
    expect(screen.getByText('1 selected')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Delete the selection'));
    expect(screen.getByLabelText('Handwriting page. 2 lines written.')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Save'));
    await waitFor(() => expect(notes.createNote).toHaveBeenCalled());
    const [, , input] = jest.mocked(notes.createNote).mock.calls[0];
    expect(JSON.parse(input.body!).strokes).toEqual([
      { c: '#d64545', w: 5, p: [120, 20, 160, 60] },
      { c: '#d64545', w: 5, p: [170, 70, 210, 110] },
    ]);
  });

  it('shows the handwritten page, without text-only tools', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    const drawing = JSON.stringify({ v: 1, paper: 'lined', height: 1414, strokes: [{ c: '#1f2933', w: 5, p: [1, 2, 3, 4] }] });
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'Leaf sketch', style: 'handwritten', body: drawing }));
    jest.mocked(notes.listNoteAttachments).mockResolvedValue([]);

    await render(<NoteScreen />);

    expect(await screen.findByLabelText('Handwritten page: Leaf sketch. Tap to zoom.')).toBeOnTheScreen();
    expect(screen.getByText('Handwritten')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Textbook view')).toBeNull();
    expect(screen.queryByText(/\{"v":1/)).toBeNull();
  });
});

jest.mock('@/data/note-tabs', () => ({
  listNoteTabs: jest.fn(() => Promise.resolve([])),
  getNoteTab: jest.fn(() => Promise.resolve(null)),
  createNoteTab: jest.fn(() => Promise.resolve('t-new')),
  updateNoteTab: jest.fn(() => Promise.resolve()),
  deleteNoteTab: jest.fn(() => Promise.resolve()),
}));

jest.mock('@/data/note-pages', () => ({
  ...jest.requireActual('@/data/note-pages'),
  getNotePage: jest.fn(() => Promise.resolve(null)),
  listNotePages: jest.fn(() => Promise.resolve([])),
  saveNotePage: jest.fn(() => Promise.resolve()),
}));

const writing = (page: string, title: string) => ({
  page,
  title,
  sheets: [{ v: 1 as const, paper: 'lined' as const, height: 1414, strokes: [{ c: '#1f2933', w: 5, p: [20, 20, 80, 80] }] }],
});

describe('Handwriting pages for headings and questions', () => {
  it('writes on a heading’s own page, saves it, and steps to the next heading', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1', page: 'h:learning-objectives', title: '1 Learning objectives' });
    jest.mocked(notes.getNote).mockResolvedValue(
      note({ title: 'Quadratic equations', body: '## Learning objectives\nRecognise one.\n## Introduction\nQ1. Solve x² = 4.' }),
    );

    await render(<NotePageScreen />);
    expect(await screen.findByText('Quadratic equations')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Learning objectives' })).toBeOnTheScreen();

    const paper = screen.getByLabelText(/^Handwriting page/);
    await fireEvent(paper, 'layout', { nativeEvent: { layout: { width: 500, height: 707 } } });
    const touch = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y, touches: [{}] } });
    await fireEvent(paper, 'responderGrant', touch(10, 10));
    await fireEvent(paper, 'responderMove', touch(40, 40));
    await fireEvent(paper, 'responderRelease', touch(40, 40));

    await waitFor(() =>
      expect(notePages.saveNotePage).toHaveBeenCalledWith(
        expect.anything(),
        'n-1',
        'h:learning-objectives',
        'Learning objectives',
        [expect.objectContaining({ strokes: [{ c: '#1f2933', w: 5, p: [20, 20, 80, 80] }] })],
      ),
    );
    expect(await screen.findByText('Saved')).toBeOnTheScreen();

    // Another page for the same heading.
    await fireEvent.press(screen.getByLabelText('Add'));
    expect(screen.getByText('Page 1 of 1')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Add page'));
    // + shows which page this is once there is more than one.
    expect(screen.getByText('2')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Add'));
    expect(screen.getByText('Page 2 of 2')).toBeOnTheScreen();
    const second = screen.getByLabelText(/^Handwriting page/);
    expect(second).toHaveProp('accessibilityLabel', 'Handwriting page. Nothing written yet.');
    await fireEvent(second, 'layout', { nativeEvent: { layout: { width: 500, height: 707 } } });
    await fireEvent(second, 'responderGrant', touch(100, 100));
    await fireEvent(second, 'responderRelease', touch(100, 100));
    await waitFor(() =>
      expect(notePages.saveNotePage).toHaveBeenLastCalledWith(expect.anything(), 'n-1', 'h:learning-objectives', 'Learning objectives', [
        expect.objectContaining({ strokes: [{ c: '#1f2933', w: 5, p: [20, 20, 80, 80] }] }),
        expect.objectContaining({ strokes: [{ c: '#1f2933', w: 5, p: [200, 200] }] }),
      ]),
    );
    await fireEvent.press(screen.getByLabelText('Previous page'));
    expect(screen.getByText('Page 1 of 2')).toBeOnTheScreen();
    expect(screen.getByLabelText('Handwriting page. 1 lines written.')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Next: Introduction'));
    expect(mockRouter.router.replace).toHaveBeenCalledWith({
      pathname: '/note-page',
      params: { noteId: 'n-1', page: 'h:introduction', title: 'Introduction' },
    });
    expect(screen.getByLabelText('No previous heading')).toBeDisabled();
  });

  it('has no Delete on a heading’s page, and one on the handwriting a typed-out note kept', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'Cells', body: 'Typed out.' }));
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1', page: 'h:objectives', title: 'Objectives' });
    const heading = await render(<NotePageScreen />);
    await screen.findByText('Saved');
    expect(screen.queryByLabelText('Delete this handwriting')).toBeNull();
    await heading.unmount();

    const original = writing('hw:original', 'Original handwriting');
    jest.mocked(notePages.getNotePage).mockResolvedValue(original.sheets);
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1', page: original.page, title: original.title });
    const screenShown = await render(<NotePageScreen />);
    await fireEvent.press(await screen.findByLabelText('Delete this handwriting'));
    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    await screenShown.unmount();

    // Emptied, which takes the page off the note; leaving doesn't put the writing back.
    const saves = jest.mocked(notePages.saveNotePage).mock.calls;
    expect(saves.length).toBeGreaterThan(0);
    for (const [, noteId, page, , sheets] of saves) {
      expect([noteId, page]).toEqual(['n-1', 'hw:original']);
      expect(sheets.flatMap((sheet) => sheet.strokes)).toEqual([]);
    }
    jest.mocked(notePages.getNotePage).mockResolvedValue(null);
  });

  it('opens a heading’s page from the note', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Intro text\n## Speed of sound\n340 m/s' }));
    jest.mocked(notes.listNoteAttachments).mockResolvedValue([]);
    jest.mocked(notePages.listNotePages).mockResolvedValue([writing('h:speed-of-sound', 'Speed of sound')]);

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('Open your handwritten notes for Speed of sound'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({
      pathname: '/note-page',
      params: { noteId: 'n-1', page: 'h:speed-of-sound', title: 'Speed of sound' },
    });
  });

  it('shows the writing with the note, and hides it from the ⋮ menu', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Intro text\n## Speed of sound\n340 m/s' }));
    jest.mocked(notes.listNoteAttachments).mockResolvedValue([]);
    jest.mocked(notePages.listNotePages).mockResolvedValue([
      writing('h:speed-of-sound', 'Speed of sound'),
      writing('q:q1', 'Q1. How fast?'),
    ]);

    await render(<NoteScreen />);
    // Under its heading; the question has no heading here, so it is listed at the end.
    expect(await screen.findByLabelText('Your handwriting for Speed of sound. Edit')).toBeOnTheScreen();
    expect(screen.getByText('My handwriting')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Your handwriting for Q1. How fast?. Edit'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({
      pathname: '/note-page',
      params: { noteId: 'n-1', page: 'q:q1', title: 'Q1. How fast?' },
    });

    await fireEvent.press(screen.getByLabelText('More options'));
    await fireEvent.press(screen.getByText('Hide my handwriting'));
    await waitFor(() => expect(screen.queryByLabelText(/^Your handwriting for/)).toBeNull());
    expect(settings.setShowNotePages).toHaveBeenCalledWith(expect.anything(), false);
    // The pen still shows that the heading has writing.
    expect(screen.getByLabelText('Open your handwritten notes for Speed of sound')).toBeOnTheScreen();
  });
});

describe('Zooming the handwriting page', () => {
  const finger = (x: number, y: number) => ({ pageX: x, pageY: y });
  const touches = (...list: { pageX: number; pageY: number }[]) => ({
    nativeEvent: { locationX: list[0].pageX, locationY: list[0].pageY, ...list[0], touches: list },
  });

  async function openPage() {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1', page: 'h:introduction', title: 'Introduction' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: '## Introduction' }));
    await render(<NotePageScreen />);
    const paper = await screen.findByLabelText(/^Handwriting page/);
    await fireEvent(paper, 'layout', { nativeEvent: { layout: { width: 500, height: 707 } } });
    return paper;
  }

  it('zooms with a pinch, without drawing anything', async () => {
    const paper = await openPage();
    await fireEvent(paper, 'responderGrant', touches(finger(100, 100)));
    await fireEvent(paper, 'responderMove', touches(finger(100, 100), finger(200, 100)));
    await fireEvent(paper, 'responderMove', touches(finger(50, 100), finger(250, 100)));
    // One finger lifts and the other slides on.
    await fireEvent(paper, 'responderMove', touches(finger(50, 100)));
    await fireEvent(paper, 'responderMove', touches(finger(90, 180)));
    await fireEvent(paper, 'responderRelease', touches(finger(90, 180)));

    await fireEvent.press(screen.getByLabelText('More'));
    expect(screen.getByText('200%')).toBeOnTheScreen();
    expect(screen.getByLabelText('Handwriting page. Nothing written yet.')).toBeOnTheScreen();
  });

  it('zooms with the buttons, within limits, and fits the page again', async () => {
    await openPage();
    await fireEvent.press(screen.getByLabelText('More'));
    expect(screen.getByLabelText('Zoom out')).toBeDisabled();
    await fireEvent.press(screen.getByLabelText('Zoom in'));
    expect(screen.getByText('125%')).toBeOnTheScreen();
    for (let i = 0; i < 6; i++) await fireEvent.press(screen.getByLabelText('Zoom in'));
    expect(screen.getByText('300%')).toBeOnTheScreen();
    expect(screen.getByLabelText('Zoom in')).toBeDisabled();
    await fireEvent.press(screen.getByLabelText('Zoom 300%. Fit the page'));
    expect(screen.getByText('100%')).toBeOnTheScreen();
  });
});

describe('Full screen writing', () => {
  it('hides the titles and Previous / Next, and brings them back', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1', page: 'h:introduction', title: 'Introduction' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'Quadratic equations', body: '## Objectives\n## Introduction\n## Summary' }));

    await render(<NotePageScreen />);
    expect(await screen.findByText('Quadratic equations')).toBeOnTheScreen();
    expect(screen.getByLabelText('Next: Summary')).toBeOnTheScreen();

    expect(screen.queryByLabelText('Back')).toBeNull();
    await fireEvent.press(screen.getByLabelText('More'));
    await fireEvent.press(screen.getByLabelText('Full screen'));
    expect(screen.queryByText('Quadratic equations')).toBeNull();
    expect(screen.queryByLabelText('Next: Summary')).toBeNull();
    // The tools and the page stay, with a back arrow in the bar (the header is hidden).
    expect(screen.getByLabelText('Pen')).toBeOnTheScreen();
    expect(screen.getByLabelText('Add')).toBeOnTheScreen();
    expect(screen.getByLabelText('Fountain pen')).toBeOnTheScreen();
    expect(screen.getByLabelText(/^Handwriting page/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Back'));
    expect(screen.getByText('Quadratic equations')).toBeOnTheScreen();
    expect(screen.getByLabelText('Next: Summary')).toBeOnTheScreen();
  });

  it('starts a handwritten note full screen after its title and kind', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({});
    jest.mocked(tags.listTags).mockResolvedValue([]);
    await render(<NoteEditorScreen />);
    // The sheet a new note starts with: a title is needed before starting.
    expect(await screen.findByText('New note')).toBeOnTheScreen();
    expect(screen.getByLabelText('Start writing')).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Title'), 'Leaf sketch');
    await fireEvent.press(screen.getByLabelText('Handwritten notes: Write with your finger or a pen'));
    await fireEvent.press(screen.getByLabelText('Start writing'));
    // Full screen: only the tools and the page.
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.queryByLabelText('Save')).toBeNull();
    expect(screen.getByLabelText(/^Handwriting page/)).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Back'));
    // Out of full screen the note can be saved; its title and kind stay in the sheet.
    expect(screen.getByLabelText('Save')).toBeEnabled();
    expect(screen.queryByLabelText('Title')).toBeNull();
    await fireEvent.press(screen.getByLabelText('More'));
    await fireEvent.press(screen.getByLabelText('Full screen'));
    expect(screen.queryByLabelText('Save')).toBeNull();
  });

  it('leaves without a note when the new-note sheet is cancelled', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({});
    await render(<NoteEditorScreen />);
    await fireEvent.press(await screen.findByLabelText('Cancel the new note'));
    expect(mockRouter.router.back).toHaveBeenCalled();
    expect(notes.createNote).not.toHaveBeenCalled();
  });

  it('opens a typed note after its title and kind, without them on the page', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({});
    await render(<NoteEditorScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Title'), 'Forces');
    await fireEvent.press(screen.getByLabelText('Cornell notes: Cues, notes and a summary'));
    await fireEvent.press(screen.getByLabelText('Start writing'));
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(screen.queryByLabelText('Cornell notes: Cues, notes and a summary')).toBeNull();
    expect(screen.getByLabelText('Cue 1')).toBeOnTheScreen();
    expect(screen.getByLabelText('Save')).toBeEnabled();
  });
});

describe('Tabs of a note', () => {
  const tab = (overrides: Partial<NoteTab>): NoteTab => ({
    id: 't-1',
    noteId: 'n-1',
    kind: 'key_points',
    title: 'Key points',
    body: '- One instruction',
    position: 0,
    createdBy: null,
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
    ...overrides,
  });

  it('offers to add a tab from the menu when the note has none, and shows no tab bar', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Some text.' }));
    await render(<NoteScreen />);
    await screen.findByText('Some text.');
    expect(screen.queryByRole('tablist')).toBeNull();
    await fireEvent.press(screen.getByLabelText('More options'));
    await fireEvent.press(screen.getByText('Add a tab (Key points, Q&A, Quiz…)'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note-tab', params: { noteId: 'n-1' } });
  });

  it('switches to a tab, hides answers until tapped, shows all, and makes flashcards', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Some text.' }));
    jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([
      tab({}),
      tab({ id: 't-2', kind: 'qa', title: 'Questions & answers', body: 'Q: What is SIMD?\nA: One instruction, many data.\n\nQ: Why fast?\nA: In parallel.', createdBy: 'Claude' }),
    ]);
    await render(<NoteScreen />);

    await fireEvent.press(await screen.findByRole('tab', { name: /Key points/ }));
    expect(screen.getByText('One instruction')).toBeOnTheScreen();
    expect(screen.queryByText('Some text.')).toBeNull();

    await fireEvent.press(screen.getByRole('tab', { name: /Questions & answers/ }));
    expect(screen.getByText('Written with Claude')).toBeOnTheScreen();
    expect(screen.getByText('What is SIMD?')).toBeOnTheScreen();
    expect(screen.queryByText('One instruction, many data.')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Show the answer to question 1'));
    expect(screen.getByText('One instruction, many data.')).toBeOnTheScreen();
    expect(screen.queryByText('In parallel.')).toBeNull();
    await fireEvent.press(screen.getByText('Show all answers'));
    expect(screen.getByText('In parallel.')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Make 2 flashcards'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note-cards', params: { noteId: 'n-1', tabId: 't-2' } });

    await fireEvent.press(screen.getByRole('tab', { name: /Notes/ }));
    expect(screen.getByText('Some text.')).toBeOnTheScreen();
  });

  describe('deleting one', () => {
    const asked = [
      'Delete tab?',
      '"Key points" will be moved to the recycle bin. You can restore it from there for 30 days. The note stays.',
    ];
    beforeEach(() => {
      jest.mocked(confirm).mockClear();
      jest.mocked(noteTabs.deleteNoteTab).mockClear();
      mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
      jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Some text.' }));
      jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([tab({}), tab({ id: 't-2', kind: 'custom', title: 'Formulas', body: 'v = u + at' })]);
    });

    it('holds a tab, or taps the open one, for Edit and Delete', async () => {
      await render(<NoteScreen />);
      // Held: its menu opens over the note, without opening the tab.
      await fireEvent(await screen.findByRole('tab', { name: /Formulas/ }), 'longPress');
      await fireEvent.press(screen.getByRole('button', { name: 'Edit tab' }));
      expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note-tab', params: { noteId: 'n-1', tabId: 't-2' } });
      expect(screen.getByText('Some text.')).toBeOnTheScreen();

      await fireEvent.press(screen.getByRole('tab', { name: /Key points/ }));
      expect(screen.queryByText('Delete tab')).toBeNull();
      await fireEvent.press(screen.getByRole('tab', { name: /Key points/ }));
      jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([tab({ id: 't-2', kind: 'custom', title: 'Formulas', body: 'v = u + at' })]);
      await fireEvent.press(screen.getByRole('button', { name: 'Delete tab' }));

      // Back on the note, the tab gone.
      expect(await screen.findByText('Some text.')).toBeOnTheScreen();
      expect(screen.queryByRole('tab', { name: /Key points/ })).toBeNull();
      expect(confirm).toHaveBeenCalledWith(...asked);
      expect(noteTabs.deleteNoteTab).toHaveBeenCalledWith(expect.anything(), 't-1');
      expect(notes.deleteNote).not.toHaveBeenCalled();
    });

    it('is in the ⋮ menu with a tab open, told apart from the note, and does nothing on Cancel', async () => {
      jest.mocked(confirm).mockResolvedValueOnce(false);
      await render(<NoteScreen />);
      await screen.findByText('Some text.');
      await fireEvent.press(screen.getByLabelText('More options'));
      expect(screen.queryByText('Delete this tab')).toBeNull();
      expect(screen.getByText('Delete note')).toBeOnTheScreen();
      await fireEvent.press(screen.getByLabelText('Close menu'));

      await fireEvent.press(screen.getByRole('tab', { name: /Key points/ }));
      await fireEvent.press(screen.getByLabelText('More options'));
      expect(screen.getByText('Delete the whole note')).toBeOnTheScreen();
      await fireEvent.press(screen.getByText('Delete this tab'));
      await waitFor(() => expect(confirm).toHaveBeenCalledWith(...asked));
      expect(noteTabs.deleteNoteTab).not.toHaveBeenCalled();
      expect(screen.getByText('One instruction')).toBeOnTheScreen();
    });

    it('works from the tab editor too', async () => {
      mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1', tabId: 't-1' });
      await render(<NoteTabScreen />);
      await fireEvent.press(await screen.findByLabelText('Delete tab'));
      await waitFor(() => expect(noteTabs.deleteNoteTab).toHaveBeenCalledWith(expect.anything(), 't-1'));
      expect(confirm).toHaveBeenCalledWith(...asked);
      expect(mockRouter.router.back).toHaveBeenCalled();
    });
  });

  it('adds a questions tab from the tab screen', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1' });
    await render(<NoteTabScreen />);
    await fireEvent.press(screen.getByText('Questions & answers'));
    expect(screen.getByLabelText('Tab title').props.value).toBe('Questions & answers');
    await fireEvent.changeText(screen.getByLabelText('Question 1'), 'What is SIMD?');
    await fireEvent.press(screen.getByText('Add tab'));
    expect(noteTabs.createNoteTab).toHaveBeenCalledWith(expect.anything(), 'n-1', {
      kind: 'qa',
      title: 'Questions & answers',
      body: 'Q: What is SIMD?\nA: ',
    });
    expect(mockRouter.router.back).toHaveBeenCalled();
  });

  it('makes cards from a questions tab', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1', tabId: 't-2' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'x' }));
    jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([
      tab({ id: 't-2', kind: 'qa', title: 'Quiz', body: 'Q: One?\nA: First.\n\nQ: Two?\nA: Second.' }),
    ]);
    await render(<NoteCardsScreen />);
    expect(await screen.findByText(/Each question in "Quiz" is a card/)).toBeOnTheScreen();
    expect(screen.getByLabelText('Question 2').props.value).toBe('Two?');
    expect(screen.getByLabelText('Answer 2').props.value).toBe('Second.');
  });
});

describe('Quiz tabs', () => {
  const HEART = 'The heart pumps blood around the body.';
  const QUESTIONS: QuizQuestion[] = [
    { id: 'a', type: 'fill_blank', question: 'The heart pumps ____ around the body.', answer: 'blood', accept: [], explanation: 'It carries oxygen.' },
    { id: 'b', type: 'mcq', question: 'How many chambers has the heart?', options: ['Two', 'Four'], answer: 1, explanation: '' },
  ];
  const quizTab = (overrides: Partial<NoteTab> = {}, show = { inQuizzes: true, inMemories: true }): NoteTab => ({
    id: 't-3',
    noteId: 'n-1',
    kind: 'quiz',
    title: 'Quiz',
    body: formatTabQuiz({ questions: QUESTIONS, ...show }),
    position: 0,
    createdBy: null,
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
    ...overrides,
  });
  // The last screen opened, with the question it was given (Make question).
  const lastPush = () => {
    const to = jest.mocked(mockRouter.router.push).mock.calls.at(-1)?.[0] as { pathname: string; params: Record<string, string> };
    return { ...to, question: to.params.question ? (JSON.parse(to.params.question) as QuizQuestion) : null };
  };

  beforeEach(() => {
    jest.mocked(settings.getNoteView).mockResolvedValue('standard');
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'The heart', body: HEART }));
    jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([]);
  });

  describe('in a note', () => {
    it('opens at its tab, checks each answer as it is given, and keeps a score', async () => {
      mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1', tab: 't-3' });
      jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([quizTab()]);
      await render(<NoteScreen />);

      expect(await screen.findByText('2 questions: answer each one to check it.')).toBeOnTheScreen();
      expect(screen.queryByText(HEART)).toBeNull();

      await fireEvent.changeText(screen.getByLabelText('Your answer'), 'Blood');
      await fireEvent.press(screen.getByText('Check'));
      expect(screen.getByText('Correct')).toBeOnTheScreen();
      expect(screen.getByText('It carries oxygen.')).toBeOnTheScreen();
      expect(screen.getByText('1 of 1 right · 1 to go')).toBeOnTheScreen();

      // A choice is checked as soon as it is picked.
      await fireEvent.press(screen.getByLabelText('Two'));
      expect(screen.getByText('Not quite. The answer is: Four')).toBeOnTheScreen();
      expect(screen.getByText('1 of 2 right · 0 to go')).toBeOnTheScreen();
      await fireEvent.press(screen.getAllByText('Try again')[1]);
      expect(screen.getByText('1 of 1 right · 1 to go')).toBeOnTheScreen();
      await fireEvent.press(screen.getByText('Start again'));
      expect(screen.getByText('2 questions: answer each one to check it.')).toBeOnTheScreen();

      await fireEvent.press(screen.getByText('Take as a quiz'));
      expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/quiz-play', params: { quizId: 'tab-t-3' } });
      await fireEvent.press(screen.getByText('In Memories'));
      expect(mockRouter.router.push).toHaveBeenCalledWith('/memories');
      await fireEvent.press(screen.getByText('Add a question'));
      expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note-tab', params: { noteId: 'n-1', tabId: 't-3', add: '1' } });
    });

    it('says so when its questions are in neither Quizzes nor Memories', async () => {
      mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1', tab: 't-3' });
      jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([quizTab({}, { inQuizzes: false, inMemories: false })]);
      await render(<NoteScreen />);
      expect(await screen.findByText(/Not shown in Quizzes or Memories/)).toBeOnTheScreen();
      expect(screen.queryByText('Take as a quiz')).toBeNull();
      expect(screen.queryByText('In Memories')).toBeNull();
    });

    it('is its own page to answer in the textbook view too', async () => {
      jest.mocked(settings.getNoteView).mockResolvedValue('textbook');
      mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1', tab: 't-3' });
      jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([quizTab()]);
      await render(<NoteScreen />);
      expect(await screen.findByText('2 questions: answer each one to check it.')).toBeOnTheScreen();
      expect(screen.queryByTestId('textbook-reader')).toBeNull();

      await fireEvent.press(screen.getByRole('tab', { name: /Notes/ }));
      expect(await screen.findByTestId('textbook-reader')).toBeOnTheScreen();
    });
  });

  describe('Make question on text selected in the reader', () => {
    const makeQuestion = async (text: string) => {
      await screen.findByTestId('textbook-reader');
      await act(async () => mockReader.onSelectionAction?.('question', { text, position: null, section: null }));
    };

    beforeEach(() => {
      jest.mocked(settings.getNoteView).mockResolvedValue('textbook');
      mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    });

    it('blanks the words out of their sentence, for a new Quiz tab when the note has none', async () => {
      await render(<NoteScreen />);
      await makeQuestion('blood');
      const to = lastPush();
      expect(to).toMatchObject({ pathname: '/note-tab', params: { noteId: 'n-1', kind: 'quiz' } });
      expect(to.question).toMatchObject({ type: 'fill_blank', question: 'The heart pumps ____ around the body.', answer: 'blood' });
    });

    it('goes into the Quiz tab the note has', async () => {
      jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([quizTab()]);
      await render(<NoteScreen />);
      await screen.findByRole('tab', { name: /Quiz/ });
      await makeQuestion('blood');
      expect(lastPush()).toMatchObject({ pathname: '/note-tab', params: { noteId: 'n-1', tabId: 't-3' } });
    });

    it('asks which Quiz tab when the note has more than one', async () => {
      jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([quizTab(), quizTab({ id: 't-4', title: 'Exam check', position: 1 })]);
      await render(<NoteScreen />);
      await screen.findByRole('tab', { name: /Exam check/ });
      await makeQuestion('heart pumps');
      expect(await screen.findByText('Add the question to')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: 'A new Quiz tab' })).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: 'Exam check' }));
      const to = lastPush();
      expect(to).toMatchObject({ pathname: '/note-tab', params: { noteId: 'n-1', tabId: 't-4' } });
      expect(to.question).toMatchObject({ question: 'The ____ blood around the body.', answer: 'heart pumps' });
    });
  });

  describe('the tab editor', () => {
    it('writes a new Quiz tab: a sentence with words made the blank, a multiple choice, and where they show', async () => {
      mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1' });
      await render(<NoteTabScreen />);
      await fireEvent.press(screen.getByText('Quiz'));
      expect(screen.getByLabelText('Tab title').props.value).toBe('Quiz');

      const sentence = screen.getByLabelText('Sentence 1');
      await fireEvent.changeText(sentence, HEART);
      await fireEvent(sentence, 'selectionChange', { nativeEvent: { selection: { start: 16, end: 22 } } }); // "blood "
      await fireEvent.press(screen.getByLabelText('Make blank, question 1'));
      expect(screen.getByLabelText('Sentence 1').props.value).toBe('The heart pumps ____ around the body.');
      expect(screen.getByLabelText('Answer 1').props.value).toBe('blood');
      await fireEvent.changeText(screen.getByLabelText('Also accept 1'), 'Blood, blood cells');

      // A new question starts as the kind of the one before.
      await fireEvent.press(screen.getByText('Add question'));
      expect(screen.getByLabelText('Sentence 2')).toBeOnTheScreen();
      await fireEvent.press(screen.getByLabelText('Multiple choice, question 2'));
      await fireEvent.changeText(screen.getByLabelText('Question 2'), 'How many chambers has the heart?');
      await fireEvent.changeText(screen.getByLabelText('Option 1, question 2'), 'Two');
      await fireEvent.changeText(screen.getByLabelText('Option 2, question 2'), 'Four');
      await fireEvent.press(screen.getByLabelText('Option 2 is right, question 2'));
      // An empty question at the end is left out.
      await fireEvent.press(screen.getByText('Add question'));

      await fireEvent(screen.getByLabelText('Show in Memories'), 'valueChange', false);
      await fireEvent.press(screen.getByText('Add tab'));

      expect(noteTabs.createNoteTab).toHaveBeenCalledWith(expect.anything(), 'n-1', { kind: 'quiz', title: 'Quiz', body: expect.any(String) });
      const saved = parseTabQuiz(jest.mocked(noteTabs.createNoteTab).mock.calls[0][2].body);
      expect(saved).toEqual({
        questions: [
          { ...QUESTIONS[0], id: expect.any(String), accept: ['blood cells'], explanation: '' },
          { ...QUESTIONS[1], id: expect.any(String) },
        ],
        inQuizzes: true,
        inMemories: false,
      });
      expect(mockRouter.router.back).toHaveBeenCalled();
    });

    it('says what a question still needs, and saves nothing until it has it', async () => {
      mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1', kind: 'quiz' });
      await render(<NoteTabScreen />);
      await fireEvent.changeText(screen.getByLabelText('Sentence 1'), 'The heart pumps blood.');
      await fireEvent.press(screen.getByText('Add tab'));
      expect(screen.getByText('Question 1: Put ____ where the missing words go, and write them as the answer.')).toBeOnTheScreen();
      expect(noteTabs.createNoteTab).not.toHaveBeenCalled();

      // The answer written in full in the sentence is blanked out of it on saving.
      await fireEvent.changeText(screen.getByLabelText('Answer 1'), 'blood');
      expect(screen.queryByText(/^Question 1:/)).toBeNull();
      await fireEvent.press(screen.getByText('Add tab'));
      const saved = parseTabQuiz(jest.mocked(noteTabs.createNoteTab).mock.calls[0][2].body);
      expect(saved.questions).toEqual([expect.objectContaining({ question: 'The heart pumps ____.', answer: 'blood' })]);
    });

    it('adds a question made from selected text to the end of a Quiz tab, keeping the others as they are', async () => {
      const made: QuizQuestion = { id: 'x', type: 'fill_blank', question: 'The ____ pumps blood.', answer: 'heart', accept: [], explanation: '' };
      mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1', tabId: 't-3', question: JSON.stringify(made) });
      jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([quizTab({}, { inQuizzes: false, inMemories: true })]);
      await render(<NoteTabScreen />);

      expect((await screen.findByLabelText('Sentence 3')).props.value).toBe('The ____ pumps blood.');
      expect(screen.getByLabelText('Answer 3').props.value).toBe('heart');
      expect(screen.getByLabelText('Show in Quizzes').props.value).toBe(false);
      await fireEvent.press(screen.getByText('Save'));

      expect(noteTabs.updateNoteTab).toHaveBeenCalledWith(expect.anything(), 't-3', { title: 'Quiz', body: expect.any(String) });
      const saved = parseTabQuiz(jest.mocked(noteTabs.updateNoteTab).mock.calls[0][2].body ?? '');
      expect(saved.questions.map((q) => q.id).slice(0, 2)).toEqual(['a', 'b']);
      expect(saved.questions[2]).toMatchObject({ type: 'fill_blank', question: 'The ____ pumps blood.', answer: 'heart' });
      expect(saved).toMatchObject({ inQuizzes: false, inMemories: true });
    });
  });
});

describe('Sharing and importing', () => {
  // The share sheet asks the server about the note's link (react-query).
  const withQueries = (element: ReactElement) => (
    // No cache clean-up timers, so Jest can exit when the tests end.
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })}>{element}</QueryClientProvider>
  );

  it('shares a note from its header: as a PDF, a StudyMe file or text, and by link once signed in', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'Speed', body: 'Distance over **time**.' }));
    jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([]);
    const shared = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction', activityType: undefined });

    await render(withQueries(<NoteScreen />));
    await fireEvent.press(await screen.findByLabelText('Share or export this note'));

    expect(screen.getByText('Send a copy')).toBeOnTheScreen();
    expect(screen.getByText('PDF')).toBeOnTheScreen();
    expect(screen.getByText('StudyMe file')).toBeOnTheScreen();
    // A guest is asked to sign in: a link needs the note in their account.
    expect(screen.getByText('Sign in to share links to your notes')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('Text'));
    await waitFor(() => expect(shared).toHaveBeenCalled());
    expect(shared.mock.calls[0][0]).toMatchObject({ message: 'Speed\n\nDistance over time.\n\nShared from StudyMeAI' });
    shared.mockRestore();
  });

  it('shares from the ⋮ menu too (where Share is on a narrow phone)', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'Speed', body: 'Distance over time.' }));

    await render(withQueries(<NoteScreen />));
    await fireEvent.press(await screen.findByLabelText('More options'));
    await fireEvent.press(screen.getByText('Share or export'));

    expect(await screen.findByText('Send a copy')).toBeOnTheScreen();
    expect(screen.getByText('StudyMe file')).toBeOnTheScreen();
  });

  it('opens the handwritten notes import from the Create menu, saving into the folder it is opened from', async () => {
    await render(<NotesScreen />);
    await fireEvent.press(await screen.findByLabelText('Create'));
    await fireEvent.press(screen.getByText('Import handwritten notes'));
    expect(mockRouter.router.push).toHaveBeenLastCalledWith({ pathname: '/handwriting-import', params: {} });

    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'f-1' });
    jest.mocked(folders.getFolder).mockResolvedValue(folder({ name: 'History' }));
    jest.mocked(folders.getFolderPath).mockResolvedValue([{ id: 'f-1', name: 'History' }]);
    jest.mocked(folders.listFolders).mockResolvedValue([]);
    jest.mocked(notes.listNotes).mockResolvedValue([]);
    await render(<FolderScreen />);
    await fireEvent.press(await screen.findByLabelText('Create'));
    await fireEvent.press(screen.getByText('Import handwritten notes'));
    expect(mockRouter.router.push).toHaveBeenLastCalledWith({ pathname: '/handwriting-import', params: { folderId: 'f-1' } });
  });

  it('imports a StudyMe, Markdown or text file from the Create menu, and opens a single note', async () => {
    jest.spyOn(noteShare, 'pickImportFile').mockResolvedValue({ name: 'cells.md', text: '# Cells\nSmall.' });
    const imported = jest.spyOn(noteImport, 'importIntoFolder').mockResolvedValue({ noteIds: ['n-new'], folderIds: [], skippedFiles: 0 });

    await render(<NotesScreen />);
    await fireEvent.press(await screen.findByLabelText('Create'));
    await fireEvent.press(screen.getByText('Import a file'));

    await waitFor(() => expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-new' } }));
    expect(imported.mock.calls[0][1].notes[0]).toMatchObject({ title: 'Cells', body: '# Cells\nSmall.' });
    expect(imported.mock.calls[0][2]).toBeNull(); // into the top of Notes
    imported.mockRestore();
  });

  it('says why a file can’t be imported', async () => {
    jest.spyOn(noteShare, 'pickImportFile').mockResolvedValue({ name: 'photo.jpg', text: 'xx' });
    const alert = jest.spyOn(dialogs, 'tell').mockImplementation(() => undefined);

    await render(<NotesScreen />);
    await fireEvent.press(await screen.findByLabelText('Create'));
    await fireEvent.press(screen.getByText('Import a file'));

    await waitFor(() => expect(alert).toHaveBeenCalledWith("Can't import this file", expect.stringContaining('.studyme')));
    alert.mockRestore();
  });

  it('opens a shared link pasted in the Create menu, and says when it isn’t one', async () => {
    const alert = jest.spyOn(dialogs, 'tell').mockImplementation(() => undefined);

    await render(<NotesScreen />);
    await fireEvent.press(await screen.findByLabelText('Create'));
    await fireEvent.press(screen.getByText('Open a shared link'));
    await fireEvent.changeText(await screen.findByPlaceholderText('Paste the link to a shared note'), 'https://example.com/x');
    await fireEvent.press(screen.getByText('Open'));
    expect(alert).toHaveBeenCalledWith("That isn't a link to a note", expect.any(String));
    expect(mockRouter.router.push).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByPlaceholderText('Paste the link to a shared note'), 'https://api.studymeai.com/s/aB3_dE5-fG7hI9jK1lM2nO4p');
    await fireEvent.press(screen.getByText('Open'));
    expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/shared/[token]', params: { token: 'aB3_dE5-fG7hI9jK1lM2nO4p' } });
    alert.mockRestore();
  });
});

describe('Marks: places in a note to come back to', () => {
  beforeEach(() => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(settings.getNoteView).mockResolvedValue(null);
    jest.mocked(settings.getNoteViewDefault).mockResolvedValue('auto');
    jest.mocked(settings.getNoteBookmarks).mockResolvedValue([]);
  });

  it('marks a place from the menu in the standard view, shows it, and lists it at the side', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Roads meet at junctions.\n## Bridges\nThey cross rivers.' }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('More options'));
    await fireEvent.press(screen.getByText('Mark places'));
    expect(screen.getByText('Mark places', { exact: true })).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('junctions.'));
    expect(notes.updateNote).toHaveBeenLastCalledWith(
      expect.anything(),
      'n-1',
      expect.objectContaining({ body: 'Roads meet at {#junctions.}junctions.\n## Bridges\nThey cross rivers.' }),
    );
    // A heading's words mark its section.
    await fireEvent.press(screen.getByText('Bridges'));
    expect(notes.updateNote).toHaveBeenLastCalledWith(
      expect.anything(),
      'n-1',
      expect.objectContaining({ body: 'Roads meet at {#junctions.}junctions.\n## Bridges {#}\nThey cross rivers.' }),
    );
    await fireEvent.press(screen.getByText('Done'));

    expect(await screen.findByLabelText('Mark: junctions.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Mark: Bridges')).toBeOnTheScreen();
    // No "{#…}" in the text.
    expect(screen.queryByText(/\{#/)).toBeNull();
    await fireEvent.press(screen.getByLabelText('Marks (2)'));
    expect(screen.getByRole('menuitem', { name: 'Bridges' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Next mark' })).toBeOnTheScreen();
  });

  it('renames and removes a mark from its bookmark in the text', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ body: 'Roads {#Meeting}meet at junctions.' }));

    await render(<NoteScreen />);
    await fireEvent.press(await screen.findByLabelText('Mark: Meeting'));
    await fireEvent.press(screen.getByText('Rename'));
    await fireEvent.changeText(await screen.findByPlaceholderText('Left empty, it is named after its words'), 'Where roads meet');
    await fireEvent.press(screen.getByText('Rename'));
    expect(notes.updateNote).toHaveBeenLastCalledWith(
      expect.anything(),
      'n-1',
      expect.objectContaining({ body: 'Roads {#Where roads meet}meet at junctions.' }),
    );

    await fireEvent.press(await screen.findByLabelText('Mark: Where roads meet'));
    await fireEvent.press(screen.getByText('Remove mark'));
    expect(notes.updateNote).toHaveBeenLastCalledWith(expect.anything(), 'n-1', expect.objectContaining({ body: 'Roads meet at junctions.' }));
  });

  it('shows a Cornell cue with its mark as a bookmark, not as written', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(
      note({ style: 'cornell', rows: [{ cue: 'Inertia {#}', notes: 'Objects keep {#still}moving.' }], summary: '' }),
    );

    await render(<NoteScreen />);
    expect(await screen.findByLabelText('Mark: Inertia')).toBeOnTheScreen();
    expect(screen.queryByText(/\{#/)).toBeNull();
    expect(screen.getByLabelText('Mark: still')).toBeOnTheScreen();
    expect(screen.getByLabelText('Marks (2)')).toBeOnTheScreen();
  });

  describe('in the textbook reader', () => {
    beforeEach(() => {
      jest.mocked(settings.getNoteView).mockResolvedValue('textbook');
      jest.mocked(notes.getNote).mockResolvedValue(note({ body: '## Blood\nThe heart pumps blood around the body.' }));
    });

    it('marks the words picked, and says so', async () => {
      const toast = jest.spyOn(dialogs, 'toast').mockImplementation(() => {});
      await render(<NoteScreen />);
      await screen.findByTestId('textbook-reader');
      await act(async () => mockReader.onSelectionAction?.('mark', { text: 'heart pumps', position: null, section: 'Blood' }));
      expect(notes.updateNote).toHaveBeenLastCalledWith(
        expect.anything(),
        'n-1',
        expect.objectContaining({ body: '## Blood\nThe {#heart pumps}heart pumps blood around the body.' }),
      );
      expect(toast).toHaveBeenLastCalledWith('Marked');
      toast.mockRestore();
    });

    it('marks old bookmarks of sections in the text, once', async () => {
      jest.mocked(settings.getNoteBookmarks).mockResolvedValue(['sec-1']);
      await render(<NoteScreen />);
      await waitFor(() =>
        expect(notes.updateNote).toHaveBeenLastCalledWith(
          expect.anything(),
          'n-1',
          expect.objectContaining({ body: '## Blood {#}\nThe heart pumps blood around the body.' }),
        ),
      );
      expect(settings.setNoteBookmarks).toHaveBeenCalledWith(expect.anything(), 'n-1', []);
    });
  });
});

describe('Copy path for AI: where a part of a note is, for ChatGPT or Claude', () => {
  const LINK = 'https://studymeai.com/note/n-1';
  beforeEach(() => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(settings.getNoteView).mockResolvedValue(null);
    jest.mocked(settings.getNoteViewDefault).mockResolvedValue('auto');
    jest.mocked(settings.getNoteBookmarks).mockResolvedValue([]);
    jest.mocked(folders.getFolderPath).mockResolvedValue([{ id: 'f-1', name: 'History' }]);
  });

  it('copies the note’s path, or a request for an AI app with it, from the ⋮ menu', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'India history', body: 'Reforms began in 1991.' }));
    await render(<NoteScreen />);

    await fireEvent.press(await screen.findByLabelText('More options'));
    await fireEvent.press(screen.getByText('Copy path for AI'));
    // The sheet says where the path goes to.
    expect(await screen.findByText('History › India history')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Copy path'));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(`StudyMeAI note: History › India history\n${LINK}`);

    await fireEvent.press(screen.getByLabelText('More options'));
    await fireEvent.press(screen.getByText('Copy path for AI'));
    await fireEvent.press(await screen.findByText('Improve this note'));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(
      `Using StudyMe AI, improve this part of my notes: make it clearer and fix any mistakes. Change only this part, and keep my marks, links and images.\n\nStudyMeAI note: History › India history\n${LINK}`,
    );
  });

  it('copies a tab’s path from its menu', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'SIMD', body: 'Some text.' }));
    jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([
      {
        id: 't-1',
        noteId: 'n-1',
        kind: 'key_points',
        title: 'Key points',
        body: '- One instruction',
        position: 0,
        createdBy: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);
    await render(<NoteScreen />);

    await fireEvent(await screen.findByRole('tab', { name: /Key points/ }), 'longPress');
    await fireEvent.press(screen.getByRole('button', { name: 'Copy path for AI' }));
    await fireEvent.press(await screen.findByText('Copy path'));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(`StudyMeAI note: History › SIMD › Key points\n${LINK}?tab=t-1`);
  });

  it('copies a mark’s path from its menu', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'Roads', body: 'Roads {#Meeting}meet at junctions.' }));
    await render(<NoteScreen />);

    await fireEvent.press(await screen.findByLabelText('Mark: Meeting'));
    await fireEvent.press(screen.getByText('Copy path for AI'));
    await fireEvent.press(await screen.findByText('Explain this part'));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Using StudyMe AI, read this part of my notes.*\n\nStudyMeAI note: History › Roads › Mark "Meeting"\n.*\/note\/n-1\?mark=Meeting$/s),
    );
  });

  describe('in the textbook reader', () => {
    beforeEach(() => {
      jest.mocked(settings.getNoteView).mockResolvedValue('textbook');
      jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'Body', body: '## Blood\nThe heart pumps blood around the body.' }));
    });

    it('copies the path of the section picked words are in', async () => {
      await render(<NoteScreen />);
      await screen.findByTestId('textbook-reader');
      await act(async () => mockReader.onSelectionAction?.('path', { text: 'heart pumps', position: null, section: 'Blood' }));
      await fireEvent.press(await screen.findByText('Copy path'));
      expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(`StudyMeAI note: History › Body › Section "Blood"\n${LINK}?section=Blood`);
    });

    it('opens at the section or mark a path names', async () => {
      mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1', section: 'Blood' });
      await render(<NoteScreen />);
      expect(JSON.parse((await screen.findByTestId('reader-jump-to')).props.children)).toEqual({ section: 'Blood', mark: null, key: 1 });
    });
  });
});

describe('Links to other notes: "[[1990 history]]" in a note opens that note', () => {
  beforeEach(() => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1' });
    jest.mocked(settings.getNoteView).mockResolvedValue(null);
    jest.mocked(settings.getNoteViewDefault).mockResolvedValue('auto');
    jest.mocked(settings.getNoteBookmarks).mockResolvedValue([]);
    jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([]);
    jest.mocked(notes.findLinkedNote).mockResolvedValue(null);
  });

  it('opens the note a link names, and leaves one that isn’t there to the link screen', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(
      note({ title: 'India history', body: 'Reforms came in [[1990 history#Economy|1991]], after [[Partition]].' }),
    );
    jest.mocked(notes.findLinkedNote).mockImplementation(async (_db, target) =>
      target === '1990 history#Economy' ? { note: note({ id: 'n-2', title: '1990 history' }), section: 'Economy' } : null,
    );
    await render(<NoteScreen />);

    await fireEvent.press(await screen.findByLabelText('Open note: 1991'));
    await waitFor(() =>
      expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-2', section: 'Economy' } }),
    );
    expect(notes.findLinkedNote).toHaveBeenCalledWith(expect.anything(), '1990 history#Economy', 'n-1');

    await fireEvent.press(screen.getByLabelText('Open note: Partition'));
    await waitFor(() =>
      expect(mockRouter.router.push).toHaveBeenLastCalledWith({ pathname: '/note-link', params: { to: 'Partition', from: 'n-1' } }),
    );
  });

  it('goes to the section in place when a link names this note by its title', async () => {
    jest.mocked(settings.getNoteView).mockResolvedValue('textbook');
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'Body', body: '## Blood\nSee [[Body#Blood]].' }));
    jest.mocked(notes.findLinkedNote).mockResolvedValue({ note: note({ title: 'Body' }), section: 'Blood' });
    await render(<NoteScreen />);
    await screen.findByTestId('textbook-reader');

    await act(async () => mockReader.onOpenNote?.({ target: 'Body#Blood', note: 'Body', section: 'Blood' }));
    expect(JSON.parse(screen.getByTestId('reader-jump-to').props.children)).toEqual({ section: 'Blood', mark: null, key: 2 });
    expect(mockRouter.router.push).not.toHaveBeenCalled();
  });

  it('goes to a section of the same note in place, and says when there is no such part', async () => {
    jest.mocked(notes.getNote).mockResolvedValue(
      note({ title: 'India history', body: '# Causes\nTrade and taxes.\n\n# Results\nSee [[#Causes]] and [[#Origins]].' }),
    );
    const toast = jest.spyOn(dialogs, 'toast').mockImplementation(() => {});
    await render(<NoteScreen />);

    await fireEvent.press(await screen.findByLabelText('Go to section: Causes'));
    expect(mockRouter.router.push).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Go to section: Origins'));
    expect(toast).toHaveBeenLastCalledWith('This note has no part called "Origins"');
    expect(mockRouter.router.push).not.toHaveBeenCalled();
    toast.mockRestore();
  });

  it('opens links in a tab too', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ id: 'n-1', tab: 't-1' });
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'India history', body: 'Some text.' }));
    jest.mocked(noteTabs.listNoteTabs).mockResolvedValue([
      {
        id: 't-1',
        noteId: 'n-1',
        kind: 'key_points',
        title: 'Key points',
        body: '- Economy: [[1990 history#Economy]]',
        position: 0,
        createdBy: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);
    await render(<NoteScreen />);

    await fireEvent.press(await screen.findByLabelText('Open note: 1990 history › Economy'));
    await waitFor(() =>
      expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note-link', params: { to: '1990 history#Economy', from: 'n-1' } }),
    );
  });

  it('opens links tapped in the textbook reader, and goes to its own sections there', async () => {
    jest.mocked(settings.getNoteView).mockResolvedValue('textbook');
    jest.mocked(notes.getNote).mockResolvedValue(note({ title: 'Body', body: '## Blood\nThe heart pumps [[Blood|blood]].' }));
    await render(<NoteScreen />);
    await screen.findByTestId('textbook-reader');

    await act(async () => mockReader.onOpenNote?.({ target: 'Blood', note: 'Blood', section: null }));
    await waitFor(() => expect(mockRouter.router.push).toHaveBeenCalledWith({ pathname: '/note-link', params: { to: 'Blood', from: 'n-1' } }));

    await act(async () => mockReader.onOpenNote?.({ target: '#Blood', note: '', section: 'Blood' }));
    expect(JSON.parse(screen.getByTestId('reader-jump-to').props.children)).toEqual({ section: 'Blood', mark: null, key: 2 });
    await act(async () => mockReader.onOpenNote?.({ target: '#Blood', note: '', section: 'Blood' }));
    expect(JSON.parse(screen.getByTestId('reader-jump-to').props.children)).toEqual({ section: 'Blood', mark: null, key: 3 });
  });

  describe('the link screen', () => {
    it('opens the note it finds in its place, at the section the link names', async () => {
      mockRouter.useLocalSearchParams.mockReturnValue({ to: '1990 history#Economy', from: 'n-1' });
      jest.mocked(notes.findLinkedNote).mockResolvedValue({ note: note({ id: 'n-2', title: '1990 history' }), section: 'Economy' });
      await render(<NoteLinkScreen />);

      await waitFor(() =>
        expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note/[id]', params: { id: 'n-2', section: 'Economy' } }),
      );
      expect(notes.findLinkedNote).toHaveBeenCalledWith(expect.anything(), '1990 history#Economy', 'n-1');
    });

    it('offers to write a note that isn’t there yet, in the folder of the note the link is in', async () => {
      mockRouter.useLocalSearchParams.mockReturnValue({ to: '1990 history#Economy', from: 'n-1' });
      jest.mocked(notes.findLinkedNote).mockResolvedValue(null);
      jest.mocked(notes.getNote).mockResolvedValue(note({ folderId: 'f-1', title: 'India history' }));
      await render(<NoteLinkScreen />);

      expect(await screen.findByText('No note called "1990 history"')).toBeOnTheScreen();
      await fireEvent.press(screen.getByText('Write this note'));
      expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/note-editor', params: { title: '1990 history', folderId: 'f-1' } });
      await fireEvent.press(screen.getByText('Go back'));
      expect(mockRouter.router.back).toHaveBeenCalled();
    });

    it('starts the new note with the title the link names', async () => {
      mockRouter.useLocalSearchParams.mockReturnValue({ folderId: 'f-1', title: '1990 history' });
      await render(<NoteEditorScreen />);
      expect(await screen.findByLabelText('Title')).toHaveDisplayValue('1990 history');
    });
  });

  describe('Link to a note, in the editor', () => {
    beforeEach(() => {
      mockRouter.useLocalSearchParams.mockReturnValue({ noteId: 'n-1' });
      jest.mocked(folders.listAllFolders).mockResolvedValue([
        { id: 'f-1', parentId: null, name: 'History', favoritedAt: null, createdAt: NOW, updatedAt: NOW, deletedAt: null },
      ]);
      jest.mocked(notes.listNoteTitles).mockResolvedValue([
        { id: 'n-1', title: 'India history', folderId: 'f-1' },
        { id: 'n-2', title: '1990 history', folderId: 'f-1' },
      ]);
      jest.mocked(notes.getNote).mockImplementation(async (_db, id) =>
        id === 'n-2'
          ? note({ id: 'n-2', title: '1990 history', folderId: 'f-1', body: '# Economy\nReforms.\n\n# Politics\nElections.' })
          : note({ id: 'n-1', title: 'India history', folderId: 'f-1', body: 'Reforms came in 1991.' }),
      );
    });

    it('makes the selected words a link to the note picked, leaving out the note being written', async () => {
      await render(<NoteEditorScreen />);
      const text = await screen.findByLabelText('Note');
      await waitFor(() => expect(text).toHaveDisplayValue('Reforms came in 1991.'));
      await fireEvent(text, 'selectionChange', { nativeEvent: { selection: { start: 16, end: 20 } } });

      await fireEvent.press(screen.getByLabelText('Link to a note'));
      expect(await screen.findByText('"1991" will open the note you pick.')).toBeOnTheScreen();
      expect(screen.getByText('1990 history')).toBeOnTheScreen();
      expect(screen.queryByText('India history')).toBeNull();
      await fireEvent.press(screen.getByText('1990 history'));

      expect(screen.getByLabelText('Note')).toHaveDisplayValue('Reforms came in [[1990 history|1991]].');
    });

    it('links to a section of a note', async () => {
      await render(<NoteEditorScreen />);
      const text = await screen.findByLabelText('Note');
      await waitFor(() => expect(text).toHaveDisplayValue('Reforms came in 1991.'));
      await fireEvent(text, 'selectionChange', { nativeEvent: { selection: { start: 21, end: 21 } } });

      await fireEvent.press(screen.getByLabelText('Link to a note'));
      await fireEvent.press(await screen.findByLabelText('Link to a section of 1990 history'));
      await fireEvent.press(await screen.findByText('Economy'));

      expect(screen.getByLabelText('Note')).toHaveDisplayValue('Reforms came in 1991. [[1990 history#Economy]]');
    });
  });
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import AnkiImportScreen from '@/app/anki-import';
import { importAnkiCards } from '@/data/anki-import';
import * as decks from '@/data/decks';
import type { DeckWithCount } from '@/data/types';
import { AnkiFileError } from '@/lib/anki-package';
import { tell } from '@/lib/dialogs';
import { pickAnkiFile, type PickedAnkiFile } from '@/services/anki-import';
import { mockRouter } from '@/test-utils/mock-router';

jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/data/decks');
jest.mock('@/data/anki-import', () => ({ importAnkiCards: jest.fn() }));
jest.mock('@/lib/dialogs', () => ({ tell: jest.fn() }));
jest.mock('@/services/anki-import', () => ({ pickAnkiFile: jest.fn(), mediaKeeper: jest.fn(() => jest.fn()) }));

const card = (id: string, front: string) => ({ id, front, back: `${front} back`, frontMedia: [], backMedia: [] });
const file: PickedAnkiFile = {
  name: 'Biology.apkg',
  decks: [
    { id: '1', deck: 'Biology', group: null, cards: [card('a', 'DNA'), card('b', 'RNA')] },
    { id: '2', deck: 'Biology', group: 'Cells', cards: [card('c', 'Nucleus')] },
  ],
  skipped: 2,
  media: () => null,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.useLocalSearchParams.mockReturnValue({});
  jest.mocked(decks.listDecks).mockResolvedValue([{ id: 'mine', name: 'My deck', cardCount: 4 } as DeckWithCount]);
  jest.mocked(pickAnkiFile).mockResolvedValue(file);
  jest.mocked(importAnkiCards).mockResolvedValue({ deckIds: ['new'], added: 2, already: 0, missingMedia: 0 });
});

const chooseFile = async () => {
  await render(<AnkiImportScreen />);
  await fireEvent.press(screen.getByText('Choose file'));
};

describe('Import from AnkiDroid', () => {
  it('imports the decks and single cards that are ticked, and opens the new deck', async () => {
    await chooseFile();
    expect(await screen.findByText('Import 3 cards')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Show the cards of Biology'));
    await fireEvent.press(screen.getByLabelText('RNA'));
    expect(screen.getByText('1 of 2 cards')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Import 2 cards'));

    await waitFor(() => expect(mockRouter.router.replace).toHaveBeenCalledWith({ pathname: '/deck/[id]', params: { id: 'new' } }));
    const [, cards, options] = jest.mocked(importAnkiCards).mock.calls[0];
    expect(cards.map((c) => [c.deck, c.group, c.front])).toEqual([['Biology', null, 'DNA'], ['Biology', 'Cells', 'Nucleus']]);
    expect(options.deckId).toBeNull();
    expect(tell).toHaveBeenCalledWith('Cards imported', '2 cards added.', 'done');
  });

  it('adds to the deck it was opened from, and goes back to it', async () => {
    mockRouter.useLocalSearchParams.mockReturnValue({ deckId: 'mine' });
    jest.mocked(importAnkiCards).mockResolvedValue({ deckIds: ['mine'], added: 1, already: 2, missingMedia: 1 });
    await chooseFile();
    expect(await screen.findByLabelText('Add to: My deck')).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Import 3 cards'));

    await waitFor(() => expect(mockRouter.router.back).toHaveBeenCalled());
    expect(jest.mocked(importAnkiCards).mock.calls[0][2].deckId).toBe('mine');
    expect(tell).toHaveBeenCalledWith('Cards imported', "1 card added. 2 cards were in the deck already. One picture or sound couldn't be brought in.", 'done');
  });

  it('says why a file cannot be read, and lets the student choose again', async () => {
    jest.mocked(pickAnkiFile).mockRejectedValue(new AnkiFileError('Not an AnkiDroid file.'));
    await chooseFile();
    await waitFor(() => expect(tell).toHaveBeenCalledWith("Can't import this file", 'Not an AnkiDroid file.'));
    expect(screen.getByText('Choose file')).toBeOnTheScreen();
  });
});

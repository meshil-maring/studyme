import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import BinScreen from '@/app/bin';
import { createCard, deleteCard, listCards } from '@/data/cards';
import { createDeck, deleteDeck, listDecks } from '@/data/decks';
import { createNote, deleteNote } from '@/data/notes';
import { listTrash } from '@/data/trash';
import { confirm } from '@/lib/confirm';
import { tell } from '@/lib/dialogs';
import { createTestDb } from '@/test-utils/test-db';

let mockDb: SQLiteDatabase;
jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/hooks/use-reload-after-sync', () => ({ useReloadAfterSync: () => undefined }));
jest.mock('@/lib/confirm', () => ({ confirm: jest.fn(() => Promise.resolve(true)) }));
jest.mock('@/lib/dialogs', () => ({ ...jest.requireActual('@/lib/dialogs'), tell: jest.fn() }));

const later = () => new Promise((r) => setTimeout(r, 5));

beforeEach(async () => {
  jest.clearAllMocks();
  mockDb = await createTestDb();
});

describe('Recycle bin', () => {
  it('shows deleted decks, cards and notes, and restores a deck with its cards', async () => {
    const biology = await createDeck(mockDb, { name: 'Biology' });
    await createCard(mockDb, biology, { front: 'Cell?', back: 'Unit of life' });
    const history = await createDeck(mockDb, { name: 'History' });
    const card = await createCard(mockDb, history, { front: 'When was the **French Revolution**?', back: '1789' });
    const note = await createNote(mockDb, null, { title: 'Waves', style: 'plain', body: '' });
    await deleteDeck(mockDb, biology);
    await deleteCard(mockDb, card);
    await deleteNote(mockDb, note);

    await render(<BinScreen />);
    expect(await screen.findByText('Deck · 1 card')).toBeOnTheScreen();
    expect(screen.getByText('When was the French Revolution?')).toBeOnTheScreen(); // without its marks
    expect(screen.getByText('Card · From History')).toBeOnTheScreen();
    expect(screen.getByText('From Notes')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Restore Biology'));
    await waitFor(() => expect(screen.queryByText('Biology')).toBeNull());
    expect((await listCards(mockDb, biology)).map((c) => c.front)).toEqual(['Cell?']);
    expect(tell).not.toHaveBeenCalled();
  });

  it('says so when a card brings its deleted deck back', async () => {
    const deck = await createDeck(mockDb, { name: 'History' });
    const card = await createCard(mockDb, deck, { front: 'When?', back: '1789' });
    await deleteCard(mockDb, card);
    await later();
    await deleteDeck(mockDb, deck);

    await render(<BinScreen />);
    await fireEvent.press(await screen.findByLabelText('Restore When?'));
    await waitFor(() =>
      expect(tell).toHaveBeenCalledWith('Restored with its deck', expect.stringContaining('"History"'), 'done'),
    );
    expect((await listDecks(mockDb)).map((d) => d.cardCount)).toEqual([1]);
    expect(await screen.findByText('The bin is empty')).toBeOnTheScreen();
  });

  it('asks before deleting a deck for good, naming its cards', async () => {
    const deck = await createDeck(mockDb, { name: 'History' });
    await createCard(mockDb, deck, { front: 'When?', back: '1789' });
    await deleteDeck(mockDb, deck);

    await render(<BinScreen />);
    await fireEvent.press(await screen.findByText('History'));
    await fireEvent.press(await screen.findByText('Delete forever'));
    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith(
        'Delete forever?',
        '"History" and its 1 card will be deleted for good. This can\'t be undone.',
        'Delete forever',
      ),
    );
    expect(await screen.findByText('The bin is empty')).toBeOnTheScreen();
    expect(await listTrash(mockDb)).toEqual([]);
  });
});

import type { SQLiteDatabase } from 'expo-sqlite';

import { importAnkiCards, type IncomingCard, type KeepMedia } from '@/data/anki-import';
import { listAttachmentsForCards } from '@/data/attachments';
import { listGroups } from '@/data/card-groups';
import { createCard, listCards } from '@/data/cards';
import { createDeck, listDecks } from '@/data/decks';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const card = (front: string, deck: string, group: string | null = null, more: Partial<IncomingCard> = {}): IncomingCard => ({
  front,
  back: `${front}!`,
  frontMedia: [],
  backMedia: [],
  deck,
  group,
  ...more,
});
const keepMedia: KeepMedia = async (name) => (name === 'gone.png' ? null : { kind: 'image', uri: `file://${name}`, name, mimeType: 'image/png' });

describe('importAnkiCards', () => {
  it('makes the decks and groups, with the cards in order and their pictures', async () => {
    await createDeck(db, { name: 'Maths' });
    const many = Array.from({ length: 120 }, (_, i) => card(`Q${i}`, 'Biology', i % 2 ? 'Cells' : null));
    const progress: number[] = [];
    const result = await importAnkiCards(
      db,
      [...many, card('Sum', 'Maths', null, { frontMedia: ['a.png', 'gone.png'], backMedia: ['a.png'] })],
      { deckId: null, keepMedia, onProgress: (done) => progress.push(done) },
    );

    expect(result).toMatchObject({ added: 121, already: 0, missingMedia: 1 });
    expect(progress).toEqual([50, 100, 121]);
    expect((await listDecks(db)).map((d) => [d.name, d.cardCount]).sort()).toEqual([['Biology', 120], ['Maths (copy)', 1], ['Maths', 0]]);
    const [biology, maths] = result.deckIds;
    const cards = await listCards(db, biology);
    expect(cards.map((c) => c.front)).toEqual(many.map((c) => c.front));
    const [cells] = await listGroups(db, biology);
    expect(cells.name).toBe('Cells');
    expect(cards.filter((c) => c.groupId === cells.id)).toHaveLength(60);
    const [sum] = await listCards(db, maths);
    const files = (await listAttachmentsForCards(db, [sum.id])).get(sum.id)!;
    expect(files.map((f) => [f.side, f.name, f.kind])).toEqual([['front', 'a.png', 'image'], ['back', 'a.png', 'image']]);
  });

  it('adds to a deck only what it does not have yet', async () => {
    const deckId = await createDeck(db, { name: 'Mine' });
    await createCard(db, deckId, { front: 'Q1', back: 'Q1!' });
    const cards = [card('Q1', 'Biology'), card('Q2', 'Biology', 'Cells')];

    expect(await importAnkiCards(db, cards, { deckId, keepMedia })).toMatchObject({ deckIds: [deckId], added: 1, already: 1 });
    expect(await importAnkiCards(db, cards, { deckId, keepMedia })).toMatchObject({ added: 0, already: 2 });
    expect((await listDecks(db)).map((d) => d.cardCount)).toEqual([2]);
    expect((await listGroups(db, deckId)).map((g) => g.name)).toEqual(['Cells']);
  });

  it('keeps several decks apart as groups when they go into one', async () => {
    const deckId = await createDeck(db, { name: 'Mine' });
    await importAnkiCards(db, [card('a', 'Biology', 'Cells'), card('b', 'Maths')], { deckId, keepMedia });
    expect((await listGroups(db, deckId)).map((g) => g.name)).toEqual(['Biology › Cells', 'Maths']);
  });
});

import type { SQLiteDatabase } from 'expo-sqlite';

import { addAttachment, listAttachmentsForCards } from '@/data/attachments';
import { createCard, listCards, rateCard } from '@/data/cards';
import { copyCards, copyItems, duplicateDeck } from '@/data/copy';
import { createDeck, listDecks } from '@/data/decks';
import { createFolder, FolderMoveError, listFolders } from '@/data/folders';
import { addNoteAttachment, createNote, getNote, listNoteAttachments, listNotes } from '@/data/notes';
import { createTestDb } from '@/test-utils/test-db';

jest.mock('@/lib/attachment-files', () => ({
  keepFile: jest.fn(async ({ uri }: { uri: string }) => `${uri}.copy`),
}));

let db: SQLiteDatabase;

beforeEach(async () => {
  db = await createTestDb();
});

describe('copying cards and decks', () => {
  it('copies a card with its file, as a card not rated yet', async () => {
    const from = await createDeck(db, { name: 'Biology' });
    const to = await createDeck(db, { name: 'Revision' });
    const card = await createCard(db, from, { front: 'Q', back: 'A' });
    await rateCard(db, card, 'hard');
    await addAttachment(db, card, { side: 'front', kind: 'image', uri: 'file:///a.png', name: 'a.png' });

    await copyCards(db, [card], to);

    const [copy] = await listCards(db, to);
    expect(copy).toMatchObject({ front: 'Q', back: 'A', rating: null });
    expect(copy.id).not.toBe(card);
    expect(await listCards(db, from)).toHaveLength(1);
    const files = await listAttachmentsForCards(db, [copy.id]);
    expect(files.get(copy.id)?.[0].uri).toBe('file:///a.png.copy');
  });

  it('makes a second deck with the same cards, named as a copy', async () => {
    const deck = await createDeck(db, { name: 'Biology' });
    await createCard(db, deck, { front: 'Q', back: 'A' });

    await duplicateDeck(db, deck);
    await duplicateDeck(db, deck);

    const decks = await listDecks(db);
    expect(decks.map((d) => d.name).sort()).toEqual(['Biology', 'Biology (copy 2)', 'Biology (copy)']);
    expect(decks.every((d) => d.cardCount === 1)).toBe(true);
  });
});

describe('copying folders and notes', () => {
  it('copies a folder with what is inside, pointing note images at the copies', async () => {
    const folder = await createFolder(db, { parentId: null, name: 'Physics' });
    await createFolder(db, { parentId: folder, name: 'Motion' });
    const note = await createNote(db, folder, { title: 'Speed', style: 'plain' });
    const image = await addNoteAttachment(db, note, { kind: 'image', uri: 'file:///g.png', name: 'g.png' });
    await db.runAsync('UPDATE notes SET body = ? WHERE id = ?', `![graph](${image})`, note);

    await copyItems(db, { folderIds: [folder], noteIds: [] }, null);

    const copy = (await listFolders(db, null)).find((f) => f.name === 'Physics (copy)')!;
    expect(copy).toMatchObject({ folderCount: 1, noteCount: 1 });
    const [noteCopy] = await listNotes(db, copy.id);
    const [imageCopy] = await listNoteAttachments(db, noteCopy.id);
    expect(imageCopy.id).not.toBe(image);
    expect((await getNote(db, noteCopy.id))?.body).toBe(`![graph](${imageCopy.id})`);
    expect((await getNote(db, note))?.body).toBe(`![graph](${image})`);
  });

  it("won't copy a folder into itself", async () => {
    const folder = await createFolder(db, { parentId: null, name: 'Physics' });
    const inside = await createFolder(db, { parentId: folder, name: 'Motion' });

    await expect(copyItems(db, { folderIds: [folder], noteIds: [] }, inside)).rejects.toThrow(FolderMoveError);
    expect(await listFolders(db, inside)).toHaveLength(0);
  });
});

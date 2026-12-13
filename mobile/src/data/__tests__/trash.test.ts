import type { SQLiteDatabase } from 'expo-sqlite';

import { addAttachment, listAttachmentsForCards } from '@/data/attachments';
import { createGroup, deleteGroup, listGroups } from '@/data/card-groups';
import { createCard, deleteCard, deleteCards, getCard, listCards } from '@/data/cards';
import { createDeck, deleteDeck, getDeck, listDecks } from '@/data/decks';
import { createFolder, deleteFolder, getFolder, listFolders } from '@/data/folders';
import { listNotePages, saveNotePage } from '@/data/note-pages';
import { createNoteTab, deleteNoteTab, listNoteTabs } from '@/data/note-tabs';
import { addNoteAttachment, createNote, deleteNote, getNote, listNoteAttachments, listNotes } from '@/data/notes';
import {
  countTrash,
  daysLeft,
  deleteForever,
  emptyTrash,
  listTrash,
  purgeOldTrash,
  restoreFromTrash,
  TRASH_DAYS,
} from '@/data/trash';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;

beforeEach(async () => {
  db = await createTestDb();
});

const later = () => new Promise((r) => setTimeout(r, 5));
const note = (folderId: string | null, title: string) => createNote(db, folderId, { title, style: 'plain', body: 'text' });

/** Class 10 › Physics (with a note) › Motion (with a note) */
async function makeTree() {
  const classId = await createFolder(db, { parentId: null, name: 'Class 10' });
  const physics = await createFolder(db, { parentId: classId, name: 'Physics' });
  const motion = await createFolder(db, { parentId: physics, name: 'Motion' });
  const forces = await note(physics, 'Forces');
  const speed = await note(motion, 'Speed');
  return { classId, physics, motion, forces, speed };
}

describe('recycle bin', () => {
  it('keeps a deleted note in the bin and restores it to its folder', async () => {
    const { physics, forces } = await makeTree();
    await deleteNote(db, forces);

    expect(await getNote(db, forces)).toBeNull();
    const bin = await listTrash(db);
    expect(bin).toEqual([
      expect.objectContaining({ kind: 'note', id: forces, name: 'Forces', path: [expect.anything(), expect.objectContaining({ name: 'Physics' })] }),
    ]);

    expect(await restoreFromTrash(db, 'note', forces)).toBe(physics);
    expect((await getNote(db, forces))?.folderId).toBe(physics);
    expect(await countTrash(db)).toBe(0);
  });

  it('shows a deleted folder once, and restores everything that went in with it', async () => {
    const { classId, physics, motion, forces, speed } = await makeTree();
    await deleteFolder(db, physics);

    const bin = await listTrash(db);
    expect(bin).toHaveLength(1);
    expect(bin[0]).toMatchObject({ kind: 'folder', id: physics, folderCount: 1, noteCount: 2 });

    await restoreFromTrash(db, 'folder', physics);
    expect((await listFolders(db, classId)).map((f) => f.id)).toEqual([physics]);
    expect(await getFolder(db, motion)).not.toBeNull();
    expect(await getNote(db, forces)).not.toBeNull();
    expect(await getNote(db, speed)).not.toBeNull();
  });

  it('keeps a note deleted before its folder as its own item, and leaves it out of the folder restore', async () => {
    const { physics, forces, speed, motion } = await makeTree();
    await deleteNote(db, speed);
    await new Promise((r) => setTimeout(r, 5));
    await deleteFolder(db, physics);

    const bin = await listTrash(db);
    expect(bin.map((i) => i.id).sort()).toEqual([physics, speed].sort());

    await restoreFromTrash(db, 'folder', physics);
    expect(await getNote(db, forces)).not.toBeNull();
    expect(await getNote(db, speed)).toBeNull();
    expect(await restoreFromTrash(db, 'note', speed)).toBe(motion);
  });

  it('restores to the top level when the folder it was in is gone', async () => {
    const { physics, forces } = await makeTree();
    await deleteNote(db, forces);
    await new Promise((r) => setTimeout(r, 5));
    await deleteFolder(db, physics);
    await deleteForever(db, 'folder', physics);

    expect(await restoreFromTrash(db, 'note', forces)).toBeNull();
    expect((await listNotes(db, null)).map((n) => n.id)).toEqual([forces]);
  });

  it('gives a restored folder a new name when its name is taken', async () => {
    const { classId, physics } = await makeTree();
    await deleteFolder(db, physics);
    await createFolder(db, { parentId: classId, name: 'Physics' });

    await restoreFromTrash(db, 'folder', physics);
    expect((await getFolder(db, physics))?.name).toBe('Physics (2)');
  });

  it('keeps attachments while in the bin, and deletes them for good', async () => {
    const { forces } = await makeTree();
    await addNoteAttachment(db, forces, { kind: 'image', uri: 'file:///a.png', name: 'a.png', mimeType: 'image/png' });
    await deleteNote(db, forces);
    await restoreFromTrash(db, 'note', forces);
    expect(await listNoteAttachments(db, forces)).toHaveLength(1);

    await deleteNote(db, forces);
    await deleteForever(db, 'note', forces);
    expect(await listTrash(db)).toEqual([]);
    const left = await db.getAllAsync<{ deleted_at: string | null }>('SELECT deleted_at FROM note_attachments WHERE note_id = ?', forces);
    expect(left.every((a) => a.deleted_at !== null)).toBe(true);
    // Gone for good: it can't be restored.
    await restoreFromTrash(db, 'note', forces);
    expect(await getNote(db, forces)).toBeNull();
  });

  it('empties the bin, folder contents included', async () => {
    const { physics, classId } = await makeTree();
    const other = await note(classId, 'Other');
    await deleteFolder(db, physics);
    await deleteNote(db, other);
    expect(await countTrash(db)).toBe(2);

    await emptyTrash(db);
    expect(await countTrash(db)).toBe(0);
    const purged = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM notes WHERE purged_at IS NULL AND deleted_at IS NOT NULL');
    expect(purged?.n).toBe(0);
  });

  it(`empties items deleted more than ${TRASH_DAYS} days ago`, async () => {
    const { forces, speed } = await makeTree();
    await deleteNote(db, forces);
    await deleteNote(db, speed);
    const old = new Date(Date.now() - (TRASH_DAYS + 1) * 86_400_000).toISOString();
    await db.runAsync('UPDATE notes SET deleted_at = ? WHERE id = ?', old, forces);

    expect(await purgeOldTrash(db)).toBe(1);
    expect((await listTrash(db)).map((i) => i.id)).toEqual([speed]);
  });

  describe('tabs and handwriting of a note', () => {
    const ink = { v: 1 as const, paper: 'lined' as const, height: 1414, strokes: [{ c: '#1f2933', w: 5, p: [1, 2, 3, 4] }] };
    const addTab = async (noteId: string, title: string) => (await createNoteTab(db, noteId, { kind: 'custom', title, body: `About ${title}` }))!;
    const tabs = async (noteId: string) => (await listNoteTabs(db, noteId)).map((t) => t.title);
    const pages = async (noteId: string) => (await listNotePages(db, noteId)).map((p) => p.page);

    it('come back with the note', async () => {
      const { forces } = await makeTree();
      await addTab(forces, 'Key points');
      await addTab(forces, 'Quiz');
      await saveNotePage(db, forces, 'h:intro', 'Intro', [ink]);
      await deleteNote(db, forces);
      // Only the note is listed, not each tab.
      expect((await listTrash(db)).map((i) => i.kind)).toEqual(['note']);
      expect(await countTrash(db)).toBe(1);

      await restoreFromTrash(db, 'note', forces);
      expect(await tabs(forces)).toEqual(['Key points', 'Quiz']);
      expect(await pages(forces)).toEqual(['h:intro']);
      expect(await countTrash(db)).toBe(0);
    });

    it('come back with the folder the note was in, each note staying in its own folder', async () => {
      const { physics, motion, forces, speed } = await makeTree();
      await addTab(forces, 'Key points');
      await addTab(speed, 'Formulas');
      await saveNotePage(db, speed, 'h:intro', 'Intro', [ink]);
      await deleteFolder(db, physics);
      expect((await listTrash(db)).map((i) => i.kind)).toEqual(['folder']);

      await restoreFromTrash(db, 'folder', physics);
      expect(await tabs(forces)).toEqual(['Key points']);
      expect(await tabs(speed)).toEqual(['Formulas']);
      expect(await pages(speed)).toEqual(['h:intro']);
      expect((await getNote(db, forces))?.folderId).toBe(physics);
      expect((await getNote(db, speed))?.folderId).toBe(motion);
    });

    it('leaves out what was deleted before the note', async () => {
      const { forces } = await makeTree();
      const old = await addTab(forces, 'Old');
      await addTab(forces, 'Key points');
      await saveNotePage(db, forces, 'h:intro', 'Intro', [ink]);
      await saveNotePage(db, forces, 'h:intro', 'Intro', []); // cleared
      await deleteNoteTab(db, old);
      await later();
      await deleteNote(db, forces);

      await restoreFromTrash(db, 'note', forces);
      expect(await tabs(forces)).toEqual(['Key points']);
      expect(await pages(forces)).toEqual([]);
      expect((await listTrash(db)).map((i) => i.id)).toEqual([old]);
    });

    it('keeps a deleted tab in the bin and restores it to its place', async () => {
      const { physics, forces } = await makeTree();
      const key = await addTab(forces, 'Key points');
      await addTab(forces, 'Quiz');
      await deleteNoteTab(db, key);
      expect(await tabs(forces)).toEqual(['Quiz']);
      expect(await listTrash(db)).toEqual([
        expect.objectContaining({ kind: 'tab', id: key, name: 'Key points', noteTitle: 'Forces', noteDeleted: false }),
      ]);
      expect(await countTrash(db)).toBe(1);

      expect(await restoreFromTrash(db, 'tab', key)).toBe(physics);
      expect((await listNoteTabs(db, forces)).map((t) => [t.title, t.body])).toEqual([
        ['Key points', 'About Key points'],
        ['Quiz', 'About Quiz'],
      ]);
      expect(await countTrash(db)).toBe(0);
    });

    it('brings a deleted note back with its tab, at the top level when its folder is deleted', async () => {
      const { physics, forces } = await makeTree();
      const key = await addTab(forces, 'Key points');
      await addTab(forces, 'Quiz');
      await deleteNoteTab(db, key);
      await later();
      await deleteFolder(db, physics);
      expect((await listTrash(db)).find((i) => i.kind === 'tab')).toMatchObject({ id: key, noteDeleted: true });

      expect(await restoreFromTrash(db, 'tab', key)).toBeNull();
      expect((await getNote(db, forces))?.folderId).toBeNull();
      expect(await tabs(forces)).toEqual(['Key points', 'Quiz']);
      // The folder is still in the bin, with what is left in it.
      expect(await listTrash(db)).toEqual([expect.objectContaining({ kind: 'folder', id: physics, noteCount: 1 })]);
    });

    it('deletes a tab for good, and the tabs of a note deleted for good with it', async () => {
      const { forces } = await makeTree();
      const key = await addTab(forces, 'Key points');
      const quiz = await addTab(forces, 'Quiz');
      await deleteNoteTab(db, key);
      await deleteForever(db, 'tab', key);
      expect(await listTrash(db)).toEqual([]);
      await restoreFromTrash(db, 'tab', key);
      expect(await tabs(forces)).toEqual(['Quiz']);

      await deleteNoteTab(db, quiz);
      await later();
      await deleteNote(db, forces);
      await deleteForever(db, 'note', forces);
      expect(await listTrash(db)).toEqual([]);
      expect(await countTrash(db)).toBe(0);
      await restoreFromTrash(db, 'tab', quiz);
      expect(await getNote(db, forces)).toBeNull();
    });

    it(`empties a tab deleted more than ${TRASH_DAYS} days ago`, async () => {
      const { forces } = await makeTree();
      const key = await addTab(forces, 'Key points');
      await deleteNoteTab(db, key);
      const old = new Date(Date.now() - (TRASH_DAYS + 1) * 86_400_000).toISOString();
      await db.runAsync('UPDATE note_tabs SET deleted_at = ? WHERE id = ?', old, key);
      expect(await purgeOldTrash(db)).toBe(1);
      expect(await listTrash(db)).toEqual([]);
    });
  });

  describe('decks and cards', () => {
    /** Biology: a group "Cells" with one card (with a picture), and a card in no group. */
    async function makeDeck() {
      const deck = await createDeck(db, { name: 'Biology' });
      const group = await createGroup(db, deck, 'Cells');
      const grouped = await createCard(db, deck, { front: 'What is a **cell**?', back: 'Unit of life', groupId: group });
      const loose = await createCard(db, deck, { front: 'What is DNA?', back: 'A molecule' });
      await addAttachment(db, grouped, { side: 'front', kind: 'image', uri: 'file:///cell.png', name: 'cell.png' });
      return { deck, group, grouped, loose };
    }
    const pictures = async (cardId: string) => (await listAttachmentsForCards(db, [cardId])).get(cardId) ?? [];

    it('keeps a deleted card in the bin and restores it to its deck and group, picture included', async () => {
      const { deck, group, grouped, loose } = await makeDeck();
      await deleteCard(db, grouped);
      expect((await listCards(db, deck)).map((c) => c.id)).toEqual([loose]);
      expect(await listTrash(db)).toEqual([
        expect.objectContaining({ kind: 'card', id: grouped, name: 'What is a **cell**?', deckName: 'Biology', deckDeleted: false }),
      ]);
      expect(await countTrash(db)).toBe(1);

      await restoreFromTrash(db, 'card', grouped);
      expect(await getCard(db, grouped)).toMatchObject({ deckId: deck, groupId: group });
      expect(await pictures(grouped)).toHaveLength(1);
      expect(await countTrash(db)).toBe(0);
    });

    it('lists cards deleted together one by one', async () => {
      const { grouped, loose } = await makeDeck();
      await deleteCards(db, [grouped, loose]);
      expect((await listTrash(db)).map((i) => i.id).sort()).toEqual([grouped, loose].sort());
    });

    it('shows a deleted deck once, and restores its cards and groups with it', async () => {
      const { deck, group, grouped, loose } = await makeDeck();
      await deleteDeck(db, deck);
      expect(await listTrash(db)).toEqual([expect.objectContaining({ kind: 'deck', id: deck, name: 'Biology', cardCount: 2 })]);
      expect(await countTrash(db)).toBe(1);

      await restoreFromTrash(db, 'deck', deck);
      expect((await listDecks(db)).map((d) => [d.id, d.cardCount])).toEqual([[deck, 2]]);
      expect((await listCards(db, deck)).map((c) => c.id).sort()).toEqual([grouped, loose].sort());
      expect((await listGroups(db, deck)).map((g) => g.id)).toEqual([group]);
      expect(await pictures(grouped)).toHaveLength(1);
    });

    it('leaves a card deleted before its deck out of the deck, and brings the deck back with the card', async () => {
      const { deck, grouped, loose } = await makeDeck();
      await deleteCard(db, loose);
      await later();
      await deleteDeck(db, deck);
      const bin = await listTrash(db);
      expect(bin.find((i) => i.kind === 'deck')).toMatchObject({ id: deck, cardCount: 1 });
      expect(bin.find((i) => i.kind === 'card')).toMatchObject({ id: loose, deckDeleted: true });

      await restoreFromTrash(db, 'card', loose);
      expect((await listCards(db, deck)).map((c) => c.id).sort()).toEqual([grouped, loose].sort());
      expect(await listTrash(db)).toEqual([]);
    });

    it('brings back a deck that is gone for good with only the restored card', async () => {
      const { deck, loose } = await makeDeck();
      await deleteCard(db, loose);
      await later();
      await deleteDeck(db, deck);
      await deleteForever(db, 'deck', deck);
      expect((await listTrash(db)).map((i) => i.id)).toEqual([loose]);

      await restoreFromTrash(db, 'card', loose);
      expect(await getDeck(db, deck)).toMatchObject({ name: 'Biology' });
      expect((await listCards(db, deck)).map((c) => c.id)).toEqual([loose]);
      expect(await listTrash(db)).toEqual([]);
      // It can be deleted and restored again like any deck.
      await later();
      await deleteDeck(db, deck);
      expect((await listTrash(db)).map((i) => [i.id, i.cardCount])).toEqual([[deck, 1]]);
    });

    it('restores a card whose group was deleted meanwhile to no group', async () => {
      const { group, grouped } = await makeDeck();
      await deleteCard(db, grouped);
      await deleteGroup(db, group);
      await restoreFromTrash(db, 'card', grouped);
      expect((await getCard(db, grouped))?.groupId).toBeNull();
    });

    it('deletes for good with the pictures, and then it cannot be restored', async () => {
      const { deck, grouped } = await makeDeck();
      await deleteDeck(db, deck);
      const left = () => db.getFirstAsync<{ deleted_at: string | null }>('SELECT deleted_at FROM attachments WHERE card_id = ?', grouped);
      expect((await left())?.deleted_at).toBeNull();

      await emptyTrash(db);
      expect((await left())?.deleted_at).not.toBeNull();
      expect(await countTrash(db)).toBe(0);
      await restoreFromTrash(db, 'deck', deck);
      await restoreFromTrash(db, 'card', grouped);
      expect(await listDecks(db)).toEqual([]);
    });

    it(`empties decks and cards deleted more than ${TRASH_DAYS} days ago`, async () => {
      const { deck, loose } = await makeDeck();
      const other = await createDeck(db, { name: 'History' });
      await deleteCard(db, loose);
      await deleteDeck(db, other);
      const old = new Date(Date.now() - (TRASH_DAYS + 1) * 86_400_000).toISOString();
      await db.runAsync('UPDATE cards SET deleted_at = ? WHERE id = ?', old, loose);
      await db.runAsync('UPDATE decks SET deleted_at = ? WHERE id = ?', old, other);
      expect(await purgeOldTrash(db)).toBe(2);
      expect(await listTrash(db)).toEqual([]);
      expect(await getDeck(db, deck)).not.toBeNull();
    });
  });

  it('counts the days left', () => {
    const now = new Date('2026-12-06T12:00:00Z');
    expect(daysLeft('2026-12-06T12:00:00Z', now)).toBe(TRASH_DAYS);
    expect(daysLeft('2026-11-01T12:00:00Z', now)).toBe(0);
  });
});

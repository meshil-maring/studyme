import { formatSize, getAbout } from '@/data/about';
import { createCard } from '@/data/cards';
import { createDeck } from '@/data/decks';
import { createFolder } from '@/data/folders';
import { addNoteAttachment, createNote, renameNote, getNote } from '@/data/notes';
import { setNoteTags, createTag } from '@/data/tags';
import { createTestDb } from '@/test-utils/test-db';

jest.mock('@/lib/attachment-files', () => ({ fileSize: () => 1000 }));

it("adds up a folder's text and files, and collects its notes' tags", async () => {
  const db = await createTestDb();
  const folder = await createFolder(db, { parentId: null, name: 'Physics' });
  const inside = await createFolder(db, { parentId: folder, name: 'Motion' });
  const note = await createNote(db, inside, { title: 'Speed', style: 'plain', body: 'abc' });
  await addNoteAttachment(db, note, { kind: 'image', uri: 'file:///g.png', name: 'g.png' });
  await setNoteTags(db, note, [await createTag(db, { name: 'Exam', color: 'blue' })]);

  // "Speed" + "abc" + the empty Cornell rows "[]" + the file
  expect(await getAbout(db, 'folder', folder)).toEqual({ bytes: 1010, tags: ['Exam'] });
});

it('measures a deck, which has no tags', async () => {
  const db = await createTestDb();
  const deck = await createDeck(db, { name: 'Biology' });
  await createCard(db, deck, { front: 'Q?', back: 'é' });

  expect(await getAbout(db, 'deck', deck)).toEqual({ bytes: 4, tags: null });
});

it('renames a note without touching its text', async () => {
  const db = await createTestDb();
  const note = await createNote(db, null, { title: 'Speed', style: 'plain', body: 'abc' });

  await renameNote(db, note, '  Velocity ');

  expect(await getNote(db, note)).toMatchObject({ title: 'Velocity', body: 'abc' });
});

it('writes sizes the short way', () => {
  expect(formatSize(820)).toBe('820 B');
  expect(formatSize(12 * 1024)).toBe('12 KB');
  expect(formatSize(1.4 * 1024 * 1024)).toBe('1.4 MB');
});

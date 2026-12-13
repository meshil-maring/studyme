import type { SQLiteDatabase } from 'expo-sqlite';

import { getNotePage, listNotePages, ORIGINAL_HANDWRITING, saveNotePage, typeOutNote } from '@/data/note-pages';
import { createFolder } from '@/data/folders';
import { createNote, deleteNote, getNote, updateNote } from '@/data/notes';
import { emptyInk, serializeSheets, type Ink } from '@/lib/ink';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const written = (x: number): Ink => ({ ...emptyInk(), strokes: [{ c: '#1f2933', w: 5, p: [x, x, x + 10, x + 10] }] });

const writtenKeys = async (noteId: string) => (await listNotePages(db, noteId)).map((p) => p.page);

describe('handwriting pages for headings and questions', () => {
  it('keeps a separate page for each heading of each note', async () => {
    const a = await createNote(db, null, { title: 'Quadratics', style: 'plain', body: '## Intro' });
    const b = await createNote(db, null, { title: 'Circles', style: 'plain', body: '## Intro' });
    await saveNotePage(db, a, 'h:intro', 'Intro', [written(1)]);
    await saveNotePage(db, a, 'q:q1', 'Q1.', [written(2)]);
    await saveNotePage(db, b, 'h:intro', 'Intro', [written(3)]);

    expect(await getNotePage(db, a, 'h:intro')).toEqual([written(1)]);
    expect(await getNotePage(db, b, 'h:intro')).toEqual([written(3)]);
    expect(await getNotePage(db, a, 'h:other')).toBeNull();
    expect(await writtenKeys(a)).toEqual(['h:intro', 'q:q1']);

    // Writing again replaces the page.
    await saveNotePage(db, a, 'h:intro', 'Intro', [written(9)]);
    expect(await getNotePage(db, a, 'h:intro')).toEqual([written(9)]);
  });

  it('forgets a page wiped clean, and never makes an empty one', async () => {
    const a = await createNote(db, null, { title: 'Quadratics', style: 'plain', body: '' });
    await saveNotePage(db, a, 'h:empty', 'Empty', [emptyInk()]);
    await saveNotePage(db, a, 'h:intro', 'Intro', [written(1)]);
    await saveNotePage(db, a, 'h:intro', 'Intro', [emptyInk()]);
    expect(await writtenKeys(a)).toEqual([]);
    expect(await getNotePage(db, a, 'h:intro')).toBeNull();
    // And it comes back when written on again.
    await saveNotePage(db, a, 'h:intro', 'Intro', [written(4)]);
    expect(await writtenKeys(a)).toEqual(['h:intro']);
  });

  it('deletes a note’s pages with it, and syncs them', async () => {
    const a = await createNote(db, null, { title: 'Quadratics', style: 'plain', body: '' });
    await saveNotePage(db, a, 'h:intro', 'Intro', [written(1)]);
    await deleteNote(db, a);
    expect(await writtenKeys(a)).toEqual([]);
  });
});

describe('typing out a handwritten note', () => {
  it('makes it a typed note and keeps its handwriting with it, once', async () => {
    const folder = await createFolder(db, { parentId: null, name: 'Biology' });
    const drawing = serializeSheets([written(1), written(2)]);
    const id = await createNote(db, folder, { title: 'Leaf', style: 'handwritten', body: drawing });

    expect(await typeOutNote(db, id, '\n## Parts\n- **Stomata**\n')).toBe(true);
    expect(await getNote(db, id)).toMatchObject({ title: 'Leaf', folderId: folder, style: 'plain', body: '## Parts\n- **Stomata**' });
    expect(await listNotePages(db, id)).toEqual([{ page: ORIGINAL_HANDWRITING.page, title: 'Original handwriting', sheets: [written(1), written(2)] }]);

    // Already typed: nothing changes, and the handwriting isn't replaced by the text.
    expect(await typeOutNote(db, id, 'Again')).toBe(false);
    expect((await getNote(db, id))!.body).toBe('## Parts\n- **Stomata**');
    expect(await getNotePage(db, id, ORIGINAL_HANDWRITING.page)).toEqual([written(1), written(2)]);
  });

  it('keeps the writing of each time it was typed out', async () => {
    const id = await createNote(db, null, { title: 'Leaf', style: 'handwritten', body: serializeSheets([written(1)]) });
    expect(await typeOutNote(db, id, 'First')).toBe(true);
    // Switched back to handwriting, written again, and typed out again.
    await updateNote(db, id, { title: 'Leaf', style: 'handwritten', body: serializeSheets([written(2)]) });
    expect(await typeOutNote(db, id, 'Second')).toBe(true);

    expect(await listNotePages(db, id)).toEqual([
      { page: 'hw:original', title: 'Original handwriting', sheets: [written(1)] },
      { page: 'hw:original-2', title: 'Original handwriting (2)', sheets: [written(2)] },
    ]);
  });

  it('keeps the same writing once when typing it out was undone and done again', async () => {
    const id = await createNote(db, null, { title: 'Leaf', style: 'handwritten', body: serializeSheets([written(1)]) });
    await typeOutNote(db, id, 'First');
    await updateNote(db, id, { title: 'Leaf', style: 'handwritten', body: serializeSheets([written(1)]) });

    expect(await typeOutNote(db, id, 'Again')).toBe(true);
    expect((await getNote(db, id))!.body).toBe('Again');
    expect(await listNotePages(db, id)).toEqual([{ page: 'hw:original', title: 'Original handwriting', sheets: [written(1)] }]);
  });

  it('has no page to keep when nothing was written, and leaves the kept one as it is', async () => {
    const id = await createNote(db, null, { title: 'Leaf', style: 'handwritten', body: serializeSheets([written(1)]) });
    await typeOutNote(db, id, 'First');
    await updateNote(db, id, { title: 'Leaf', style: 'handwritten', body: serializeSheets([emptyInk()]) });

    expect(await typeOutNote(db, id, 'Typed')).toBe(true);
    expect((await getNote(db, id))!.body).toBe('Typed');
    expect(await listNotePages(db, id)).toEqual([{ page: 'hw:original', title: 'Original handwriting', sheets: [written(1)] }]);
  });

  it('leaves a deleted note alone', async () => {
    const id = await createNote(db, null, { title: 'Gone', style: 'handwritten', body: serializeSheets([written(1)]) });
    await deleteNote(db, id);
    expect(await typeOutNote(db, id, 'Text')).toBe(false);
    expect(await listNotePages(db, id)).toEqual([]);
  });
});

describe('more than one page for a heading', () => {
  it('keeps every page, in order', async () => {
    const a = await createNote(db, null, { title: 'Quadratics', style: 'plain', body: '' });
    await saveNotePage(db, a, 'q:q1', 'Q1.', [written(1), emptyInk(), written(3)]);
    expect(await getNotePage(db, a, 'q:q1')).toEqual([written(1), emptyInk(), written(3)]);
    expect(await writtenKeys(a)).toEqual(['q:q1']);
  });
});

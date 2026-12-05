import type { SQLiteDatabase } from 'expo-sqlite';

import { createFolder, getFolderPath, listFolders } from '@/data/folders';
import { exportNotes, freeName, importNotes, noteForPage, type SaveFile } from '@/data/note-export';
import { listNotePages, saveNotePage } from '@/data/note-pages';
import { createNoteTab, listNoteTabs } from '@/data/note-tabs';
import { addNoteAttachment, createNote, getNote, listNoteAttachments, listNotes } from '@/data/notes';
import { createTag, listTagsForNotes, listTags, setNoteTags } from '@/data/tags';
import { emptyInk, type Ink } from '@/lib/ink';
import { readNotesFile, serializeNotesFile } from '@/lib/studyme-file';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const written: Ink = { ...emptyInk(), strokes: [{ c: '#1f2933', w: 5, p: [10, 10, 200, 200] }] };
const quizBody = JSON.stringify({
  questions: [{ id: 'q1', type: 'mcq', question: 'Smallest unit of life?', options: ['Cell', 'Atom'], answer: 0, explanation: '' }],
  quizzes: true,
  memories: false,
});

/** Biology › Cells with a note in it (tabs, a picture shown in its text, handwriting, a tag), and a note on its own. */
async function notes() {
  const biology = await createFolder(db, { parentId: null, name: 'Biology' });
  const cells = await createFolder(db, { parentId: biology, name: 'Cells' });
  const cellNote = await createNote(db, cells, { title: 'The cell', style: 'plain', body: '', createdBy: 'Claude' });
  const picture = await addNoteAttachment(db, cellNote, { kind: 'image', uri: 'file:///cell.png', name: 'cell.png', mimeType: 'image/png' });
  await db.runAsync('UPDATE notes SET body = ? WHERE id = ?', `# The cell\nLook:\n:::image ${picture}\nDone.`, cellNote);
  await createNoteTab(db, cellNote, { kind: 'key_points', title: 'Key points', body: '- Small', createdBy: 'Claude' });
  await createNoteTab(db, cellNote, { kind: 'qa', title: 'Questions & answers', body: 'Q: What is it?\nA: The unit of life.' });
  await createNoteTab(db, cellNote, { kind: 'quiz', title: 'Quiz', body: quizBody });
  await saveNotePage(db, cellNote, 'h:the-cell', 'The cell', [written]);
  await setNoteTags(db, cellNote, [await createTag(db, { name: 'Exam', color: 'red' })]);
  const loose = await createNote(db, null, { title: 'Loose note', style: 'cornell', rows: [{ cue: 'Cue', notes: 'Notes' }], summary: 'Sum' });
  return { biology, cells, cellNote, picture, loose };
}

const readFile = async () => 'QUJD';
const saved: string[] = [];
const saveFile: SaveFile = async (file) => {
  saved.push(file.name);
  return `file:///kept/${file.id}`;
};

describe('exporting notes', () => {
  it('takes folders with everything inside, and notes, with their tabs, files, handwriting and tags', async () => {
    const { biology, cells, cellNote, picture, loose } = await notes();
    const { file, skippedFiles } = await exportNotes(db, { folderIds: [biology], noteIds: [loose, cellNote] }, readFile);
    expect(skippedFiles).toBe(0);
    expect(file.folders).toEqual([
      { id: biology, parent: null, name: 'Biology' },
      { id: cells, parent: biology, name: 'Cells' },
    ]);
    // Each note once, in its folder; a note picked on its own goes to the top.
    expect(file.notes.map((n) => [n.title, n.folder])).toEqual([
      ['The cell', cells],
      ['Loose note', null],
    ]);
    const [cell, other] = file.notes;
    expect(cell.tabs.map((t) => [t.kind, t.title, t.createdBy])).toEqual([
      ['key_points', 'Key points', 'Claude'],
      ['qa', 'Questions & answers', null],
      ['quiz', 'Quiz', null],
    ]);
    expect(cell.files).toEqual([
      expect.objectContaining({ id: picture, kind: 'image', name: 'cell.png', mimeType: 'image/png', data: 'QUJD' }),
    ]);
    expect(cell.pages).toHaveLength(1);
    expect(cell.tags).toEqual([{ name: 'Exam', color: 'red' }]);
    expect(other.rows).toEqual([{ cue: 'Cue', notes: 'Notes' }]);
    // The file reads back as it was written.
    expect(readNotesFile(serializeNotesFile(file)).notes).toHaveLength(2);
  });

  it('leaves out files that are too big or can’t be read, and counts them', async () => {
    const { cellNote } = await notes();
    expect((await exportNotes(db, { folderIds: [], noteIds: [cellNote] }, readFile, 2)).skippedFiles).toBe(1);
    const failing = await exportNotes(db, { folderIds: [], noteIds: [cellNote] }, () => Promise.reject(new Error('gone')));
    expect(failing.skippedFiles).toBe(1);
    expect(failing.file.notes[0].files).toEqual([]);
  });
});

describe('importing notes', () => {
  it('brings everything back as new notes, its pictures pointed at their copies', async () => {
    const { biology, cellNote, picture } = await notes();
    const { file } = await exportNotes(db, { folderIds: [biology], noteIds: [] }, readFile);
    const into = await createFolder(db, { parentId: null, name: 'From a friend' });

    const result = await importNotes(db, readNotesFile(serializeNotesFile(file)), into, saveFile);
    expect(result.skippedFiles).toBe(0);
    expect(result.folderIds).toHaveLength(1);
    expect((await listFolders(db, into)).map((f) => f.name)).toEqual(['Biology']);
    const [copyId] = result.noteIds;
    expect(copyId).not.toBe(cellNote);
    expect((await getFolderPath(db, (await getNote(db, copyId))!.folderId)).map((f) => f.name)).toEqual(['From a friend', 'Biology', 'Cells']);

    const copy = (await getNote(db, copyId))!;
    const [copyPicture] = await listNoteAttachments(db, copyId);
    expect(copyPicture).toMatchObject({ kind: 'image', uri: `file:///kept/${copyPicture.id}`, name: 'cell.png', remoteKey: null });
    expect(copy.body).toContain(`:::image ${copyPicture.id}`);
    expect(copy.body).not.toContain(picture);
    expect(copy.createdBy).toBe('Claude');
    expect((await listNoteTabs(db, copyId)).map((t) => [t.kind, t.title, t.body])).toEqual([
      ['key_points', 'Key points', '- Small'],
      ['qa', 'Questions & answers', 'Q: What is it?\nA: The unit of life.'],
      ['quiz', 'Quiz', quizBody],
    ]);
    expect(await listNotePages(db, copyId)).toEqual([{ page: 'h:the-cell', title: 'The cell', sheets: [written] }]);
    // Its tag is the one already here, not a second "Exam".
    expect((await listTagsForNotes(db, [copyId])).get(copyId)?.map((t) => t.name)).toEqual(['Exam']);
    expect((await listTags(db)).filter((t) => t.name === 'Exam')).toHaveLength(1);
  });

  it('numbers names already used, and counts files it couldn’t keep', async () => {
    const { loose, cellNote } = await notes();
    const { file } = await exportNotes(db, { folderIds: [], noteIds: [loose] }, readFile);
    const first = await importNotes(db, file, null, saveFile);
    const second = await importNotes(db, file, null, async () => '');
    const titles = (await listNotes(db, null)).map((n) => n.title).sort();
    expect(titles).toEqual(['Loose note', 'Loose note (2)', 'Loose note (3)']);
    expect(first.noteIds).toHaveLength(1);
    expect(second.skippedFiles).toBe(0); // it had no files

    const withPicture = await exportNotes(db, { folderIds: [], noteIds: [cellNote] }, readFile);
    expect((await importNotes(db, withPicture.file, null, async () => '')).skippedFiles).toBe(1);
  });

  it('names a taken folder name with a number', () => {
    expect(freeName('Physics', ['physics', 'Physics (2)'])).toBe('Physics (3)');
    expect(freeName('Maths', ['Physics'])).toBe('Maths');
  });
});

describe('a note ready for a page', () => {
  it('has its tabs read, its pictures loaded, its folders, tags and handwriting', async () => {
    const { cellNote, picture } = await notes();
    const page = (await noteForPage(db, cellNote, { loadImage: async () => 'data:image/png;base64,QUJD' }))!;
    expect(page).toMatchObject({ title: 'The cell', style: 'plain', createdBy: 'Claude', path: ['Biology', 'Cells'], tags: ['Exam'] });
    expect(page.images).toEqual([expect.objectContaining({ id: picture, src: 'data:image/png;base64,QUJD' })]);
    expect(page.tabs[1]).toEqual({ kind: 'qa', title: 'Questions & answers', questions: [{ question: 'What is it?', answer: 'The unit of life.' }] });
    expect(page.tabs[2]).toMatchObject({ kind: 'quiz', questions: [expect.objectContaining({ type: 'mcq', answer: 0 })] });
    expect(page.handwriting).toEqual([{ title: 'The cell', sheets: [expect.stringMatching(/^data:image\/svg\+xml;base64,/)] }]);
    expect((await noteForPage(db, cellNote, { handwriting: false }))!.handwriting).toEqual([]);
    expect(await noteForPage(db, 'missing')).toBeNull();
  });
});

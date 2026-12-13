import { renderHook } from '@testing-library/react-native';
import type { SQLiteDatabase } from 'expo-sqlite';

import { typeOutNote } from '@/data/note-pages';
import { createNoteTab, getNoteTab, updateNoteTab } from '@/data/note-tabs';
import { createNote, getNote, renameNote, updateNote } from '@/data/notes';
import { emptyInk, serializeSheets } from '@/lib/ink';
import { changeWithUndo, checkEdits, deleteImageFromNote, forgetEdits, stepEdit, useEdits, type EditTarget } from '@/services/ai-edits';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
let id: string;
let target: EditTarget;

beforeEach(async () => {
  db = await createTestDb();
  id = await createNote(db, null, { title: 'Plants', style: 'plain', body: 'Plants make glucose.' });
  target = { noteId: id, tabId: null };
});

const body = async () => (await getNote(db, id))!.body;
const saveBody = (text: string) => updateNote(db, id, { title: 'Plants', style: 'plain', body: text });
const byAi = (text: string) => changeWithUndo(db, target, 'ai', () => saveBody(text));
const byStudent = (text: string) => changeWithUndo(db, target, 'student', () => saveBody(text));
const buttons = async (of = target) => (await renderHook(() => useEdits(of))).result.current;

describe('undo and redo for what AI changed', () => {
  it('goes back and forward through the changes', async () => {
    expect(await buttons()).toBeNull();
    await byAi('Plants make sugar.');
    await byAi('Plants make food.');
    expect(await buttons()).toEqual({ canUndo: true, canRedo: false });

    expect(await stepEdit(db, target, 'undo')).toBe('done');
    expect(await body()).toBe('Plants make sugar.');
    expect(await buttons()).toEqual({ canUndo: true, canRedo: true });
    expect(await stepEdit(db, target, 'undo')).toBe('done');
    expect(await body()).toBe('Plants make glucose.');
    expect(await buttons()).toEqual({ canUndo: false, canRedo: true });
    expect(await stepEdit(db, target, 'undo')).toBe('nothing');

    await stepEdit(db, target, 'redo');
    expect(await body()).toBe('Plants make sugar.');
    // A new change takes the place of the one undone.
    await byAi('Plants grow.');
    expect(await buttons()).toEqual({ canUndo: true, canRedo: false });
    await stepEdit(db, target, 'undo');
    expect(await body()).toBe('Plants make sugar.');
  });

  it('undoes quick taps one after the other', async () => {
    await byAi('Two');
    await byAi('Three');
    const taps = [stepEdit(db, target, 'undo'), stepEdit(db, target, 'undo'), stepEdit(db, target, 'undo')];
    expect(await Promise.all(taps)).toEqual(['done', 'done', 'nothing']);
    expect(await body()).toBe('Plants make glucose.');
  });

  it('keeps the student’s own changes as steps once AI has changed something, not before', async () => {
    await byStudent('==Plants== make glucose.');
    expect(await buttons()).toBeNull();
    await byAi('==Plants== make sugar.');
    await byStudent('==Plants== make ==sugar==.');

    await stepEdit(db, target, 'undo');
    expect(await body()).toBe('==Plants== make sugar.');
    await stepEdit(db, target, 'undo');
    expect(await body()).toBe('==Plants== make glucose.');
    expect(await buttons()).toEqual({ canUndo: false, canRedo: true });
  });

  it('never takes back text written somewhere else since', async () => {
    await byAi('Plants make sugar.');
    await saveBody('Plants make sugar. I added this in the editor.');
    expect(await stepEdit(db, target, 'undo')).toBe('changed');
    expect(await body()).toBe('Plants make sugar. I added this in the editor.');
    expect(await buttons()).toBeNull();

    // Also when the note is opened again, so the buttons go.
    await byAi('Plants grow.');
    await checkEdits(db, id);
    expect(await buttons()).toEqual({ canUndo: true, canRedo: false });
    await saveBody('Edited on another device.');
    await checkEdits(db, id);
    expect(await buttons()).toBeNull();
  });

  it('keeps a new title, and stops when told to', async () => {
    await byAi('Plants make sugar.');
    await renameNote(db, id, 'Photosynthesis');
    expect(await stepEdit(db, target, 'undo')).toBe('done');
    expect(await getNote(db, id)).toMatchObject({ title: 'Photosynthesis', body: 'Plants make glucose.' });
    forgetEdits(target);
    expect(await buttons()).toBeNull();
    expect(await stepEdit(db, target, 'redo')).toBe('nothing');
  });

  it('has nothing to undo after a change that failed', async () => {
    await expect(changeWithUndo(db, target, 'ai', () => Promise.reject(new Error('Disk full')))).rejects.toThrow('Disk full');
    expect(await buttons()).toBeNull();
    await byAi('Still works.');
    expect(await buttons()).toEqual({ canUndo: true, canRedo: false });
  });

  it('brings back a Cornell note’s cues, notes and summary', async () => {
    const rows = [{ cue: 'Light', notes: 'Needed for glucose' }];
    const cornell = await createNote(db, null, { title: 'Plants', style: 'cornell', rows, summary: 'Light in, sugar out.' });
    const of: EditTarget = { noteId: cornell, tabId: null };
    await changeWithUndo(db, of, 'ai', () =>
      updateNote(db, cornell, { title: 'Plants', style: 'cornell', rows: [{ cue: 'Light', notes: 'Needed' }], summary: 'Short.' }),
    );
    await stepEdit(db, of, 'undo');
    expect(await getNote(db, cornell)).toMatchObject({ rows, summary: 'Light in, sugar out.' });
  });

  it('undoes a tab’s change apart from the note’s', async () => {
    const tabId = (await createNoteTab(db, id, { kind: 'key_points', title: 'Key points', body: '- Light' }))!;
    const tab: EditTarget = { noteId: id, tabId };
    await byAi('Plants make sugar.');
    await changeWithUndo(db, tab, 'ai', () => updateNoteTab(db, tabId, { body: '- Light\n- Water' }));
    await stepEdit(db, tab, 'undo');
    expect((await getNoteTab(db, tabId))!.body).toBe('- Light');
    expect(await body()).toBe('Plants make sugar.');
    expect(await buttons()).toEqual({ canUndo: true, canRedo: false });
  });

  it('turns a typed-out note back into handwriting, and typed again', async () => {
    const sheets = [{ ...emptyInk(), strokes: [{ c: '#1f2933', w: 3, p: [100, 200, 300, 210] }] }];
    const drawn = await createNote(db, null, { title: 'Leaf', style: 'handwritten', body: serializeSheets(sheets) });
    const of: EditTarget = { noteId: drawn, tabId: null };
    expect(await changeWithUndo(db, of, 'ai', () => typeOutNote(db, drawn, 'Leaves are green.'))).toBe(true);
    await stepEdit(db, of, 'undo');
    expect(await getNote(db, drawn)).toMatchObject({ style: 'handwritten', body: serializeSheets(sheets) });
    await stepEdit(db, of, 'redo');
    expect(await getNote(db, drawn)).toMatchObject({ style: 'plain', body: 'Leaves are green.' });
  });

  it('never brings back the line of an image deleted since', async () => {
    await saveBody('Before\n:::image img-1\nAfter');
    await byAi('Simpler\n:::image img-1\nAfter');
    await deleteImageFromNote(db, id, { id: 'img-1', remoteKey: null });
    expect(await body()).toBe('Simpler\nAfter');
    expect(await stepEdit(db, target, 'undo')).toBe('done');
    expect(await body()).toBe('Before\nAfter');
  });
});

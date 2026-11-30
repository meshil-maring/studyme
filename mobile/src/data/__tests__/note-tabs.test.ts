import type { SQLiteDatabase } from 'expo-sqlite';

import { createNoteTab, deleteNoteTab, listNoteTabs, updateNoteTab } from '@/data/note-tabs';
import { createNote, deleteNote } from '@/data/notes';
import { formatQuestions, parseQuestions } from '@/lib/note-tabs';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const titles = async (noteId: string) => (await listNoteTabs(db, noteId)).map((t) => t.title);

describe('note tabs', () => {
  it('adds tabs in order, edits, deletes, and goes with its note', async () => {
    const note = await createNote(db, null, { title: 'SIMD', style: 'plain', body: 'x' });
    const key = await createNoteTab(db, note, { kind: 'key_points', title: 'Key points', body: '- One' });
    const qa = await createNoteTab(db, note, { kind: 'qa', title: 'Q&A', body: 'Q: A?\nA: B.' });
    expect(await titles(note)).toEqual(['Key points', 'Q&A']);
    expect((await listNoteTabs(db, note))[1]).toMatchObject({ kind: 'qa', body: 'Q: A?\nA: B.', createdBy: null, position: 1 });

    await updateNoteTab(db, qa!, { title: 'Quiz', body: 'Q: C?\nA: D.' });
    await updateNoteTab(db, key!, { title: '  ' });
    expect(await titles(note)).toEqual(['Key points', 'Quiz']);

    await deleteNoteTab(db, key!);
    expect(await titles(note)).toEqual(['Quiz']);

    await deleteNote(db, note);
    expect(await listNoteTabs(db, note)).toEqual([]);
  });

  it('stops at ten tabs', async () => {
    const note = await createNote(db, null, { title: 'T', style: 'plain', body: 'x' });
    for (let i = 0; i < 10; i++) expect(await createNoteTab(db, note, { kind: 'custom', title: `T${i}`, body: '' })).not.toBeNull();
    expect(await createNoteTab(db, note, { kind: 'custom', title: 'One more', body: '' })).toBeNull();
  });
});

describe('questions and answers as text', () => {
  it('reads back what it writes, answers over several lines, leaving out empty pairs', () => {
    const items = [
      { question: 'One?', answer: 'First\n- second' },
      { question: 'Two?', answer: '' },
    ];
    const text = formatQuestions([...items, { question: ' ', answer: ' ' }]);
    expect(text).toBe('Q: One?\nA: First\n- second\n\nQ: Two?\nA: ');
    expect(parseQuestions(text)).toEqual(items);
  });

  it('reads questions written by hand', () => {
    expect(parseQuestions('Q: What is\nSIMD?\nA: Single\ninstruction\nQ: Next?')).toEqual([
      { question: 'What is SIMD?', answer: 'Single\ninstruction' },
      { question: 'Next?', answer: '' },
    ]);
  });
});

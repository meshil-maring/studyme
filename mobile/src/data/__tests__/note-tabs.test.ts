import type { SQLiteDatabase } from 'expo-sqlite';

import { createNoteTab, deleteNoteTab, listNoteTabs, updateNoteTab } from '@/data/note-tabs';
import { createNote, deleteNote } from '@/data/notes';
import { formatQuestions, parseQuestions } from '@/lib/note-tabs';
import type { QuizQuestion } from '@/lib/quiz';
import { formatTabQuiz, parseTabQuiz } from '@/lib/tab-quiz';
import { setKnownFeatures } from '@/services/feature-locks';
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

describe('quiz tabs and Memories (services/feature-locks.ts)', () => {
  const QUESTIONS: QuizQuestion[] = [{ id: 'a', type: 'true_false', question: 'The heart pumps blood.', answer: true, explanation: '' }];
  const quiz = (inMemories: boolean) => formatTabQuiz({ questions: QUESTIONS, inQuizzes: true, inMemories });
  const memoriesOf = async (id: string) => parseTabQuiz((await listNoteTabs(db, note)).find((t) => t.id === id)!.body).inMemories;
  const withoutMemories = () => setKnownFeatures({ features: ['learning_paths'], plans: null });
  let note: string;
  beforeEach(async () => {
    note = await createNote(db, null, { title: 'The heart', style: 'plain', body: 'x' });
  });
  afterEach(() => setKnownFeatures(null));

  it('saves a new quiz out of Memories on a plan without it, whoever made it', async () => {
    withoutMemories();
    const id = (await createNoteTab(db, note, { kind: 'quiz', title: 'Quiz', body: quiz(true), createdBy: 'StudyMe AI' }))!;
    expect(await memoriesOf(id)).toBe(false);
    expect(parseTabQuiz((await listNoteTabs(db, note))[0].body)).toMatchObject({ inQuizzes: true, questions: [expect.objectContaining({ id: 'a' })] });
    // A quiz's text without the switch counts as in Memories: kept out too.
    const plain = (await createNoteTab(db, note, { kind: 'quiz', title: 'Old', body: JSON.stringify({ questions: QUESTIONS }) }))!;
    expect(await memoriesOf(plain)).toBe(false);
    // Other kinds of tab are saved as they are.
    const key = (await createNoteTab(db, note, { kind: 'key_points', title: 'Key points', body: '- One' }))!;
    expect((await listNoteTabs(db, note)).find((t) => t.id === key)!.body).toBe('- One');
  });

  it("doesn't put a quiz into Memories on a plan without it, but leaves one that is in there", async () => {
    const inside = (await createNoteTab(db, note, { kind: 'quiz', title: 'In', body: quiz(true) }))!;
    const outside = (await createNoteTab(db, note, { kind: 'quiz', title: 'Out', body: quiz(false) }))!;
    withoutMemories();

    await updateNoteTab(db, outside, { body: quiz(true) });
    expect(await memoriesOf(outside)).toBe(false);
    await updateNoteTab(db, inside, { body: quiz(true) });
    expect(await memoriesOf(inside)).toBe(true);
    await updateNoteTab(db, inside, { body: quiz(false) });
    expect(await memoriesOf(inside)).toBe(false);
    await updateNoteTab(db, inside, { body: quiz(true) });
    expect(await memoriesOf(inside)).toBe(false);
  });

  it('changes nothing on a plan with Memories, or while the plan is not known', async () => {
    for (const known of [{ features: ['memories'], plans: null }, null]) {
      setKnownFeatures(known);
      const id = (await createNoteTab(db, note, { kind: 'quiz', title: 'Quiz', body: quiz(false) }))!;
      await updateNoteTab(db, id, { body: quiz(true) });
      expect(await memoriesOf(id)).toBe(true);
      const made = (await createNoteTab(db, note, { kind: 'quiz', title: 'Quiz', body: quiz(true) }))!;
      expect(await memoriesOf(made)).toBe(true);
    }
  });
});

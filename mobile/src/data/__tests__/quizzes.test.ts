import type { SQLiteDatabase } from 'expo-sqlite';

import { createQuiz, deleteQuiz, getQuiz, listAllAttempts, listAttempts, listQuizzes, saveAttempt } from '@/data/quizzes';
import type { QuizQuestion } from '@/lib/quiz';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const QUESTIONS: QuizQuestion[] = [
  { id: 'q1', type: 'true_false', question: 'A?', answer: true, explanation: '' },
  { id: 'q2', type: 'true_false', question: 'B?', answer: false, explanation: '' },
];

const make = () =>
  createQuiz(db, { title: 'Speedup quiz', source: { kind: 'note', id: 'n1', title: 'Speedup' }, difficulty: 'hard', questions: QUESTIONS, createdBy: 'AI' });

const answer = (quizId: string, marks: ('correct' | 'wrong')[], mode: 'all' | 'wrong' = 'all') =>
  saveAttempt(db, {
    quizId,
    mode,
    responses: marks.map((mark, i) => ({ questionId: `q${i + 1}`, given: true, mark })),
    score: marks.filter((m) => m === 'correct').length,
    total: marks.length,
    startedAt: new Date().toISOString(),
  });

describe('quizzes', () => {
  it('saves a quiz with its questions and source', async () => {
    const id = await make();
    expect(await getQuiz(db, id)).toMatchObject({
      title: 'Speedup quiz',
      source: { kind: 'note', id: 'n1', title: 'Speedup' },
      difficulty: 'hard',
      questions: QUESTIONS,
      createdBy: 'AI',
    });
  });

  it('reads questions saved with LaTeX commands JSON read as escapes, mended', async () => {
    // What an AI app's JSON made of "\bar" and "\frac": a backspace and a form feed.
    const question = JSON.parse(String.raw`{"id": "q1", "type": "mcq", "question": "Mean of $\bar{x}$?", "options": ["$\frac{n}{2}$", "1"], "answer": 0, "explanation": ""}`) as QuizQuestion;
    const id = await createQuiz(db, { title: 'Q', source: { kind: 'note', id: 'n1', title: 'N' }, difficulty: 'easy', questions: [question] });
    expect((await getQuiz(db, id))?.questions[0]).toMatchObject({ question: String.raw`Mean of $\bar{x}$?`, options: [String.raw`$\frac{n}{2}$`, '1'] });
  });

  it('lists quizzes with the last and best score of full attempts', async () => {
    const id = await make();
    expect((await listQuizzes(db))[0]).toMatchObject({ attempts: 0, best: null, last: null });
    await answer(id, ['correct', 'wrong']);
    await new Promise((r) => setTimeout(r, 5));
    await answer(id, ['correct', 'correct']);
    await new Promise((r) => setTimeout(r, 5));
    // A retry of missed questions doesn't count as a score.
    await answer(id, ['wrong'], 'wrong');
    expect((await listQuizzes(db))[0]).toMatchObject({ attempts: 3, best: 100, last: 100 });
    expect((await listAttempts(db, id)).map((a) => a.mode)).toEqual(['wrong', 'all', 'all']);
  });

  it('deletes a quiz with its attempts, and queues both for sync', async () => {
    const id = await make();
    await answer(id, ['correct', 'correct']);
    const queued = await db.getAllAsync<{ table_name: string }>("SELECT table_name FROM sync_outbox WHERE table_name LIKE 'quiz%' ORDER BY table_name");
    expect(queued.map((r) => r.table_name)).toEqual(['quiz_attempts', 'quizzes']);

    await deleteQuiz(db, id);
    expect(await getQuiz(db, id)).toBeNull();
    expect(await listQuizzes(db)).toEqual([]);
    expect(await listAttempts(db, id)).toEqual([]);
    expect(await listAllAttempts(db)).toEqual([]);
  });

  it('reads a broken row safely', async () => {
    const id = await make();
    await db.runAsync("UPDATE quizzes SET questions = '{x', source = 'nope', difficulty = 'odd' WHERE id = ?", id);
    expect(await getQuiz(db, id)).toMatchObject({ questions: [], source: null, difficulty: 'medium' });
  });
});

import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import { percentOf, type AttemptMode, type Difficulty, type QuizAttempt, type QuizQuestion, type QuizResponse, type QuizSource } from '@/lib/quiz';

// Quizzes and attempts (tables quizzes and quiz_attempts, db.ts v22), on the device and synced.

export type Quiz = {
  id: string;
  title: string;
  source: QuizSource | null;
  difficulty: Difficulty;
  questions: QuizQuestion[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

/** A quiz with how the student has done on it. */
export type QuizSummary = Quiz & {
  attempts: number;
  /** Percent, of full attempts only (a retry of wrong answers isn't a fair score); null if none. */
  best: number | null;
  last: number | null;
  lastAt: string | null;
};

type QuizRow = {
  id: string;
  title: string;
  source: string;
  difficulty: string;
  questions: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

type AttemptRow = {
  id: string;
  quiz_id: string;
  mode: string;
  responses: string;
  score: number;
  total: number;
  started_at: string;
  finished_at: string;
};

function parse<T>(text: string, fallback: T): T {
  try {
    return (JSON.parse(text) as T) ?? fallback;
  } catch {
    return fallback;
  }
}

function toQuiz(row: QuizRow): Quiz {
  const source = parse<QuizSource | null>(row.source, null);
  const questions = parse<unknown>(row.questions, []);
  return {
    id: row.id,
    title: row.title,
    source: source && typeof source === 'object' && 'kind' in source ? source : null,
    difficulty: row.difficulty === 'easy' || row.difficulty === 'hard' ? row.difficulty : 'medium',
    questions: Array.isArray(questions) ? (questions as QuizQuestion[]) : [],
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toAttempt(row: AttemptRow): QuizAttempt {
  const responses = parse<unknown>(row.responses, []);
  return {
    id: row.id,
    quizId: row.quiz_id,
    mode: row.mode === 'wrong' ? 'wrong' : 'all',
    responses: Array.isArray(responses) ? (responses as QuizResponse[]) : [],
    score: row.score,
    total: row.total,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export async function createQuiz(
  db: SQLiteDatabase,
  input: { title: string; source: QuizSource; difficulty: Difficulty; questions: QuizQuestion[]; createdBy?: string | null },
): Promise<string> {
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO quizzes (id, title, source, difficulty, questions, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.title.trim().slice(0, 200) || 'Quiz',
    JSON.stringify(input.source),
    input.difficulty,
    JSON.stringify(input.questions),
    input.createdBy ?? null,
    now,
    now,
  );
  return id;
}

export async function getQuiz(db: SQLiteDatabase, id: string): Promise<Quiz | null> {
  const row = await db.getFirstAsync<QuizRow>('SELECT * FROM quizzes WHERE id = ? AND deleted_at IS NULL', id);
  return row ? toQuiz(row) : null;
}

/** All quizzes with their scores, most recently made or taken first. */
export async function listQuizzes(db: SQLiteDatabase): Promise<QuizSummary[]> {
  const [rows, attempts] = await Promise.all([
    db.getAllAsync<QuizRow>('SELECT * FROM quizzes WHERE deleted_at IS NULL'),
    listAllAttempts(db),
  ]);
  const byQuiz = new Map<string, QuizAttempt[]>();
  for (const a of attempts) byQuiz.set(a.quizId, [...(byQuiz.get(a.quizId) ?? []), a]);
  return rows
    .map(toQuiz)
    .map((quiz) => {
      const taken = byQuiz.get(quiz.id) ?? [];
      const full = taken.filter((a) => a.mode === 'all');
      const lastFull = full[0] ?? null;
      return {
        ...quiz,
        attempts: taken.length,
        best: full.length ? Math.max(...full.map(percentOf)) : null,
        last: lastFull ? percentOf(lastFull) : null,
        lastAt: taken[0]?.finishedAt ?? null,
      };
    })
    .sort((a, b) => (b.lastAt ?? b.createdAt).localeCompare(a.lastAt ?? a.createdAt));
}

/** Deletes a quiz; its attempts go with it (trigger, db.ts v22). */
export async function deleteQuiz(db: SQLiteDatabase, id: string): Promise<void> {
  const now = new Date().toISOString();
  await db.runAsync('UPDATE quizzes SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, id);
}

export async function saveAttempt(
  db: SQLiteDatabase,
  input: { quizId: string; mode: AttemptMode; responses: QuizResponse[]; score: number; total: number; startedAt: string },
): Promise<string> {
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO quiz_attempts (id, quiz_id, mode, responses, score, total, started_at, finished_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    input.quizId,
    input.mode,
    JSON.stringify(input.responses),
    input.score,
    input.total,
    input.startedAt,
    now,
    now,
    now,
  );
  return id;
}

/** A quiz's attempts, newest first. */
export async function listAttempts(db: SQLiteDatabase, quizId: string): Promise<QuizAttempt[]> {
  const rows = await db.getAllAsync<AttemptRow>(
    'SELECT * FROM quiz_attempts WHERE quiz_id = ? AND deleted_at IS NULL ORDER BY finished_at DESC',
    quizId,
  );
  return rows.map(toAttempt);
}

/** Every attempt at every quiz still kept, newest first (for statistics). */
export async function listAllAttempts(db: SQLiteDatabase): Promise<QuizAttempt[]> {
  const rows = await db.getAllAsync<AttemptRow>(
    `SELECT a.* FROM quiz_attempts a JOIN quizzes q ON q.id = a.quiz_id
      WHERE a.deleted_at IS NULL AND q.deleted_at IS NULL ORDER BY a.finished_at DESC`,
  );
  return rows.map(toAttempt);
}

/** Every quiz and attempt, for the statistics (lib/quiz-stats.ts). */
export async function loadQuizData(db: SQLiteDatabase): Promise<{ quizzes: Quiz[]; attempts: QuizAttempt[] }> {
  const [rows, attempts] = await Promise.all([
    db.getAllAsync<QuizRow>('SELECT * FROM quizzes WHERE deleted_at IS NULL ORDER BY created_at'),
    listAllAttempts(db),
  ]);
  return { quizzes: rows.map(toQuiz), attempts };
}

// Memories (lib/memories.ts): the questions come from notes' Quiz tabs, and each answer is a study
// event of type 'memory' (card_id holds the question's key, note_id its note), so it syncs like
// the rest of the study history. Statistics for flashcards only read 'review' events.
import type { SQLiteDatabase } from 'expo-sqlite';

import { newEventId } from '@/data/events';
import type { Rating } from '@/data/types';
import { dayKey } from '@/lib/dates';
import { memoryKey, memoryPlan, type MemoryItem, type MemoryPlan, type MemoryReview } from '@/lib/memories';
import { parseTabQuiz } from '@/lib/tab-quiz';

type TabRow = { id: string; note_id: string; title: string; body: string; note_title: string };

/** Every question in Memories: Quiz tabs with Memories on, on notes still kept, oldest tab first. */
export async function listMemoryItems(db: SQLiteDatabase): Promise<MemoryItem[]> {
  const rows = await db.getAllAsync<TabRow>(
    `SELECT t.id, t.note_id, t.title, t.body, n.title AS note_title
       FROM note_tabs t JOIN notes n ON n.id = t.note_id
      WHERE t.kind = 'quiz' AND t.deleted_at IS NULL AND n.deleted_at IS NULL
      ORDER BY t.created_at, t.position`,
  );
  return rows.flatMap((row) => {
    const quiz = parseTabQuiz(row.body);
    if (!quiz.inMemories) return [];
    return quiz.questions.map((question) => ({
      key: memoryKey(row.id, question.id),
      tabId: row.id,
      noteId: row.note_id,
      noteTitle: row.note_title || 'Untitled',
      tabTitle: row.title,
      question,
    }));
  });
}

/** Every answer given in Memories, oldest first. */
export async function listMemoryReviews(db: SQLiteDatabase): Promise<MemoryReview[]> {
  return db.getAllAsync<MemoryReview>(
    `SELECT card_id AS key, day, rating FROM study_events
      WHERE type = 'memory' AND card_id IS NOT NULL AND rating IN ('hard', 'ok', 'easy')
      ORDER BY occurred_at ASC, id ASC`,
  );
}

export async function saveMemoryReview(
  db: SQLiteDatabase,
  review: { key: string; noteId: string; rating: Rating },
  when: Date = new Date(),
): Promise<void> {
  await db.runAsync(
    `INSERT INTO study_events (id, type, day, hour, occurred_at, card_id, note_id, rating)
     VALUES (?, 'memory', ?, ?, ?, ?, ?, ?)`,
    newEventId(),
    dayKey(when),
    when.getHours(),
    when.toISOString(),
    review.key,
    review.noteId,
    review.rating,
  );
}

/** The questions in Memories and what to answer today. */
export async function loadMemories(db: SQLiteDatabase, now: Date = new Date()): Promise<{ items: MemoryItem[]; plan: MemoryPlan }> {
  const [items, reviews] = await Promise.all([listMemoryItems(db), listMemoryReviews(db)]);
  return { items, plan: memoryPlan(items, reviews, dayKey(now)) };
}

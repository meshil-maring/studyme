import type { SQLiteDatabase } from 'expo-sqlite';

import type { PathSession } from '@/lib/paths';

import { recordStudyTime } from './activity';
import { createDeck, getDeck } from './decks';
import { addSessionTime } from './events';
import { finishSession, getNode, getPath, updatePath } from './paths';

// Learning paths and the rest of the app: each path has a deck for its flashcards (a deck is a
// subject here), its sessions count in the study statistics and streak, and a topic's cards are
// the ones made from its lesson note.

/** The path's deck, made (named after the path) the first time it is needed. */
export async function pathDeck(db: SQLiteDatabase, pathId: string): Promise<string> {
  const path = await getPath(db, pathId);
  if (!path) throw new Error('That learning path no longer exists.');
  if (path.deckId && (await getDeck(db, path.deckId))) return path.deckId;
  const deckId = await createDeck(db, { name: path.title, description: `Flashcards for the learning path “${path.title}”` });
  await updatePath(db, pathId, { deckId });
  return deckId;
}

/**
 * A study session finished: it is marked done with the time spent, and that time counts in the
 * day's total (streak, consistency) and as a study session on the path's deck (statistics).
 */
export async function recordPathStudy(db: SQLiteDatabase, session: Pick<PathSession, 'id' | 'pathId'>, seconds: number, when: Date = new Date()): Promise<void> {
  const secs = Math.max(0, Math.round(seconds));
  await finishSession(db, session.id, secs);
  if (secs === 0) return;
  await recordStudyTime(db, secs, when);
  await addSessionTime(db, `path:${session.id}`, await pathDeck(db, session.pathId), secs, when);
}

/** The flashcards made from a topic's lesson, with the deck they are in. */
export async function topicCards(db: SQLiteDatabase, nodeId: string): Promise<{ id: string; deckId: string }[]> {
  const node = await getNode(db, nodeId);
  if (!node?.noteId) return [];
  return db.getAllAsync<{ id: string; deckId: string }>(
    `SELECT c.id, c.deck_id AS deckId FROM cards c JOIN decks d ON d.id = c.deck_id
      WHERE c.note_id = ? AND c.deleted_at IS NULL AND d.deleted_at IS NULL ORDER BY c.created_at`,
    node.noteId,
  );
}

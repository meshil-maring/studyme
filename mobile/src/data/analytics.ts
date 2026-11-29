// Reads everything the statistics are worked out from, in one go (lib/ does the working out).
import type { SQLiteDatabase } from 'expo-sqlite';

import { listActivity, type DayActivity } from '@/data/activity';
import { listGoals } from '@/data/goals';
import type { Rating } from '@/data/types';
import { dayKey } from '@/lib/dates';
import type { GoalChange } from '@/lib/goals';

export type Review = { cardId: string; deckId: string; day: string; hour: number; rating: Rating };
export type TimeSpent = {
  id: string;
  type: 'session' | 'reading';
  day: string;
  hour: number;
  startedAt: string;
  deckId: string | null;
  noteId: string | null;
  seconds: number;
};
export type CardInfo = { id: string; deckId: string; front: string; createdDay: string; deleted: boolean };
export type DeckInfo = { id: string; name: string; deleted: boolean; studySeconds: number };

export type StudyData = {
  activity: Map<string, DayActivity>;
  /** Oldest first. */
  reviews: Review[];
  /** Oldest first. */
  time: TimeSpent[];
  goals: GoalChange[];
  /** Includes deleted cards and decks, so old history can still be counted and named. */
  cards: CardInfo[];
  decks: DeckInfo[];
  /** The top-level folder each note is in ('' = none). */
  noteFolders: Map<string, string>;
};

export async function loadStudyData(db: SQLiteDatabase): Promise<StudyData> {
  const [activity, reviews, time, goals, cards, decks, notes, folders] = await Promise.all([
    listActivity(db),
    db.getAllAsync<Review>(
      `SELECT card_id AS cardId, deck_id AS deckId, day, hour, rating FROM study_events
       WHERE type = 'review' AND rating IN ('hard', 'ok', 'easy') ORDER BY occurred_at ASC, id ASC`,
    ),
    db.getAllAsync<TimeSpent>(
      `SELECT id, type, day, hour, occurred_at AS startedAt, deck_id AS deckId, note_id AS noteId, seconds
       FROM study_events WHERE type IN ('session', 'reading') ORDER BY occurred_at ASC, id ASC`,
    ),
    listGoals(db),
    db.getAllAsync<{ id: string; deck_id: string; front: string; created_at: string; deleted_at: string | null }>(
      'SELECT id, deck_id, front, created_at, deleted_at FROM cards',
    ),
    db.getAllAsync<{ id: string; name: string; deleted_at: string | null; study_seconds: number }>(
      'SELECT id, name, deleted_at, study_seconds FROM decks ORDER BY created_at ASC',
    ),
    db.getAllAsync<{ id: string; folder_id: string | null }>('SELECT id, folder_id FROM notes'),
    db.getAllAsync<{ id: string; parent_id: string | null; name: string }>('SELECT id, parent_id, name FROM folders'),
  ]);

  const folderById = new Map(folders.map((f) => [f.id, f]));
  const topFolder = (id: string | null) => {
    let folder = id ? folderById.get(id) : undefined;
    // The limit only guards against folders that somehow contain each other.
    for (let i = 0; i < 50 && folder?.parent_id && folderById.has(folder.parent_id); i += 1) {
      folder = folderById.get(folder.parent_id);
    }
    return folder?.name ?? '';
  };

  return {
    activity: new Map(activity.map((entry) => [entry.day, entry])),
    reviews,
    time,
    goals,
    cards: cards.map((c) => ({
      id: c.id,
      deckId: c.deck_id,
      front: c.front,
      createdDay: dayKey(new Date(c.created_at)),
      deleted: c.deleted_at !== null,
    })),
    decks: decks.map((d) => ({
      id: d.id,
      name: d.name,
      deleted: d.deleted_at !== null,
      studySeconds: d.study_seconds ?? 0,
    })),
    noteFolders: new Map(notes.map((n) => [n.id, topFolder(n.folder_id)])),
  };
}

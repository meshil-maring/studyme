import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import type { Deck, DeckWithCount } from './types';

type DeckRow = {
  id: string;
  name: string;
  description: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  last_studied_at: string | null;
  study_seconds: number;
  created_by?: string | null;
};

function toDeck(row: DeckRow): Deck {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    lastStudiedAt: row.last_studied_at,
    studySeconds: row.study_seconds ?? 0,
    createdBy: row.created_by ?? null,
  };
}

export async function listDecks(db: SQLiteDatabase): Promise<DeckWithCount[]> {
  const rows = await db.getAllAsync<DeckRow & { card_count: number; cards_edited_at: string | null }>(
    `SELECT d.*,
            (SELECT COUNT(*) FROM cards c WHERE c.deck_id = d.id AND c.deleted_at IS NULL) AS card_count,
            (SELECT MAX(c.updated_at) FROM cards c WHERE c.deck_id = d.id AND c.deleted_at IS NULL) AS cards_edited_at
       FROM decks d
      WHERE d.deleted_at IS NULL
      ORDER BY d.updated_at DESC`,
  );
  return rows.map((row) => ({ ...toDeck(row), cardCount: row.card_count, cardsEditedAt: row.cards_edited_at }));
}

export async function getDeck(db: SQLiteDatabase, id: string): Promise<Deck | null> {
  const row = await db.getFirstAsync<DeckRow>(
    'SELECT * FROM decks WHERE id = ? AND deleted_at IS NULL',
    id,
  );
  return row ? toDeck(row) : null;
}

export async function createDeck(
  db: SQLiteDatabase,
  input: { name: string; description?: string },
): Promise<string> {
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.runAsync(
    'INSERT INTO decks (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    id,
    input.name.trim(),
    (input.description ?? '').trim(),
    now,
    now,
  );
  return id;
}

export async function updateDeck(
  db: SQLiteDatabase,
  id: string,
  input: { name: string; description?: string },
): Promise<void> {
  await db.runAsync(
    'UPDATE decks SET name = ?, description = ?, updated_at = ? WHERE id = ?',
    input.name.trim(),
    (input.description ?? '').trim(),
    new Date().toISOString(),
    id,
  );
}

/**
 * Records that the deck was just studied. Doesn't change updated_at, so the deck
 * list order (and future sync) isn't affected by studying.
 */
/** Adds study time to a deck's total (time spent while one of its cards was on screen). */
export async function addStudyTime(db: SQLiteDatabase, id: string, seconds: number): Promise<void> {
  if (seconds <= 0) return;
  await db.runAsync('UPDATE decks SET study_seconds = study_seconds + ? WHERE id = ?', Math.round(seconds), id);
}

export async function markDeckStudied(db: SQLiteDatabase, id: string): Promise<void> {
  await db.runAsync('UPDATE decks SET last_studied_at = ? WHERE id = ?', new Date().toISOString(), id);
}

/**
 * The deck to show under "Continue Studying": the one studied most recently,
 * or else the most recently changed deck that has cards.
 */
export function pickContinueDeck(decks: DeckWithCount[]): DeckWithCount | null {
  const withCards = decks.filter((d) => d.cardCount > 0);
  const studied = withCards
    .filter((d) => d.lastStudiedAt)
    .sort((a, b) => (b.lastStudiedAt ?? '').localeCompare(a.lastStudiedAt ?? ''));
  return studied[0] ?? withCards[0] ?? null; // listDecks is already newest-first
}

/** Puts the deck in the recycle bin with all of its cards and card groups (data/trash.ts). */
export async function deleteDeck(db: SQLiteDatabase, id: string): Promise<void> {
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'UPDATE cards SET deleted_at = ?, updated_at = ? WHERE deck_id = ? AND deleted_at IS NULL',
      now,
      now,
      id,
    );
    await db.runAsync(
      'UPDATE card_groups SET deleted_at = ?, updated_at = ? WHERE deck_id = ? AND deleted_at IS NULL',
      now,
      now,
      id,
    );
    await db.runAsync('UPDATE decks SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, id);
  });
}

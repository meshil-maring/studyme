import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import type { ReadCard } from '@/lib/anki-cards';

import { createGroup, listGroups } from './card-groups';
import { copyName } from './copy';
import { createDeck, listDecks } from './decks';
import type { AttachmentKind, CardSide } from './types';

// Saving the cards of an AnkiDroid file (lib/anki-package.ts) as decks, groups and cards.

/** A card to save, and the deck and group it goes in. */
export type IncomingCard = ReadCard & { deck: string; group: string | null };

/** Keeps a picture or sound of the file on this device, for one card; null when it can't be. */
export type KeepMedia = (name: string) => Promise<{ kind: AttachmentKind; uri: string; name: string; mimeType: string } | null>;

export type AnkiImportResult = {
  /** The decks the cards are in now. */
  deckIds: string[];
  added: number;
  /** Cards left out because the deck already has the same question and answer. */
  already: number;
  /** Pictures and sounds that couldn't be brought in. */
  missingMedia: number;
};

/** Cards saved together; between batches the app can draw how far it is. */
const BATCH = 50;

/**
 * Saves the cards in the order given: into new decks by their names (`deckId` null), or all into one
 * deck, leaving out those it already has. `onProgress` is told how many are done.
 * If it fails part of the way, the cards already saved stay.
 */
export async function importAnkiCards(
  db: SQLiteDatabase,
  cards: IncomingCard[],
  { deckId, keepMedia, onProgress }: { deckId: string | null; keepMedia: KeepMedia; onProgress?: (done: number) => void },
): Promise<AnkiImportResult> {
  const result: AnkiImportResult = { deckIds: [], added: 0, already: 0, missingMedia: 0 };
  const decks = new Map<string, string>(); // the file's name for a deck -> its id here
  const groups = new Map<string, string>(); // deck id and group name -> the group's id
  const has = new Set<string>();
  const key = (card: { front: string; back: string }) => JSON.stringify([card.front, card.back]);
  const severalDecks = new Set(cards.map((card) => card.deck)).size > 1;
  const taken = deckId ? [] : (await listDecks(db)).map((deck) => deck.name);

  if (deckId) {
    result.deckIds.push(deckId);
    for (const group of await listGroups(db, deckId)) groups.set(JSON.stringify([deckId, group.name]), group.id);
    // As stored: a card is shown slightly mended (data/cards.ts), which would hide that it is the same.
    const rows = await db.getAllAsync<{ front: string; back: string }>('SELECT front, back FROM cards WHERE deck_id = ? AND deleted_at IS NULL', deckId);
    for (const row of rows) has.add(key(row));
  }

  async function deckFor(name: string): Promise<string> {
    if (deckId) return deckId;
    let id = decks.get(name);
    if (!id) {
      const free = copyName(name, taken);
      taken.push(free);
      id = await createDeck(db, { name: free });
      decks.set(name, id);
      result.deckIds.push(id);
    }
    return id;
  }

  async function groupFor(deck: string, name: string | null): Promise<string | null> {
    if (!name) return null;
    const at = JSON.stringify([deck, name]);
    let id = groups.get(at);
    if (!id) groups.set(at, (id = await createGroup(db, deck, name)));
    return id;
  }

  // A millisecond apart, so they stay in order; ending now, so none is made in the future.
  const start = Date.now() - cards.length;
  for (let from = 0; from < cards.length; from += BATCH) {
    const rows: { card: IncomingCard; id: string; deck: string; group: string | null; at: string; files: (NonNullable<Awaited<ReturnType<KeepMedia>>> & { side: CardSide })[] }[] = [];
    for (const [i, card] of cards.slice(from, from + BATCH).entries()) {
      if (deckId) {
        if (has.has(key(card))) {
          result.already++;
          continue;
        }
        has.add(key(card));
      }
      const deck = await deckFor(card.deck);
      // Several of the file's decks in one deck here: each is a group of it.
      const group = await groupFor(deck, deckId && severalDecks ? [card.deck, card.group].filter(Boolean).join(' › ') : card.group);
      const files = [];
      for (const [side, names] of [['front', card.frontMedia], ['back', card.backMedia]] as const) {
        for (const name of names) {
          const file = await keepMedia(name).catch(() => null);
          if (file) files.push({ ...file, side });
          else result.missingMedia++;
        }
      }
      rows.push({ card, id: randomUUID(), deck, group, at: new Date(start + from + i).toISOString(), files });
    }

    await db.withTransactionAsync(async () => {
      for (const { card, id, deck, group, at, files } of rows) {
        await db.runAsync(
          'INSERT INTO cards (id, deck_id, group_id, front, back, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          id,
          deck,
          group,
          card.front,
          card.back,
          at,
          at,
        );
        for (const file of files) {
          await db.runAsync(
            'INSERT INTO attachments (id, card_id, side, kind, uri, name, mime_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            randomUUID(),
            id,
            file.side,
            file.kind,
            file.uri,
            file.name,
            file.mimeType,
            at,
          );
        }
      }
    });
    result.added += rows.length;
    onProgress?.(Math.min(from + BATCH, cards.length));
  }
  return result;
}

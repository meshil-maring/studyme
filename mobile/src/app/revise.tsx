import { Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';

import { StudySession } from '@/components/study/study-session';
import { loadStudyData } from '@/data/analytics';
import { listCardsForDecks, listCardsFromNote, listFavoriteCards, listRecallCards } from '@/data/cards';
import { listDecks } from '@/data/decks';
import type { Card } from '@/data/types';
import { dueCardIds } from '@/lib/card-stats';
import { isRecallDue } from '@/lib/recall';
import { filterCards, parseRatingFilters } from '@/lib/revision';
import { useAdBreakOnLeave } from '@/hooks/use-ad-break';

type Loaded = { deckNames: Map<string, string>; cards: Card[] };

/**
 * Revise cards from several decks together.
 * URL: /revise?decks=id1,id2[&ratings=hard,new][&favorites=1]
 * With favorites=1 and no decks, revises every favourite card.
 * With due=1, revises the cards spaced repetition says are due (lib/srs.ts).
 * With note=<id>, revises the cards made from that note.
 * With recall=1, revises the cards whose "Recall me" time has come (app/recall.tsx).
 */
export default function ReviseScreen() {
  // Leaving is a break: a break ad may show then (Free), never while studying.
  useAdBreakOnLeave();
  const {
    decks: deckParam = '',
    ratings: ratingParam,
    favorites: favoritesParam,
    due: dueParam,
    note: noteParam,
    recall: recallParam,
  } = useLocalSearchParams<{ decks?: string; ratings?: string; favorites?: string; due?: string; note?: string; recall?: string }>();
  const db = useSQLiteContext();
  const [loaded, setLoaded] = useState<Loaded | null>(null); // null = loading
  const favoritesOnly = favoritesParam === '1';
  const dueOnly = dueParam === '1';
  const recallOnly = recallParam === '1';

  useEffect(() => {
    let cancelled = false;
    const requested = deckParam.split(',').filter(Boolean);
    (async () => {
      const allDecks = await listDecks(db);
      let cards: Card[];
      if (recallOnly) {
        const now = new Date();
        cards = (await listRecallCards(db)).filter((c) => isRecallDue(c.recallAt, now));
      } else if (dueOnly) {
        const ids = dueCardIds(await loadStudyData(db), new Date());
        const wanted = new Set(ids);
        cards = (await listCardsForDecks(db, allDecks.map((d) => d.id))).filter((c) => wanted.has(c.id));
      } else if (noteParam) {
        cards = await listCardsFromNote(db, noteParam);
      } else if (requested.length === 0 && favoritesOnly) {
        cards = await listFavoriteCards(db);
      } else {
        // Only decks that still exist.
        const existing = new Set(allDecks.map((d) => d.id));
        cards = await listCardsForDecks(db, requested.filter((id) => existing.has(id)));
      }
      cards = filterCards(cards, { ratings: parseRatingFilters(ratingParam), favoritesOnly });
      if (cancelled) return;
      setLoaded({ deckNames: new Map(allDecks.map((d) => [d.id, d.name])), cards });
    })();
    return () => {
      cancelled = true;
    };
  }, [db, deckParam, ratingParam, favoritesOnly, dueOnly, noteParam, recallOnly]);

  if (loaded === null) {
    return <Stack.Screen options={{ title: 'Revision' }} />;
  }

  const deckCount = new Set(loaded.cards.map((c) => c.deckId)).size;
  const title = recallOnly
    ? 'Recall'
    : dueOnly
    ? 'Due cards'
    : noteParam
      ? 'Cards from note'
    : favoritesOnly && deckParam === ''
      ? 'Favourites'
      : `Revision · ${deckCount} ${deckCount === 1 ? 'deck' : 'decks'}`;

  return (
    <StudySession
      title={title}
      cards={loaded.cards}
      emptyText={
        recallOnly
          ? 'No cards are ready to recall yet.'
          : dueOnly
            ? 'No cards are due. Come back tomorrow.'
            : 'No cards match what you picked.'
      }
      backLabel={dueOnly || noteParam || recallOnly ? 'Back' : favoritesOnly && deckParam === '' ? 'Back to favourites' : 'Back to deck selection'}
      initialShuffle
      cardLabel={(card) => loaded.deckNames.get(card.deckId)}
    />
  );
}

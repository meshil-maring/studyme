import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Pressable, SectionList, Text, View } from 'react-native';

import { MathText } from '@/components/ui/math-text';
import { Button, DeckBadge, EmptyState, Icon, plural, RatingBadge, useColors } from '@/components/ui';
import { listCardsFromNote } from '@/data/cards';
import { getNote } from '@/data/notes';
import type { FavoriteCard, Note } from '@/data/types';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { ratingOf } from '@/lib/revision';

type Section = { deckId: string; title: string; data: FavoriteCard[] };

/** Group the cards by deck, keeping the order the decks first appear in. */
function byDeck(cards: FavoriteCard[]): Section[] {
  const sections = new Map<string, Section>();
  for (const card of cards) {
    const section = sections.get(card.deckId) ?? { deckId: card.deckId, title: card.deckName, data: [] };
    section.data.push(card);
    sections.set(card.deckId, section);
  }
  return [...sections.values()];
}

/**
 * The flashcards made from a note (Make flashcards), grouped by deck. Tap a card to edit it, a deck
 * to open it, or revise them all. URL: /note-flashcards?noteId=…
 */
export default function NoteFlashcardsScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const { noteId } = useLocalSearchParams<{ noteId: string }>();
  const [note, setNote] = useState<Note | null>(null);
  const [cards, setCards] = useState<FavoriteCard[] | null>(null); // null = loading

  const refresh = useCallback(async () => {
    const [n, c] = await Promise.all([getNote(db, noteId), listCardsFromNote(db, noteId)]);
    setNote(n);
    setCards(c);
  }, [db, noteId]);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );
  useReloadAfterSync(refresh);

  if (cards === null) return <View className="flex-1 bg-page" />;

  const sections = byDeck(cards);
  const makeCards = () => router.push({ pathname: '/note-cards', params: { noteId } });

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Flashcards from note' }} />
      <SectionList
        sections={sections}
        keyExtractor={(card) => card.id}
        stickySectionHeadersEnabled={false}
        contentContainerClassName="w-full max-w-3xl self-center px-4 pb-52 pt-2"
        ListHeaderComponent={
          note ? (
            <Pressable
              onPress={() => router.back()}
              accessibilityRole="button"
              accessibilityLabel={`Back to the note ${note.title}`}
              className="mb-1 flex-row items-center gap-2 rounded-2xl bg-primary-soft px-3 py-2.5 active:opacity-80"
            >
              <Icon name="document-text-outline" size={20} color={colors.primary} />
              <Text className="flex-1 text-sm text-ink" numberOfLines={1}>
                {plural(cards.length, 'card')} from <Text className="font-semibold">{note.title}</Text>
              </Text>
            </Pressable>
          ) : undefined
        }
        ListEmptyComponent={
          <EmptyState
            icon="copy-outline"
            title="No flashcards yet"
            text="Make flashcards from this note and they will be listed here."
            action={note ? <Button label="Make flashcards" icon="add" variant="cta" onPress={makeCards} /> : undefined}
          />
        }
        renderSectionHeader={({ section }) => (
          <Pressable
            onPress={() => router.push({ pathname: '/deck/[id]', params: { id: section.deckId } })}
            accessibilityRole="button"
            accessibilityLabel={`Open deck ${section.title}`}
            className="mb-2 mt-4 flex-row items-center gap-3 px-1"
          >
            <DeckBadge name={section.title} size={36} />
            <Text className="flex-1 text-lg font-bold text-ink" numberOfLines={1}>
              {section.title}
            </Text>
            <Text className="text-sm text-muted">{plural(section.data.length, 'card')}</Text>
            <Icon name="chevron-forward" size={18} color={colors.muted} />
          </Pressable>
        )}
        renderItem={({ item: card }) => (
          <Pressable
            onPress={() => router.push({ pathname: '/card-editor', params: { deckId: card.deckId, cardId: card.id } })}
            accessibilityRole="button"
            accessibilityLabel={`Edit card ${card.front}`}
            className="mb-2 flex-row items-center gap-3 rounded-2xl border border-line bg-card p-3.5 active:bg-surface"
          >
            <View className="flex-1 gap-1">
              <MathText className="text-base font-medium text-ink" numberOfLines={3}>
                {card.front}
              </MathText>
              <View className="flex-row">
                <RatingBadge rating={ratingOf(card)} />
              </View>
            </View>
            <Icon name="create-outline" size={20} color={colors.muted} />
          </Pressable>
        )}
      />

      {cards.length > 0 ? (
        <View className="absolute bottom-0 left-0 right-0 gap-2 border-t border-line bg-card px-4 pb-5 pt-3">
          <View className="w-full max-w-184 gap-2 self-center">
            <Button
              label={`Revise these cards (${cards.length})`}
              icon="play"
              variant="cta"
              onPress={() => router.push({ pathname: '/revise', params: { note: noteId } })}
            />
            {note ? <Button label="Make more flashcards" icon="add" variant="secondary" onPress={makeCards} /> : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

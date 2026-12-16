import { router, Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, SectionList, Text, View } from 'react-native';

import { WhenSheet } from '@/components/calendar/when-sheet';
import { MathText } from '@/components/ui/math-text';
import { Button, EmptyState, Icon, IconButton, plural, useColors } from '@/components/ui';
import { listRecallCards, setRecall } from '@/data/cards';
import type { FavoriteCard } from '@/data/types';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { clockTime, recallSections, recallWhen } from '@/lib/recall';
import { refreshRecallAlerts } from '@/services/notifications';

/**
 * Cards picked with "Recall me" while studying: those whose time has come, to study now, and
 * those still to come, like a calendar. A phone reminder goes off at each time; each card can be
 * moved to another day and time, or stopped. They show on the Calendar too (app/calendar.tsx).
 */
export default function RecallScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const [cards, setCards] = useState<FavoriteCard[] | null>(null); // null = loading
  const [moving, setMoving] = useState<FavoriteCard | null>(null);
  // Ticks each half minute, so cards move to "Ready" as their time comes.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);

  const refresh = useCallback(async () => {
    setCards(await listRecallCards(db));
    setNow(new Date());
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );
  useReloadAfterSync(refresh);

  async function cancel(card: FavoriteCard) {
    await setRecall(db, card.id, null);
    void refreshRecallAlerts(db, { ask: false }).catch(() => {});
    await refresh();
  }

  async function move(card: FavoriteCard, at: Date) {
    await setRecall(db, card.id, at.toISOString());
    void refreshRecallAlerts(db).catch(() => {});
    await refresh();
  }

  const header = (
    <Stack.Screen
      options={{
        title: 'Recall me',
        headerRight: () => <IconButton icon="calendar-outline" label="Open the calendar" onPress={() => router.push('/calendar')} />,
      }}
    />
  );

  if (cards === null) return <View className="flex-1 bg-page">{header}</View>;

  const sections = recallSections(cards, now);
  const ready = sections.find((s) => s.due)?.data.length ?? 0;

  return (
    <View className="flex-1 bg-page">
      {header}
      <SectionList
        sections={sections}
        keyExtractor={(card) => card.id}
        stickySectionHeadersEnabled={false}
        contentContainerClassName="w-full max-w-3xl self-center px-4 pb-36 pt-2"
        ListHeaderComponent={
          cards.length > 0 ? (
            <View className="mb-2 gap-3">
              <Text className="px-1 text-sm text-muted">
                Cards you asked to see again. A reminder goes off when each one is ready.
              </Text>
              {ready > 0 ? (
                <Button
                  label={`Recall now (${ready})`}
                  icon="play"
                  variant="cta"
                  onPress={() => router.push({ pathname: '/revise', params: { recall: '1' } })}
                />
              ) : null}
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          <EmptyState
            icon="alarm-outline"
            title="Nothing to recall"
            text="While studying, tap Recall me on a card to see it again after a few minutes or days."
          />
        }
        renderSectionHeader={({ section }) => (
          <View className="mb-2 mt-4 flex-row items-center gap-2 px-1">
            <Icon
              name={section.due ? 'alarm' : 'calendar-outline'}
              size={18}
              color={section.due ? colors.cta : colors.primary}
            />
            <Text className="flex-1 text-base font-bold text-ink">{section.title}</Text>
            <Text className="text-sm text-muted">{plural(section.data.length, 'card')}</Text>
          </View>
        )}
        renderItem={({ item: card, section }) => {
          const at = new Date(card.recallAt ?? '');
          return (
            <View className="mb-2 flex-row items-center gap-3 rounded-2xl border border-line bg-card py-3 pl-4 pr-2">
              <Pressable
                onPress={() =>
                  router.push({ pathname: '/study/[id]', params: { id: card.deckId, cards: card.id } })
                }
                accessibilityRole="button"
                accessibilityLabel={`Study ${card.front}, from ${card.deckName}, ${section.due ? 'ready now' : recallWhen(at, now)}`}
                className="flex-1 active:opacity-70"
              >
                <MathText className="text-base text-ink" numberOfLines={2}>
                  {card.front}
                </MathText>
                <Text className="mt-0.5 text-xs text-muted" numberOfLines={1}>
                  {card.deckName} · {section.due ? 'Ready now' : section.title === 'Today' ? recallWhen(at, now) : clockTime(at)}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setMoving(card)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Change when ${card.front} comes back`}
                className="h-10 w-10 items-center justify-center rounded-full active:bg-surface"
              >
                <Icon name="calendar-number-outline" size={20} color={colors.muted} />
              </Pressable>
              <Pressable
                onPress={() => cancel(card)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Stop recalling ${card.front}`}
                className="h-10 w-10 items-center justify-center rounded-full active:bg-surface"
              >
                <Icon name="close" size={20} color={colors.muted} />
              </Pressable>
            </View>
          );
        }}
      />
      <WhenSheet
        visible={moving !== null}
        title="Recall it at another time"
        subtitle={moving?.front}
        initial={moving?.recallAt ? new Date(moving.recallAt) : null}
        setLabel="Move it"
        onClose={() => setMoving(null)}
        onSet={(at) => {
          const card = moving;
          setMoving(null);
          if (card) void move(card, at);
        }}
      />
    </View>
  );
}

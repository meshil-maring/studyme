import { router, Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Tile, Tiles } from '@/components/stats/parts';
import { Button, EmptyState, Icon, plural, useColors } from '@/components/ui';
import { loadMemories } from '@/data/memories';
import { useFeature } from '@/services/feature-locks';
import { whenDue, type MemoryItem, type MemoryPlan } from '@/lib/memories';

/** Each Quiz tab that feeds Memories, with how many of its questions are to answer today. */
function sources(items: MemoryItem[], plan: MemoryPlan) {
  const today = new Set([...plan.due, ...plan.fresh].map((i) => i.key));
  const byTab = new Map<string, { item: MemoryItem; total: number; today: number }>();
  for (const item of items) {
    const entry = byTab.get(item.tabId) ?? { item, total: 0, today: 0 };
    entry.total += 1;
    if (today.has(item.key)) entry.today += 1;
    byTab.set(item.tabId, entry);
  }
  return [...byTab.values()];
}

/**
 * Memories: questions from notes' Quiz tabs (with Memories on) that come back just before they
 * would be forgotten (lib/memories.ts). What is to answer today, how it is going, and where the
 * questions come from. URL: /memories
 */
export default function MemoriesScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<{ items: MemoryItem[]; plan: MemoryPlan } | null>(null);
  // Below a plan with Memories nothing new goes in; what is in keeps coming back (lib/features.ts).
  const memories = useFeature('memories');
  const locked = memories.state === 'off';

  useFocusEffect(
    useCallback(() => {
      let live = true;
      void loadMemories(db).then((loaded) => {
        if (live) setData(loaded);
      });
      return () => {
        live = false;
      };
    }, [db]),
  );

  if (data === null) return <Stack.Screen options={{ title: 'Memories' }} />;

  if (data.items.length === 0 && locked) {
    return (
      <View className="flex-1 bg-page">
        <Stack.Screen options={{ title: 'Memories' }} />
        <EmptyState
          icon="lock-closed-outline"
          title={`Memories needs ${memories.needs}`}
          text="Questions in Memories come back just before you'd forget them. Quizzes in your notes still work on every plan."
          action={<Button label="See plans" icon="pricetags-outline" onPress={() => router.push('/plans')} />}
        />
      </View>
    );
  }

  if (data.items.length === 0) {
    return (
      <View className="flex-1 bg-page">
        <Stack.Screen options={{ title: 'Memories' }} />
        <EmptyState
          icon="repeat-outline"
          title="Nothing in Memories yet"
          text="Open a note, tap + next to its tabs and add a Quiz: fill in the blanks, multiple choice and more. Keep Memories on, and its questions come back here just before you'd forget them. In the textbook view you can also select words and tap Make question."
          action={<Button label="Go to my notes" icon="document-text-outline" onPress={() => router.push('/notes')} />}
        />
      </View>
    );
  }

  const { plan, items } = data;
  const toDo = plan.due.length + plan.fresh.length;

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Memories' }} />
      <ScrollView contentContainerClassName="w-full max-w-2xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <View className="items-center gap-2 rounded-3xl border border-line bg-card p-6" testID="memories-today">
          {toDo > 0 ? (
            <>
              <Text className="text-5xl font-extrabold text-ink">{toDo}</Text>
              <Text className="text-base font-semibold text-ink">{toDo === 1 ? 'question to answer today' : 'questions to answer today'}</Text>
              <Text className="text-sm text-muted">
                {[plan.due.length > 0 ? `${plan.due.length} coming back` : '', plan.fresh.length > 0 ? `${plan.fresh.length} new` : '']
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              <Button
                label="Start"
                icon="play"
                variant="cta"
                className="mt-2 self-stretch"
                onPress={() => router.push('/memories-review')}
              />
            </>
          ) : (
            <>
              <Icon name="checkmark-done-circle-outline" size={44} color={colors.calm} />
              <Text className="text-lg font-extrabold text-ink">All done for today</Text>
              <Text className="text-center text-sm text-muted">
                {plan.next
                  ? `Next: ${plural(plan.next.count, 'question')} ${whenDue(plan.next.day)}.`
                  : 'Nothing is waiting.'}
                {plan.unseen > 0 ? ` ${plural(plan.unseen, 'new question')} start tomorrow.` : ''}
              </Text>
            </>
          )}
        </View>

        {locked ? (
          <Pressable
            onPress={() => router.push('/plans')}
            accessibilityRole="link"
            className="gap-1 rounded-2xl border border-line bg-card p-4 active:bg-surface"
            testID="memories-locked"
          >
            <Text className="text-sm text-ink">
              {`These questions keep coming back. Putting new ones in Memories needs ${memories.needs}.`}
            </Text>
            <Text className="text-sm font-semibold text-primary">See plans</Text>
          </Pressable>
        ) : null}

        <Tiles>
          <Tile icon="cards-outline" label="Questions" value={String(items.length)} />
          <Tile icon="sprout-outline" label="Learning" value={String(plan.learning)} />
          <Tile icon="medal-outline" label="Mastered" value={String(plan.mastered)} />
          <Tile icon="new-box" label="Not started" value={String(plan.unseen)} />
        </Tiles>
        <Text className="px-1 text-xs leading-4 text-muted">
          Answer right and a question comes back after 1, 3, 7, 14, 30, then 60 days. Miss it and it comes back tomorrow. It is
          mastered once it is 30 days apart after 3 right in a row.
        </Text>

        <View className="gap-2">
          <Text className="px-1 text-lg font-extrabold text-ink">From your notes</Text>
          <View className="overflow-hidden rounded-2xl bg-card">
            {sources(items, plan).map(({ item, total, today }, i) => (
              <Pressable
                key={item.tabId}
                onPress={() => router.push({ pathname: '/note/[id]', params: { id: item.noteId, tab: item.tabId } })}
                accessibilityRole="button"
                className={`flex-row items-center gap-3 px-4 py-3 active:bg-surface ${i > 0 ? 'border-t border-line' : ''}`}
              >
                <Icon name="checkbox-outline" size={22} color={colors.primary} />
                <View className="flex-1">
                  <Text className="text-base font-semibold text-ink" numberOfLines={1}>
                    {item.noteTitle}
                  </Text>
                  <Text className="text-xs text-muted" numberOfLines={1}>
                    {item.tabTitle} · {plural(total, 'question')}
                    {today > 0 ? ` · ${today} today` : ''}
                  </Text>
                </View>
                <Icon name="chevron-forward" size={18} color={colors.muted} />
              </Pressable>
            ))}
          </View>
          <Text className="px-1 text-xs leading-4 text-muted">
            To add or take out questions, open the note&apos;s Quiz tab and tap Edit. Turning Memories off there keeps the questions in the note.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

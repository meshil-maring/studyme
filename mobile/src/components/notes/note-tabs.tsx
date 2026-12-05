// A note's tabs (lib/note-tabs.ts): the bar along the top (Notes, then each tab, then +), and a
// tab's page: text for "Key points" and other tabs, or questions with their answers hidden until
// tapped for "Questions & answers", which can also be made into flashcards in one go.
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { Icon, plural, useColors, type IconName } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import { MAX_TABS_PER_NOTE, parseQuestions, type NoteTab, type TabKind } from '@/lib/note-tabs';

const TAB_ICONS: Record<TabKind, IconName> = {
  key_points: 'key-outline',
  qa: 'help-circle-outline',
  custom: 'document-text-outline',
};

/** Notes, then the note's tabs, then + to add one. `active` null = the note itself. */
export function NoteTabBar({
  tabs,
  active,
  onSelect,
  onAdd,
}: {
  tabs: NoteTab[];
  active: string | null;
  onSelect: (id: string | null) => void;
  onAdd: () => void;
}) {
  const colors = useColors();
  const item = (id: string | null, label: string, icon: IconName) => {
    const selected = active === id;
    return (
      <Pressable
        key={id ?? 'notes'}
        onPress={() => onSelect(id)}
        accessibilityRole="tab"
        accessibilityState={{ selected }}
        className={`flex-row items-center gap-1.5 rounded-full px-3.5 py-2 ${selected ? 'bg-primary' : 'bg-card active:bg-primary-soft'}`}
      >
        <Icon name={icon} size={16} color={selected ? colors.white : colors.muted} />
        <Text className={`text-sm font-semibold ${selected ? 'text-white' : 'text-ink'}`} numberOfLines={1}>
          {label}
        </Text>
      </Pressable>
    );
  };
  return (
    <View className="border-b border-line bg-page">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="tablist"
        contentContainerClassName="w-full max-w-3xl self-center gap-2 px-4 py-2"
      >
        {item(null, 'Notes', 'reader-outline')}
        {tabs.map((tab) => item(tab.id, tab.title, TAB_ICONS[tab.kind]))}
        {tabs.length < MAX_TABS_PER_NOTE ? (
          <Pressable
            onPress={onAdd}
            accessibilityRole="button"
            accessibilityLabel="Add a tab"
            className="h-9 w-9 items-center justify-center self-center rounded-full border border-dashed border-line active:bg-primary-soft"
          >
            <Icon name="add" size={18} color={colors.primary} />
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}

/**
 * A tab's Edit (and, for questions, Make flashcards) above the textbook reader, which shows the
 * tab's title and text itself.
 */
export function NoteTabActions({ tab, onEdit, onMakeCards }: { tab: NoteTab; onEdit: () => void; onMakeCards: () => void }) {
  const colors = useColors();
  const questions = tab.kind === 'qa' ? parseQuestions(tab.body).length : 0;
  return (
    <View className="border-b border-line bg-page">
      <View className="w-full max-w-3xl flex-row flex-wrap items-center justify-end gap-2 self-center px-4 py-2">
        {questions > 0 ? (
          <Pressable
            onPress={onMakeCards}
            accessibilityRole="button"
            className="flex-row items-center gap-1.5 rounded-full bg-cta px-3 py-1.5 active:bg-cta-dark"
          >
            <Icon name="copy-outline" size={15} color={colors.white} />
            <Text className="text-sm font-semibold text-white">Make {plural(questions, 'flashcard')}</Text>
          </Pressable>
        ) : null}
        <Pressable
          onPress={onEdit}
          accessibilityRole="button"
          accessibilityLabel={`Edit ${tab.title}`}
          className="flex-row items-center gap-1.5 rounded-full bg-card px-3 py-1.5 active:bg-primary-soft"
        >
          <Icon name="create-outline" size={15} color={colors.primary} />
          <Text className="text-sm font-semibold text-primary">Edit</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** A tab's page, with Edit (and, for questions, Make flashcards). */
export function NoteTabView({
  tab,
  onEdit,
  onMakeCards,
  bottomInset,
}: {
  tab: NoteTab;
  onEdit: () => void;
  onMakeCards: () => void;
  bottomInset: number;
}) {
  const colors = useColors();
  return (
    <ScrollView className="flex-1 bg-page" contentContainerStyle={{ paddingBottom: Math.max(bottomInset, 16) + 24 }}>
      <View className="w-full max-w-3xl gap-4 self-center px-5 pt-4">
        <View className="flex-row items-center gap-3">
          <Text accessibilityRole="header" className="flex-1 text-2xl font-extrabold text-ink">
            {tab.title}
          </Text>
          <Pressable
            onPress={onEdit}
            accessibilityRole="button"
            accessibilityLabel={`Edit ${tab.title}`}
            className="flex-row items-center gap-1.5 rounded-full bg-card px-3 py-2 active:bg-primary-soft"
          >
            <Icon name="create-outline" size={16} color={colors.primary} />
            <Text className="text-sm font-semibold text-primary">Edit</Text>
          </Pressable>
        </View>
        {tab.createdBy ? <Text className="-mt-2 text-xs text-muted">Written with {tab.createdBy}</Text> : null}
        {tab.kind === 'qa' ? (
          <QuestionList body={tab.body} onMakeCards={onMakeCards} />
        ) : tab.body.trim() ? (
          <RichText text={tab.body} />
        ) : (
          <Text className="text-base text-muted">Nothing here yet. Tap Edit to write it.</Text>
        )}
      </View>
    </ScrollView>
  );
}

/** Questions with their answers covered until tapped (or all shown), and Make flashcards. */
function QuestionList({ body, onMakeCards }: { body: string; onMakeCards: () => void }) {
  const colors = useColors();
  const items = parseQuestions(body);
  const [showAll, setShowAll] = useState(false);
  const [shown, setShown] = useState<ReadonlySet<number>>(new Set());
  if (items.length === 0) return <Text className="text-base text-muted">No questions yet. Tap Edit to add some.</Text>;
  const open = (i: number) => showAll || shown.has(i);
  const toggle = (i: number) =>
    setShown((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap items-center gap-2">
        <Pressable
          onPress={() => {
            setShowAll((v) => !v);
            setShown(new Set());
          }}
          accessibilityRole="switch"
          accessibilityState={{ checked: showAll }}
          className={`flex-row items-center gap-1.5 rounded-full px-3 py-2 ${showAll ? 'bg-primary-soft' : 'bg-card'}`}
        >
          <Icon name={showAll ? 'eye-off-outline' : 'eye-outline'} size={16} color={colors.primary} />
          <Text className="text-sm font-semibold text-primary">{showAll ? 'Hide answers' : 'Show all answers'}</Text>
        </Pressable>
        <Pressable
          onPress={onMakeCards}
          accessibilityRole="button"
          className="flex-row items-center gap-1.5 rounded-full bg-cta px-3 py-2 active:bg-cta-dark"
        >
          <Icon name="copy-outline" size={16} color={colors.white} />
          <Text className="text-sm font-semibold text-white">Make {plural(items.length, 'flashcard')}</Text>
        </Pressable>
      </View>

      {items.map((qa, i) => (
        <View key={i} className="gap-2 rounded-2xl border border-line bg-card p-4">
          <View className="flex-row gap-2">
            <Text className="text-base font-extrabold text-primary">Q{i + 1}.</Text>
            <View className="flex-1">
              <RichText text={qa.question} />
            </View>
          </View>
          {open(i) ? (
            <Pressable
              onPress={() => !showAll && toggle(i)}
              accessibilityRole="button"
              accessibilityLabel={showAll ? undefined : 'Hide the answer'}
              className="rounded-xl bg-calm-soft/60 px-3 py-2.5"
            >
              {qa.answer ? <RichText text={qa.answer} /> : <Text className="text-base text-muted">No answer written.</Text>}
            </Pressable>
          ) : (
            <Pressable
              onPress={() => toggle(i)}
              accessibilityRole="button"
              accessibilityLabel={`Show the answer to question ${i + 1}`}
              className="flex-row items-center justify-center gap-2 rounded-xl border border-dashed border-line py-3 active:bg-primary-soft"
            >
              <Icon name="eye-outline" size={16} color={colors.muted} />
              <Text className="text-sm font-semibold text-muted">Tap to show the answer</Text>
            </Pressable>
          )}
        </View>
      ))}
    </View>
  );
}

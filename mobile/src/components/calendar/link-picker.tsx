import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, IconButton, plural, useColors } from '@/components/ui';
import { SearchBox } from '@/components/ui/search-box';
import { listDecks } from '@/data/decks';
import { listAllFolders, pathFromFolders } from '@/data/folders';
import { listNotesInside } from '@/data/notes';
import { listPaths } from '@/data/paths';
import { listQuizzes } from '@/data/quizzes';
import { LINK_KINDS, LINKS, type LinkKind, type ReminderLink } from '@/lib/calendar-reminders';

type Choice = { id: string; title: string; detail: string };

/** The student's things of one kind, most recently used first. */
async function loadChoices(db: ReturnType<typeof useSQLiteContext>, kind: LinkKind): Promise<Choice[]> {
  switch (kind) {
    case 'deck':
      return (await listDecks(db)).map((d) => ({ id: d.id, title: d.name, detail: plural(d.cardCount, 'card') }));
    case 'note':
      return (await listNotesInside(db, null)).map((n) => ({ id: n.id, title: n.title || 'Untitled', detail: '' }));
    case 'folder': {
      const folders = await listAllFolders(db);
      const byId = new Map(folders.map((f) => [f.id, f]));
      return folders
        .map((f) => ({
          id: f.id,
          title: f.name,
          detail: pathFromFolders(byId, f.parentId)
            .map((c) => c.name)
            .join(' › '),
        }))
        .sort((a, b) => a.title.localeCompare(b.title));
    }
    case 'quiz':
      return (await listQuizzes(db)).map((q) => ({ id: q.id, title: q.title || 'Untitled quiz', detail: plural(q.questions.length, 'question') }));
    case 'path':
      return (await listPaths(db)).map((p) => ({
        id: p.id,
        title: p.title,
        detail: p.status === 'archived' ? 'Archived' : `${p.percent}% done`,
      }));
    default:
      return [];
  }
}

const NOUNS: Record<LinkKind, string> = {
  deck: 'decks',
  note: 'notes',
  folder: 'folders',
  quiz: 'quizzes',
  path: 'learning paths',
  due: '',
  memories: '',
};

/**
 * Picks what a reminder opens: nothing, the flashcards due, Memories, or one deck, note, folder,
 * quiz or learning path (searchable). Slides up from the bottom.
 */
export function LinkPicker({
  visible,
  current,
  onClose,
  onPick,
}: {
  visible: boolean;
  current: ReminderLink | null;
  onClose: () => void;
  onPick: (link: ReminderLink | null) => void;
}) {
  const db = useSQLiteContext();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [kind, setKind] = useState<LinkKind | null>(null);
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!visible || !kind || !LINKS[kind].needsId) return;
    let cancelled = false;
    loadChoices(db, kind)
      .then((list) => {
        if (!cancelled) setChoices(list);
      })
      .catch(() => {
        if (!cancelled) setChoices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [db, kind, visible]);

  // Each time it opens, it starts from the kinds.
  const close = () => {
    setKind(null);
    setQuery('');
    onClose();
  };
  const pick = (link: ReminderLink | null) => {
    setKind(null);
    setQuery('');
    onPick(link);
  };

  const q = query.trim().toLowerCase();
  const shown = (choices ?? []).filter((c) => !q || c.title.toLowerCase().includes(q)).slice(0, 80);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <Pressable className="flex-1 bg-black/40" onPress={close} accessibilityLabel="Close" />
      <View className="max-h-[80%] gap-3 rounded-t-3xl bg-card p-4" style={{ paddingBottom: insets.bottom + 16 }}>
        <View className="flex-row items-center">
          {kind ? (
            <IconButton
              icon="arrow-back"
              label="Back"
              onPress={() => {
                setKind(null);
                setQuery('');
              }}
            />
          ) : null}
          <Text className="flex-1 text-lg font-extrabold text-ink">
            {kind ? `Pick ${LINKS[kind].label.replace(/^An? /, 'a ').toLowerCase()}` : 'What does it open?'}
          </Text>
          <IconButton icon="close" label="Close" onPress={close} />
        </View>

        {kind === null ? (
          <ScrollView>
            <KindRow icon="remove-circle-outline" label="Nothing" detail="Only a reminder" selected={current === null} onPress={() => pick(null)} />
            {LINK_KINDS.map((k) => (
              <KindRow
                key={k}
                icon={LINKS[k].icon}
                label={LINKS[k].label}
                detail={
                  k === 'due'
                    ? 'Revise the flashcards that are due that day'
                    : k === 'memories'
                      ? 'Answer the Memories questions that are due'
                      : current?.kind === k
                        ? current.title
                        : `Pick one of your ${NOUNS[k]}`
                }
                selected={current?.kind === k}
                chevron={LINKS[k].needsId}
                onPress={() => {
                  if (!LINKS[k].needsId) {
                    pick({ kind: k, id: null, title: LINKS[k].label });
                    return;
                  }
                  setChoices(null);
                  setKind(k);
                }}
              />
            ))}
          </ScrollView>
        ) : (
          <>
            <SearchBox value={query} onChangeText={setQuery} placeholder={`Search ${NOUNS[kind]}`} compact />
            <ScrollView keyboardShouldPersistTaps="handled">
              {choices === null ? <Text className="py-6 text-center text-sm text-muted">Loading…</Text> : null}
              {choices !== null && shown.length === 0 ? (
                <Text className="py-6 text-center text-sm text-muted">{q ? 'Nothing found.' : `You have no ${NOUNS[kind]} yet.`}</Text>
              ) : null}
              {shown.map((c) => {
                const selected = current?.kind === kind && current.id === c.id;
                return (
                  <Pressable
                    key={c.id}
                    onPress={() => pick({ kind, id: c.id, title: c.title })}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    className="flex-row items-center gap-3 rounded-xl px-2 py-3 active:bg-surface"
                  >
                    <Icon name={LINKS[kind].icon} size={20} color={colors.primary} />
                    <View className="flex-1">
                      <Text className="text-base text-ink" numberOfLines={1}>
                        {c.title}
                      </Text>
                      {c.detail ? (
                        <Text className="text-xs text-muted" numberOfLines={1}>
                          {c.detail}
                        </Text>
                      ) : null}
                    </View>
                    {selected ? <Icon name="checkmark" size={20} color={colors.primary} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </>
        )}
      </View>
    </Modal>
  );
}

function KindRow({
  icon,
  label,
  detail,
  selected,
  chevron = false,
  onPress,
}: {
  icon: (typeof LINKS)[LinkKind]['icon'];
  label: string;
  detail: string;
  selected: boolean;
  chevron?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      className="flex-row items-center gap-3 rounded-xl px-2 py-3 active:bg-surface"
    >
      <View className="h-9 w-9 items-center justify-center rounded-xl bg-primary-soft">
        <Icon name={icon} size={18} color={colors.primary} />
      </View>
      <View className="flex-1">
        <Text className="text-base font-semibold text-ink">{label}</Text>
        <Text className="text-xs text-muted" numberOfLines={1}>
          {detail}
        </Text>
      </View>
      {selected ? <Icon name="checkmark" size={20} color={colors.primary} /> : null}
      {chevron ? <Icon name="chevron-forward" size={16} color={colors.muted} /> : null}
    </Pressable>
  );
}

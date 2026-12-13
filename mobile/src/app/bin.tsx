import { Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { FlatList, Platform, Pressable, Text, View } from 'react-native';

import { ActionSheet } from '@/components/ui/action-sheet';
import { FileIcon, type FileKind } from '@/components/ui/file-icon';
import { EmptyState, Icon, plural, useColors } from '@/components/ui';
import {
  daysLeft,
  deleteForever,
  emptyTrash,
  listTrash,
  purgeOldTrash,
  restoreFromTrash,
  TRASH_DAYS,
  type TrashItem,
} from '@/data/trash';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { confirm } from '@/lib/confirm';
import { syncedAgo } from '@/lib/dates';
import { tell } from '@/lib/dialogs';
import { isGoodToKnow, snippet } from '@/lib/notes';

/** "Notes" or "Class 10 › Physics". */
function placeName(path: TrashItem['path']): string {
  return path.length > 0 ? path.map((p) => p.name).join(' › ') : 'Notes';
}

const KIND_NAMES: Record<TrashItem['kind'], string> = { folder: 'Folder', note: 'Note', tab: 'Tab', deck: 'Deck', card: 'Card' };

/** What the item is called: a card is called by the start of its question. */
function itemName(item: TrashItem): string {
  return (item.kind === 'card' ? snippet(item.name, '') : item.name) || 'Untitled';
}

function iconKind(item: TrashItem): FileKind {
  if (item.kind === 'folder') return 'folder';
  if (item.kind === 'note') return isGoodToKnow({ title: item.name }) ? 'tips' : 'note';
  if (item.kind === 'tab') return 'note';
  return 'deck';
}

/** Where it was and what went in the bin with it: "2 notes · From Class 10", "Deck · 12 cards". */
function aboutItem(item: TrashItem): string {
  if (item.kind === 'deck') return `Deck · ${plural(item.cardCount ?? 0, 'card')}`;
  if (item.kind === 'card') return `Card · From ${item.deckName || 'Untitled'}`;
  if (item.kind === 'tab') return `Tab · From ${item.noteTitle || 'Untitled'}`;
  return `${item.kind === 'folder' ? `${contents(item)} · ` : ''}From ${placeName(item.path)}`;
}

/** "3 folders · 12 notes", "Empty". */
function contents(item: TrashItem): string {
  const parts = [];
  if (item.folderCount) parts.push(plural(item.folderCount, 'folder'));
  if (item.noteCount) parts.push(plural(item.noteCount, 'note'));
  return parts.length > 0 ? parts.join(' · ') : 'Empty';
}

function leftText(item: TrashItem): string {
  const days = daysLeft(item.deletedAt);
  return days <= 1 ? 'Gone for good within a day' : `Gone for good in ${days} days`;
}

/** Deleted notes, note tabs, folders, decks and cards, which can be restored for TRASH_DAYS days. */
export default function BinScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const [items, setItems] = useState<TrashItem[] | null>(null); // null = loading
  const [menuFor, setMenuFor] = useState<TrashItem | null>(null);

  const refresh = useCallback(async () => {
    // A sync can bring things deleted long ago, e.g. on a newly signed-in device.
    await purgeOldTrash(db);
    setItems(await listTrash(db));
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  useReloadAfterSync(refresh);

  async function restore(item: TrashItem) {
    const placedIn = await restoreFromTrash(db, item.kind, item.id);
    await refresh();
    if (item.deckDeleted) {
      tell('Restored with its deck', `The card was in "${item.deckName}", which was deleted too, so that deck is back with it.`, 'done');
      return;
    }
    const wasIn = item.path.length > 0 ? item.path[item.path.length - 1].id : null;
    if (item.noteDeleted) {
      const where = wasIn === placedIn ? '' : ', at the top of Notes because its folder is deleted';
      tell('Restored with its note', `The tab was in "${item.noteTitle || 'Untitled'}", which was deleted too, so that note is back with it${where}.`, 'done');
      return;
    }
    if (wasIn !== placedIn) {
      tell('Restored to Notes', `The folder "${item.name}" was in is deleted, so it is back at the top of Notes.`, 'done');
    }
  }

  async function removeForever(item: TrashItem) {
    const inside =
      item.kind === 'folder' ? ' and everything in it' : item.cardCount ? ` and its ${plural(item.cardCount, 'card')}` : '';
    const what = `"${itemName(item)}"${inside}`;
    const ok = await confirm(
      'Delete forever?',
      `${what} will be deleted for good. This can't be undone.`,
      'Delete forever',
    );
    if (!ok) return;
    await deleteForever(db, item.kind, item.id);
    await refresh();
  }

  async function empty() {
    if (!items || items.length === 0) return;
    const ok = await confirm(
      'Empty the bin?',
      `${plural(items.length, 'item')} will be deleted for good. This can't be undone.`,
      'Empty bin',
    );
    if (!ok) return;
    await emptyTrash(db);
    await refresh();
  }

  if (items === null) return <View className="flex-1 bg-page" />;

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen
        options={{
          headerRight: () =>
            items.length > 0 ? (
              <Pressable
                onPress={() => void empty()}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Empty the bin"
                className="rounded-full px-3 py-1.5 active:bg-surface"
              >
                <Text className="text-base font-semibold" style={{ color: colors.alert }}>
                  Empty
                </Text>
              </Pressable>
            ) : null,
        }}
      />
      <FlatList
        data={items}
        keyExtractor={(item) => `${item.kind}:${item.id}`}
        contentContainerClassName="w-full max-w-3xl self-center px-4 pb-16 pt-2"
        ListHeaderComponent={
          items.length > 0 ? (
            <View className="mb-3 flex-row items-start gap-2 rounded-2xl bg-surface p-3">
              <Icon name="information-circle-outline" size={20} color={colors.muted} />
              <Text className="flex-1 text-sm text-muted">
                Deleted notes, note tabs, folders, decks and cards stay here for {TRASH_DAYS} days, then they are
                deleted for good. Tap one to restore it.
              </Text>
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          <EmptyState
            icon="trash-outline"
            title="The bin is empty"
            text={`Notes, note tabs, folders, decks and cards you delete stay here for ${TRASH_DAYS} days, so you can get them back.`}
          />
        }
        renderItem={({ item }) => (
          // Two buttons side by side, not one inside the other (on the web a button can't hold a button).
          <View className="mb-2 flex-row items-center gap-1 rounded-2xl border border-line bg-card pr-2">
            <Pressable
              onPress={() => setMenuFor(item)}
              accessibilityRole="button"
              accessibilityLabel={`${KIND_NAMES[item.kind]} ${itemName(item)}, deleted ${syncedAgo(item.deletedAt)}`}
              className="flex-1 flex-row items-center gap-3 rounded-2xl p-3 active:opacity-80"
            >
              <FileIcon kind={iconKind(item)} size={40} />
              <View className="flex-1 gap-0.5">
                <Text className="text-base font-semibold text-ink" numberOfLines={1}>
                  {itemName(item)}
                </Text>
                <Text className="text-sm text-muted" numberOfLines={1}>
                  {aboutItem(item)}
                </Text>
                <Text className="text-xs text-muted" numberOfLines={1}>
                  Deleted {syncedAgo(item.deletedAt)} · {leftText(item)}
                </Text>
              </View>
            </Pressable>
            <Pressable
              onPress={() => void restore(item)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Restore ${itemName(item)}`}
              className="h-10 w-10 items-center justify-center rounded-full active:bg-surface"
            >
              <Icon name="arrow-undo-outline" size={22} color={colors.primary} />
            </Pressable>
          </View>
        )}
      />

      <ActionSheet
        visible={menuFor !== null}
        title={menuFor ? itemName(menuFor) : ''}
        subtitle={menuFor ? aboutItem(menuFor) : undefined}
        onClose={() => setMenuFor(null)}
        actions={
          menuFor
            ? [
                {
                  icon: 'arrow-undo-outline',
                  label: 'Restore',
                  tint: 'primary',
                  onPress: () => void restore(menuFor),
                },
                {
                  icon: 'trash-outline',
                  label: 'Delete forever',
                  tone: 'danger',
                  onPress: () => setTimeout(() => void removeForever(menuFor), Platform.OS === 'ios' ? 350 : 0),
                },
              ]
            : []
        }
      />
    </View>
  );
}

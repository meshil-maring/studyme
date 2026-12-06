import { Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Alert, FlatList, Platform, Pressable, Text, View } from 'react-native';

import { ActionSheet } from '@/components/ui/action-sheet';
import { FileIcon } from '@/components/ui/file-icon';
import { EmptyState, Icon, plural, useColors } from '@/components/ui';
import {
  daysLeft,
  deleteForever,
  emptyTrash,
  listTrash,
  restoreFromTrash,
  TRASH_DAYS,
  type TrashItem,
} from '@/data/trash';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { confirm } from '@/lib/confirm';
import { syncedAgo } from '@/lib/dates';
import { isGoodToKnow } from '@/lib/notes';

/** Shows a short message. Uses window.alert on web, where Alert doesn't show. */
function tell(title: string, message: string) {
  if (Platform.OS === 'web') window.alert(`${title}\n\n${message}`);
  else Alert.alert(title, message);
}

/** "Notes" or "Class 10 › Physics". */
function placeName(path: TrashItem['path']): string {
  return path.length > 0 ? path.map((p) => p.name).join(' › ') : 'Notes';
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

/** Deleted notes and folders, which can be restored for TRASH_DAYS days. */
export default function BinScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const [items, setItems] = useState<TrashItem[] | null>(null); // null = loading
  const [menuFor, setMenuFor] = useState<TrashItem | null>(null);

  const refresh = useCallback(async () => {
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
    const wasIn = item.path.length > 0 ? item.path[item.path.length - 1].id : null;
    if (wasIn !== placedIn) {
      tell('Restored to Notes', `The folder "${item.name}" was in is deleted, so it is back at the top of Notes.`);
    }
  }

  async function removeForever(item: TrashItem) {
    const what = item.kind === 'folder' ? `"${item.name}" and everything in it` : `"${item.name}"`;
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
                Deleted notes and folders stay here for {TRASH_DAYS} days, then they are deleted for good. Tap one to
                restore it.
              </Text>
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          <EmptyState
            icon="trash-outline"
            title="The bin is empty"
            text={`Notes and folders you delete stay here for ${TRASH_DAYS} days, so you can get them back.`}
          />
        }
        renderItem={({ item }) => (
          // Two buttons side by side, not one inside the other (on the web a button can't hold a button).
          <View className="mb-2 flex-row items-center gap-1 rounded-2xl border border-line bg-card pr-2">
            <Pressable
              onPress={() => setMenuFor(item)}
              accessibilityRole="button"
              accessibilityLabel={`${item.kind === 'folder' ? 'Folder' : 'Note'} ${item.name}, deleted ${syncedAgo(item.deletedAt)}`}
              className="flex-1 flex-row items-center gap-3 rounded-2xl p-3 active:opacity-80"
            >
              <FileIcon
                kind={item.kind === 'folder' ? 'folder' : isGoodToKnow({ title: item.name }) ? 'tips' : 'note'}
                size={40}
              />
              <View className="flex-1 gap-0.5">
                <Text className="text-base font-semibold text-ink" numberOfLines={1}>
                  {item.name || 'Untitled'}
                </Text>
                <Text className="text-sm text-muted" numberOfLines={1}>
                  {item.kind === 'folder' ? `${contents(item)} · ` : ''}From {placeName(item.path)}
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
              accessibilityLabel={`Restore ${item.name}`}
              className="h-10 w-10 items-center justify-center rounded-full active:bg-surface"
            >
              <Icon name="arrow-undo-outline" size={22} color={colors.primary} />
            </Pressable>
          </View>
        )}
      />

      <ActionSheet
        visible={menuFor !== null}
        title={menuFor?.name || 'Untitled'}
        subtitle={menuFor ? `From ${placeName(menuFor.path)}` : undefined}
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

import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { FavoriteStar, FolderBadge, folderSummary, NoteRow } from '@/components/notes/folder-browser';
import { placeText } from '@/components/notes/note-search';
import { NotesPage } from '@/components/notes/notes-page';
import { HeaderHomeButton } from '@/components/ui/header-home-button';
import { ScreenTip } from '@/components/ui/screen-tip';
import { Icon, useColors } from '@/components/ui';
import { listFavorites } from '@/data/notes';
import { listTagsForNotes } from '@/data/tags';
import type { FavoriteFolder, NoteWithPath, Tag } from '@/data/types';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';

/**
 * The Notes tab: top-level folders and notes, and search and filters across every note.
 * It fills the screen (no bottom bar, see components/ui/tab-bar.tsx), with a back button to Home.
 */
export default function NotesScreen() {
  // Bumped when folders change below, so Favourites at the top reloads too.
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  return (
    <NotesPage
      back={<HeaderHomeButton />}
      onChange={bump}
      header={
        <View className="gap-3">
          <ScreenTip id="notes" />
          {/* A new key (after a folder changes below) loads it again. */}
          <Favorites key={version} />
        </View>
      }
      emptyText="Make a folder for each class, like Class 10. Inside it, add folders for subjects, then chapters, then topics."
    />
  );
}

/** The top of the Notes tab: starred folders and notes. */
function Favorites() {
  const colors = useColors();
  const db = useSQLiteContext();
  const [folders, setFolders] = useState<FavoriteFolder[]>([]);
  const [notes, setNotes] = useState<NoteWithPath[]>([]);
  const [noteTags, setNoteTags] = useState<Map<string, Tag[]>>(new Map());

  const load = useCallback(async () => {
    const favorites = await listFavorites(db);
    setFolders(favorites.folders);
    setNotes(favorites.notes);
    setNoteTags(await listTagsForNotes(db, favorites.notes.map((n) => n.id)));
  }, [db]);

  // Reload whenever the screen comes back into view.
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );
  useReloadAfterSync(load);

  if (folders.length + notes.length === 0) return null;

  return (
    <View className="gap-2">
      <View className="flex-row items-center gap-1.5 px-1">
        <Icon name="star" size={18} color={colors.warning} />
        <Text className="text-lg font-extrabold text-ink">Favourites</Text>
      </View>
      {folders.map((folder) => (
        <Pressable
          key={folder.id}
          onPress={() => router.push({ pathname: '/folder/[id]', params: { id: folder.id } })}
          accessibilityRole="button"
          accessibilityLabel={`Favourite folder ${folder.name}`}
          className="flex-row items-center gap-3 rounded-2xl border border-warning/40 bg-warning/10 p-3 pl-4 active:bg-warning/20"
        >
          <FolderBadge name={folder.name} size={40} />
          <View className="flex-1">
            <View className="flex-row items-center gap-1.5">
              <Text className="flex-shrink text-base font-bold text-ink" numberOfLines={1}>
                {folder.name}
              </Text>
              <FavoriteStar />
            </View>
            <Text className="text-xs text-muted" numberOfLines={1}>
              {folder.path.length > 0 ? `${placeText(folder.path)} · ` : ''}
              {folderSummary(folder)}
            </Text>
          </View>
          <Icon name="chevron-forward" size={18} color={colors.muted} />
        </Pressable>
      ))}
      {notes.map((note) => (
        <View key={note.id} className="gap-1">
          {note.path.length > 0 ? (
            <Text className="px-1 text-xs font-semibold text-muted" numberOfLines={1}>
              {placeText(note.path)}
            </Text>
          ) : null}
          <NoteRow note={note} tags={noteTags.get(note.id)} />
        </View>
      ))}
    </View>
  );
}

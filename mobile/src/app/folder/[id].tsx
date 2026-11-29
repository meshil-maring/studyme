import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { View } from 'react-native';

import { FolderTrail } from '@/components/notes/folder-browser';
import { NotesPage } from '@/components/notes/notes-page';
import { EmptyState } from '@/components/ui';
import { HeaderHomeButton } from '@/components/ui/header-home-button';
import { getFolder, getFolderPath } from '@/data/folders';
import type { Folder, FolderCrumb } from '@/data/types';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';

/** One folder of notes: the folders and notes inside it. Folders can go as deep as you like. */
export default function FolderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const db = useSQLiteContext();
  const [folder, setFolder] = useState<Folder | null | undefined>(undefined); // undefined = loading
  const [path, setPath] = useState<FolderCrumb[]>([]);

  const load = useCallback(() => {
    Promise.all([getFolder(db, id), getFolderPath(db, id)]).then(([f, p]) => {
      setFolder(f);
      setPath(p);
    });
  }, [db, id]);
  useFocusEffect(load);
  useReloadAfterSync(load);

  // The page draws its own top row, like the Notes tab, so the usual header is off.
  if (folder === undefined) return <Stack.Screen options={{ headerShown: false, title: '' }} />;

  if (folder === null) {
    return (
      <View className="flex-1 justify-center bg-page">
        <Stack.Screen options={{ headerShown: true, title: 'Not found' }} />
        <EmptyState icon="alert-circle-outline" title="Folder not found" text="This folder no longer exists." />
      </View>
    );
  }

  return (
    <View className="flex-1">
      <Stack.Screen options={{ headerShown: false, title: folder.name }} />
      <NotesPage
        // A new folder starts with no search or filters.
        key={folder.id}
        folder={folder}
        back={
          <HeaderHomeButton
            label="Back"
            // Opened straight from a link there is nothing to go back to, so go Home.
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          />
        }
        header={<FolderTrail path={path.slice(0, -1)} current={folder.name} />}
        emptyText="Add folders inside this one (like chapters or topics), or write a note here."
      />
    </View>
  );
}

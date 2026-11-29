import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { FolderBadge, NoteRow } from '@/components/notes/folder-browser';
import { countFilters, type Filters } from '@/components/notes/note-filters';
import { TagChip } from '@/components/tags/tag-chip';
import { EmptyState, Icon, plural, useColors } from '@/components/ui';
import { filterFolders } from '@/data/folders';
import { filterNotes, noteText, searchNotes } from '@/data/notes';
import { listTagsForNotes, searchTags } from '@/data/tags';
import type { FolderCrumb, FolderSearchResult, NoteSearchResult, Tag, TagWithCount } from '@/data/types';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { snippet } from '@/lib/notes';

type Results = {
  folders: FolderSearchResult[];
  notes: NoteSearchResult[];
  tags: TagWithCount[];
  noteTags: Map<string, Tag[]>;
  /** How many notes (or folders) there are in all, when filters are on. */
  total?: number;
};

/** "Notes › Class 10 › Physics" */
export function placeText(path: FolderCrumb[]) {
  return ['Notes', ...path.map((p) => p.name)].join(' › ');
}

/**
 * What a search finds: tags, folders and notes. With filters on, only what passes them
 * (and contains the words typed, if any). Inside a folder, only what's in it, at any depth.
 */
export function NoteSearchResults({
  folder,
  query,
  filters,
  onClear,
}: {
  /** The folder being searched, or undefined for everything. */
  folder?: { id: string; name: string };
  query: string;
  filters: Filters;
  onClear: () => void;
}) {
  const db = useSQLiteContext();
  const [results, setResults] = useState<Results | null>(null);
  const folderId = folder?.id;

  const run = useCallback(async () => {
    let found: Omit<Results, 'noteTags'>;
    const { show, ...noteFilters } = filters;
    if (show === 'folders') {
      found = { ...(await filterFolders(db, query, filters, folderId)), notes: [], tags: [] };
    } else if (countFilters(filters) > 0) {
      found = { ...(await filterNotes(db, query, noteFilters, folderId)), folders: [], tags: [] };
    } else {
      const [matches, tags] = await Promise.all([
        searchNotes(db, query, folderId),
        // A tag's page shows notes from everywhere, so tags are left out inside a folder.
        folderId ? [] : searchTags(db, query),
      ]);
      found = { ...matches, tags };
    }
    const noteTags = await listTagsForNotes(db, found.notes.map((n) => n.id));
    setResults({ ...found, noteTags });
  }, [db, query, filters, folderId]);

  // Search a moment after typing stops, and again when coming back to the screen.
  useEffect(() => {
    const timer = setTimeout(run, 150);
    return () => clearTimeout(timer);
  }, [run]);
  useFocusEffect(
    useCallback(() => {
      run();
    }, [run]),
  );
  useReloadAfterSync(run);

  const none =
    results !== null && results.folders.length === 0 && results.notes.length === 0 && results.tags.length === 0;

  return (
    <ScrollView
      contentContainerClassName="w-full max-w-3xl self-center gap-3 px-5 pb-10 pt-4"
      keyboardShouldPersistTaps="handled"
    >
      {results?.total !== undefined ? (
        <View className="flex-row items-center justify-between px-1">
          <Text className="text-sm text-muted">
            Showing {filters.show === 'folders' ? results.folders.length : results.notes.length} of{' '}
            {plural(results.total, filters.show === 'folders' ? 'folder' : 'note')}
          </Text>
          <Pressable onPress={onClear} hitSlop={8} accessibilityRole="button">
            <Text className="text-sm font-semibold text-primary">Clear filters</Text>
          </Pressable>
        </View>
      ) : null}

      {none ? (
        <EmptyState
          icon="search-outline"
          title="No matches"
          text={
            results.total !== undefined
              ? 'Try other words, or clear the filters.'
              : `Nothing in ${folder ? `"${folder.name}"` : 'your notes'} matches "${query.trim()}".`
          }
        />
      ) : null}

      {results && results.tags.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {results.tags.map((tag) => (
            <TagChip
              key={tag.id}
              tag={tag}
              size="md"
              count={tag.noteCount}
              onPress={() => router.push({ pathname: '/tag/[id]', params: { id: tag.id } })}
            />
          ))}
        </View>
      ) : null}

      {results?.folders.map((found) => (
        <FolderResult key={found.id} folder={found} />
      ))}

      {results?.notes.map((note) => (
        <View key={note.id} className="gap-1">
          <Text className="px-1 text-xs font-semibold text-muted" numberOfLines={1}>
            {placeText(note.path)}
          </Text>
          <NoteRow
            note={note}
            subtitle={query.trim() ? snippet(noteText({ ...note, title: '' }), query) : undefined}
            tags={results.noteTags.get(note.id)}
          />
        </View>
      ))}
    </ScrollView>
  );
}

/** A folder found by a search or filter, with where it is. */
function FolderResult({ folder }: { folder: FolderSearchResult }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/folder/[id]', params: { id: folder.id } })}
      accessibilityRole="button"
      className="flex-row items-center gap-3 rounded-2xl bg-surface p-3 pl-4 active:bg-line"
    >
      <FolderBadge name={folder.name} />
      <View className="flex-1">
        <Text className="text-base font-bold text-ink" numberOfLines={1}>
          {folder.name}
        </Text>
        <Text className="text-sm text-muted" numberOfLines={1}>
          {placeText(folder.path)}
        </Text>
      </View>
      <Icon name="chevron-forward" size={18} color={colors.muted} />
    </Pressable>
  );
}

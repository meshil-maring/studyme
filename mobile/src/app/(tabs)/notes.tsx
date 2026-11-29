import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FavoriteStar, FolderBadge, FolderBrowser, folderSummary, NoteRow } from '@/components/notes/folder-browser';
import { FilterButton, FilterChip } from '@/components/ui/filter-sheet';
import { ScreenTip } from '@/components/ui/screen-tip';
import { SearchBox } from '@/components/ui/search-box';
import { TagChip } from '@/components/tags/tag-chip';
import { EmptyState, Icon, plural, useColors, type IconName } from '@/components/ui';
import { filterNotes, listFavorites, noteText, searchNotes, type NoteFilters } from '@/data/notes';
import { listTags, listTagsForNotes, searchTags } from '@/data/tags';
import type {
  FavoriteFolder,
  FolderCrumb,
  FolderSearchResult,
  NoteSearchResult,
  NoteWithPath,
  Tag,
  TagWithCount,
} from '@/data/types';
import { useGrid } from '@/hooks/use-grid';
import { useViewLayout } from '@/hooks/use-view-layout';
import { snippet } from '@/lib/notes';

type Results = {
  folders: FolderSearchResult[];
  notes: NoteSearchResult[];
  tags: TagWithCount[];
  noteTags: Map<string, Tag[]>;
  /** How many notes there are in all, when filters are on. */
  total?: number;
};

const NO_FILTERS: NoteFilters = { favoritesOnly: false, aiOnly: false, styles: [], tagIds: [] };

const STYLE_FILTERS: { style: NoteFilters['styles'][number]; label: string; icon: IconName }[] = [
  { style: 'plain', label: 'Plain', icon: 'document-text-outline' },
  { style: 'cornell', label: 'Cornell', icon: 'list-outline' },
  { style: 'handwritten', label: 'Handwritten', icon: 'brush-outline' },
];

/** The list with the value added, or taken out if it was there. */
function toggled<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

function countFilters(filters: NoteFilters): number {
  return Number(filters.favoritesOnly) + Number(filters.aiOnly) + filters.styles.length + filters.tagIds.length;
}

/** "Notes › Class 10 › Physics" */
function placeText(path: FolderCrumb[]) {
  return ['Notes', ...path.map((p) => p.name)].join(' › ');
}

/** The Notes tab: top-level folders and notes, and search and filters across every note. */
export default function NotesScreen() {
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<NoteFilters>(NO_FILTERS);
  const searching = query.trim().length > 0 || countFilters(filters) > 0;
  // The title lines up with the list under it, which is wider for a big screen's grid.
  const [view] = useViewLayout('notes');
  const { pageWidth } = useGrid(view);
  // Bumped when folders change below, so Favourites at the top reloads too.
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const searchBox = (
    <View className="flex-row items-center gap-2">
      <SearchBox value={query} onChangeText={setQuery} placeholder="Search notes" className="flex-1" />
      <NoteFilterButton filters={filters} onChange={setFilters} />
    </View>
  );

  // The title and search box stay put; only the list under them changes while searching or filtering
  // (so the search box keeps the keyboard).
  return (
    <View className="flex-1 bg-page" style={{ paddingTop: insets.top }}>
      <View className={`w-full ${searching ? 'max-w-3xl' : pageWidth} gap-4 self-center px-5 pt-4`}>
        <Text className="text-3xl font-extrabold text-ink">Notes</Text>
        {searchBox}
      </View>
      {searching ? (
        <SearchResults
          query={query}
          filters={filters}
          onClear={() => {
            setQuery('');
            setFilters(NO_FILTERS);
          }}
        />
      ) : (
        <FolderBrowser
          folderId={null}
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
      )}
    </View>
  );
}

/** The filter button beside the search box: favourites, AI-written, note type and tags. */
function NoteFilterButton({ filters, onChange }: { filters: NoteFilters; onChange: (next: NoteFilters) => void }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const [tags, setTags] = useState<TagWithCount[]>([]);

  return (
    <FilterButton
      title="Filter notes"
      active={countFilters(filters)}
      onClear={() => onChange(NO_FILTERS)}
      // Read when the sheet opens, so new tags are there.
      onOpen={() => listTags(db).then(setTags)}
    >
      <View className="flex-row flex-wrap gap-2">
        <FilterChip
          label="Favourites"
          icon={filters.favoritesOnly ? 'star' : 'star-outline'}
          color={colors.warning}
          on={filters.favoritesOnly}
          onPress={() => onChange({ ...filters, favoritesOnly: !filters.favoritesOnly })}
        />
        <FilterChip
          label="Written by AI"
          icon="sparkles-outline"
          color={colors.cta}
          on={filters.aiOnly}
          onPress={() => onChange({ ...filters, aiOnly: !filters.aiOnly })}
        />
      </View>
      <View className="gap-2">
        <Text className="text-sm font-bold text-muted">Type</Text>
        <View className="flex-row flex-wrap gap-2">
          {STYLE_FILTERS.map(({ style, label, icon }) => (
            <FilterChip
              key={style}
              label={label}
              icon={icon}
              color={colors.primary}
              on={filters.styles.includes(style)}
              onPress={() => onChange({ ...filters, styles: toggled(filters.styles, style) })}
            />
          ))}
        </View>
      </View>
      {tags.length > 0 ? (
        <View className="gap-2">
          <Text className="text-sm font-bold text-muted">Tags</Text>
          <View className="flex-row flex-wrap gap-2">
            {tags.map((tag) => (
              <TagChip
                key={tag.id}
                tag={tag}
                size="md"
                selected={filters.tagIds.includes(tag.id)}
                onPress={() => onChange({ ...filters, tagIds: toggled(filters.tagIds, tag.id) })}
              />
            ))}
          </View>
        </View>
      ) : null}
    </FilterButton>
  );
}

/**
 * What the search box finds: tags, folders and notes. With filters on, only notes
 * that pass them (and contain the words typed, if any).
 */
function SearchResults({ query, filters, onClear }: { query: string; filters: NoteFilters; onClear: () => void }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const [results, setResults] = useState<Results | null>(null);

  const run = useCallback(async () => {
    let found: Omit<Results, 'noteTags'>;
    if (countFilters(filters) > 0) {
      found = { ...(await filterNotes(db, query, filters)), folders: [], tags: [] };
    } else {
      const [matches, tags] = await Promise.all([searchNotes(db, query), searchTags(db, query)]);
      found = { ...matches, tags };
    }
    const noteTags = await listTagsForNotes(db, found.notes.map((n) => n.id));
    setResults({ ...found, noteTags });
  }, [db, query, filters]);

  // Search a moment after typing stops, and again when coming back to the tab.
  useEffect(() => {
    const timer = setTimeout(run, 150);
    return () => clearTimeout(timer);
  }, [run]);
  useFocusEffect(
    useCallback(() => {
      run();
    }, [run]),
  );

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
            Showing {results.notes.length} of {plural(results.total, 'note')}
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
              : `Nothing in your notes matches "${query.trim()}".`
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

      {results?.folders.map((folder) => (
        <Pressable
          key={folder.id}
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

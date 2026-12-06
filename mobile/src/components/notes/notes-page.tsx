import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState, type ReactNode } from 'react';
import { BackHandler, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FolderBrowser } from '@/components/notes/folder-browser';
import { countFilters, NO_FILTERS, NoteFilterButton, type Filters } from '@/components/notes/note-filters';
import { NoteSearchResults } from '@/components/notes/note-search';
import { Icon, useColors } from '@/components/ui';
import { NAV_ICON, TopBar, TopBarTitle } from '@/components/ui/nav';
import { SearchBox } from '@/components/ui/search-box';
import { useGrid } from '@/hooks/use-grid';
import { useViewLayout } from '@/hooks/use-view-layout';

/**
 * The page shared by the Notes tab and every folder: a top row (back, title, search, filter)
 * over what's inside, or over what the search and filters find there.
 */
export function NotesPage({
  folder,
  back,
  header,
  emptyText,
}: {
  /** The folder shown, or undefined for the top level. */
  folder?: { id: string; name: string };
  back: ReactNode;
  /** Shown above the folders and notes. */
  header?: ReactNode;
  emptyText: string;
}) {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const searching = query.trim().length > 0 || countFilters(filters) > 0;
  // The search box takes the place of the back button and title while it's open.
  const [searchOpen, setSearchOpen] = useState(false);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setQuery('');
  }, []);

  // Android's back button closes the search before it leaves the screen.
  useFocusEffect(
    useCallback(() => {
      if (!searchOpen) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        closeSearch();
        return true;
      });
      return () => sub.remove();
    }, [searchOpen, closeSearch]),
  );
  // The top row lines up with the list under it, which is wider for a big screen's grid.
  const [view] = useViewLayout('notes');
  const { pageWidth } = useGrid(view);

  // The top row stays put; only the list under it changes while searching or filtering
  // (so the search box keeps the keyboard).
  return (
    <View className="flex-1 bg-page" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <TopBar width={searching ? 'max-w-3xl' : pageWidth}>
        {searchOpen ? (
          <>
            <SearchBox
              value={query}
              onChangeText={setQuery}
              placeholder={folder ? `Search in ${folder.name}` : 'Search notes'}
              className="min-w-0 flex-1"
              autoFocus
              compact
            />
            <Pressable onPress={closeSearch} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close search">
              <Text className="text-base font-semibold text-primary">Cancel</Text>
            </Pressable>
          </>
        ) : (
          <>
            <View className="-ml-3">{back}</View>
            <TopBarTitle>{folder?.name ?? 'Notes'}</TopBarTitle>
            <Pressable
              onPress={() => setSearchOpen(true)}
              accessibilityRole="button"
              accessibilityLabel="Search"
              hitSlop={4}
              className="h-[38px] w-[38px] items-center justify-center rounded-full active:bg-surface"
            >
              <Icon name="search-outline" size={NAV_ICON} color={colors.ink} />
            </Pressable>
          </>
        )}
        <NoteFilterButton filters={filters} onChange={setFilters} />
        {searchOpen ? null : (
          <Pressable
            onPress={() => router.push({ pathname: '/help/[topic]', params: { topic: 'notes' } })}
            accessibilityRole="button"
            accessibilityLabel="Help with notes"
            hitSlop={4}
            className="h-[38px] w-[38px] items-center justify-center rounded-full active:bg-surface"
          >
            <Icon name="help-circle-outline" size={NAV_ICON} color={colors.ink} />
          </Pressable>
        )}
      </TopBar>
      {searching ? (
        <NoteSearchResults
          folder={folder}
          query={query}
          filters={filters}
          onClear={() => {
            closeSearch();
            setFilters(NO_FILTERS);
          }}
        />
      ) : (
        <FolderBrowser folderId={folder?.id ?? null} header={header} emptyText={emptyText} />
      )}
    </View>
  );
}

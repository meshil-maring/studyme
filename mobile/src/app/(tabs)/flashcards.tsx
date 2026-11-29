import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ActionSheet } from '@/components/ui/action-sheet';
import { FormModal, type FormField } from '@/components/ui/form-modal';
import { HeaderHomeButton } from '@/components/ui/header-home-button';
import { ScreenTip } from '@/components/ui/screen-tip';
import { SearchBox } from '@/components/ui/search-box';
import { SortButton } from '@/components/ui/sort-button';
import { ViewSwitch } from '@/components/ui/view-switch';
import { DeckBadge, EmptyState, Icon, IconButton, plural, RatingBadge, useColors } from '@/components/ui';
import { searchCards } from '@/data/cards';
import { createDeck, deleteDeck, listDecks, updateDeck } from '@/data/decks';
import type { ViewLayout } from '@/data/settings';
import type { DeckWithCount, FavoriteCard } from '@/data/types';
import { useRefocus } from '@/hooks/use-refocus';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { useGrid } from '@/hooks/use-grid';
import { useSortOrder } from '@/hooks/use-sort-order';
import { useViewLayout } from '@/hooks/use-view-layout';
import { snippet } from '@/lib/notes';
import { ratingOf } from '@/lib/revision';
import { sortDecks } from '@/lib/sort';
import { confirm } from '@/lib/confirm';

const DECK_FIELDS: FormField[] = [
  { key: 'name', label: 'Name', placeholder: 'e.g. Biology – Cells', required: true },
  {
    key: 'description',
    label: 'Description',
    placeholder: 'What is this deck about?',
    multiline: true,
  },
];

type FormState = { mode: 'closed' } | { mode: 'create' } | { mode: 'edit'; deck: DeckWithCount };

/**
 * The Flashcards tab: all decks. Opening /flashcards?new=deck shows the new-deck form.
 * It fills the screen (no bottom bar, see components/ui/tab-bar.tsx), with a back button to Home.
 */
export default function FlashcardsScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ new?: string }>();
  const [decks, setDecks] = useState<DeckWithCount[] | null>(null); // null = loading
  const [form, setForm] = useState<FormState>({ mode: 'closed' });
  const [query, setQuery] = useState('');
  const [view, setView] = useViewLayout('decks');
  const { columns, pageWidth } = useGrid(view);
  const [sort, setSort] = useSortOrder('decks');
  // In grid and compact views, Edit and Delete are behind each deck's ⋮.
  const [menuFor, setMenuFor] = useState<DeckWithCount | null>(null);

  const refresh = useCallback(async () => {
    setDecks(await listDecks(db));
  }, [db]);

  // Reload whenever this screen comes back into view.
  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );
  useReloadAfterSync(refresh);

  // "New deck" from the + menu or the Home screen: open the form once per request,
  // then clear the param so it can be asked for again.
  const [seenNew, setSeenNew] = useState<string | undefined>(undefined);
  if (params.new !== seenNew) {
    setSeenNew(params.new);
    if (params.new === 'deck') setForm({ mode: 'create' });
  }
  useEffect(() => {
    if (params.new) router.setParams({ new: undefined });
  }, [params.new]);

  async function handleSave(values: Record<string, string>) {
    const input = { name: values.name, description: values.description };
    if (form.mode === 'create') {
      await createDeck(db, input);
    } else if (form.mode === 'edit') {
      await updateDeck(db, form.deck.id, input);
    }
    setForm({ mode: 'closed' });
    await refresh();
  }

  async function handleDelete(deck: DeckWithCount) {
    const ok = await confirm(
      'Delete deck?',
      `"${deck.name}" and its ${deck.cardCount} card(s) will be deleted.`,
    );
    if (!ok) return;
    await deleteDeck(db, deck.id);
    await refresh();
  }

  const list = sortDecks(decks ?? [], sort);
  const totalCards = list.reduce((sum, d) => sum + d.cardCount, 0);
  const searching = query.trim().length > 0 && list.length > 0;

  return (
    <View className="flex-1 bg-page" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
      {/* The title and search box stay put; only the list under them changes while searching
          (so the search box keeps the keyboard). */}
      <View className={`w-full ${searching ? 'max-w-3xl' : pageWidth} gap-4 self-center px-5 pt-4`}>
        <View className="flex-row items-center justify-between gap-2">
          <View className="-ml-2">
            <HeaderHomeButton />
          </View>
          <View className="flex-1">
            <Text className="text-3xl font-extrabold text-ink">Flashcards</Text>
            {list.length > 0 ? (
              <Text className="mt-0.5 text-base text-muted">
                {plural(list.length, 'deck')} · {plural(totalCards, 'card')}
              </Text>
            ) : null}
          </View>
          <Pressable
            onPress={() => setForm({ mode: 'create' })}
            accessibilityRole="button"
            className="flex-row items-center gap-1.5 rounded-2xl bg-primary px-4 py-3 active:bg-primary-dark"
          >
            <Icon name="add" size={20} color={colors.white} />
            <Text className="text-base font-bold text-white">New deck</Text>
          </Pressable>
        </View>
        {list.length > 0 ? (
          <SearchBox value={query} onChangeText={setQuery} placeholder="Search decks and cards" />
        ) : null}
      </View>
      {searching ? (
        <SearchResults query={query} decks={list} />
      ) : (
        <FlatList
          // A list can't change its number of columns, so each view gets its own.
          key={view === 'grid' ? `grid-${columns}` : view}
          numColumns={view === 'grid' ? columns : 1}
          // The cells pad the tiles apart; this keeps the outer edges in line with the rest.
          columnWrapperStyle={view === 'grid' ? { marginHorizontal: -6 } : undefined}
          data={list}
          keyExtractor={(deck) => deck.id}
          contentContainerClassName={`w-full ${pageWidth} self-center gap-3 px-5 pb-8 pt-4`}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View className="mb-2">
              {list.length > 0 ? <ScreenTip id="flashcards" className="mb-3" /> : null}

              {list.some((d) => d.cardCount > 0) ? (
                <Pressable
                  onPress={() => router.push('/new-revision')}
                  accessibilityRole="button"
                  className="mb-2 flex-row items-center gap-4 rounded-3xl bg-primary p-4 active:bg-primary-dark"
                >
                  <View className="h-12 w-12 items-center justify-center rounded-2xl bg-white/15">
                    <Icon name="git-merge-outline" size={24} color={colors.white} />
                  </View>
                  <View className="flex-1">
                    <Text className="text-lg font-bold text-white">Create revision</Text>
                    <Text className="text-sm text-white/75">Mix several decks into one session</Text>
                  </View>
                  <Icon name="chevron-forward" size={20} color={colors.white} />
                </Pressable>
              ) : null}

              {list.some((d) => d.cardCount > 0) ? (
                <Pressable
                  onPress={() => router.push('/favorites')}
                  accessibilityRole="button"
                  className="mb-2 flex-row items-center gap-4 rounded-3xl border border-line bg-card p-4 active:bg-surface"
                >
                  <View className="h-12 w-12 items-center justify-center rounded-2xl bg-warning/20">
                    <Icon name="star" size={24} color={colors.warning} />
                  </View>
                  <View className="flex-1">
                    <Text className="text-lg font-bold text-ink">Favourites</Text>
                    <Text className="text-sm text-muted">Your starred cards from every deck</Text>
                  </View>
                  <Icon name="chevron-forward" size={20} color={colors.muted} />
                </Pressable>
              ) : null}

              {list.length > 0 ? (
                <View className="mt-2 flex-row items-center justify-between px-1">
                  <Text className="text-lg font-extrabold text-ink">Decks</Text>
                  <View className="flex-shrink flex-row items-center gap-2">
                    <SortButton area="decks" value={sort} onChange={setSort} />
                    <ViewSwitch value={view} onChange={setView} />
                  </View>
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            decks === null ? undefined : (
              <EmptyState
                icon="layers-outline"
                title="No decks yet"
                text="Create your first deck to start adding flashcards."
              />
            )
          }
          renderItem={({ item: deck }) =>
            view === 'grid' ? (
              <View style={{ width: `${100 / columns}%`, paddingHorizontal: 6 }}>
                <DeckTile deck={deck} view={view} onMenu={() => setMenuFor(deck)} />
              </View>
            ) : view === 'compact' ? (
              <DeckTile deck={deck} view={view} onMenu={() => setMenuFor(deck)} />
            ) : (
              <Pressable
                onPress={() => router.push({ pathname: '/deck/[id]', params: { id: deck.id } })}
                className="flex-row items-center gap-4 rounded-3xl bg-surface p-4 active:bg-line"
              >
                <DeckBadge name={deck.name} size={56} />
                <View className="flex-1">
                  <Text className="text-lg font-bold text-ink" numberOfLines={1}>
                    {deck.name}
                  </Text>
                  <Text className="text-sm text-muted" numberOfLines={1}>
                    {deck.description ? `${plural(deck.cardCount, 'card')} · ${deck.description}` : plural(deck.cardCount, 'card')}
                  </Text>
                  <View className="mt-1 flex-row">
                    <IconButton icon="create-outline" label="Edit deck" onPress={() => setForm({ mode: 'edit', deck })} />
                    <IconButton icon="trash-outline" label="Delete deck" tone="danger" onPress={() => handleDelete(deck)} />
                  </View>
                </View>
                {deck.cardCount > 0 ? (
                  <Pressable
                    onPress={() => router.push({ pathname: '/study/[id]', params: { id: deck.id } })}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={`Study ${deck.name}`}
                    className="h-12 w-12 items-center justify-center rounded-full bg-cta active:bg-cta-dark"
                  >
                    <Icon name="play" size={22} color={colors.white} />
                  </Pressable>
                ) : null}
              </Pressable>
            )
          }
        />
      )}

      <ActionSheet
        visible={menuFor !== null}
        title={menuFor?.name ?? ''}
        onClose={() => setMenuFor(null)}
        actions={
          menuFor
            ? [
                { icon: 'create-outline', label: 'Edit deck', onPress: () => setForm({ mode: 'edit', deck: menuFor }) },
                { icon: 'trash-outline', label: 'Delete deck', tone: 'danger', onPress: () => handleDelete(menuFor) },
              ]
            : []
        }
      />

      <FormModal
        visible={form.mode !== 'closed'}
        title={form.mode === 'edit' ? 'Edit deck' : 'New deck'}
        fields={DECK_FIELDS}
        initialValues={
          form.mode === 'edit' ? { name: form.deck.name, description: form.deck.description } : {}
        }
        onCancel={() => setForm({ mode: 'closed' })}
        onSave={handleSave}
      />
    </View>
  );
}

/** A deck in grid or compact view: tap to open it, with Study and ⋮ beside it. */
function DeckTile({ deck, view, onMenu }: { deck: DeckWithCount; view: Exclude<ViewLayout, 'list'>; onMenu: () => void }) {
  const colors = useColors();
  const grid = view === 'grid';
  // The buttons sit beside the deck's button, not inside it: on the web a button inside a button is invalid.
  const actions = (
    <View className={`flex-row items-center ${grid ? 'justify-between px-2 pb-2' : 'gap-1 pr-2'}`}>
      <Pressable
        onPress={onMenu}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={`More for ${deck.name}`}
        className="h-10 w-10 items-center justify-center rounded-full active:bg-card"
      >
        <Icon name="ellipsis-vertical" size={20} color={colors.muted} />
      </Pressable>
      {deck.cardCount > 0 ? (
        <Pressable
          onPress={() => router.push({ pathname: '/study/[id]', params: { id: deck.id } })}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`Study ${deck.name}`}
          className="h-10 w-10 items-center justify-center rounded-full bg-cta active:bg-cta-dark"
        >
          <Icon name="play" size={18} color={colors.white} />
        </Pressable>
      ) : null}
    </View>
  );

  return (
    <View
      className={`rounded-2xl bg-surface ${grid ? '' : 'flex-row items-center'}`}
      style={grid ? { flexGrow: 1 } : undefined}
    >
      <Pressable
        onPress={() => router.push({ pathname: '/deck/[id]', params: { id: deck.id } })}
        accessibilityRole="button"
        className={`flex-1 rounded-2xl active:bg-line ${grid ? 'gap-2 p-3' : 'flex-row items-center gap-3 py-2 pl-3 pr-1'}`}
      >
        <DeckBadge name={deck.name} size={grid ? 48 : 32} />
        <Text className={`text-base font-bold text-ink ${grid ? '' : 'flex-1'}`} numberOfLines={grid ? 2 : 1}>
          {deck.name}
        </Text>
        <Text className="text-sm text-muted" numberOfLines={1}>
          {plural(deck.cardCount, 'card')}
        </Text>
      </Pressable>
      {actions}
    </View>
  );
}

/** Decks whose name or description matches, then cards from every deck whose question or answer does. */
function SearchResults({ query, decks }: { query: string; decks: DeckWithCount[] }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const [cards, setCards] = useState<FavoriteCard[] | null>(null); // null = searching

  useEffect(() => {
    let current = true;
    // Wait for a pause in typing so every key press doesn't run a search.
    const timer = setTimeout(() => {
      searchCards(db, query).then((found) => {
        if (current) setCards(found);
      });
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [db, query]);

  const searchAgain = useCallback(() => searchCards(db, query).then(setCards), [db, query]);
  useRefocus(searchAgain);
  useReloadAfterSync(searchAgain);

  const q = query.trim().toLowerCase();
  const matchingDecks = decks.filter(
    (d) => d.name.toLowerCase().includes(q) || d.description.toLowerCase().includes(q),
  );

  if (cards !== null && matchingDecks.length === 0 && cards.length === 0) {
    return (
      <View className="w-full max-w-3xl self-center px-5 pt-4">
        <EmptyState icon="search" title="Nothing found" text={`No decks or cards match "${query.trim()}".`} />
      </View>
    );
  }

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="w-full max-w-3xl self-center gap-2 px-5 pb-8 pt-4"
    >
      {matchingDecks.length > 0 ? (
        <Text className="mb-1 text-xs font-bold uppercase tracking-wider text-muted">
          Decks · {matchingDecks.length}
        </Text>
      ) : null}
      {matchingDecks.map((deck) => (
        <Pressable
          key={deck.id}
          onPress={() => router.push({ pathname: '/deck/[id]', params: { id: deck.id } })}
          accessibilityRole="button"
          className="flex-row items-center gap-3 rounded-2xl bg-surface p-3 active:bg-line"
        >
          <DeckBadge name={deck.name} size={44} />
          <View className="flex-1">
            <Text className="text-base font-bold text-ink" numberOfLines={1}>
              {deck.name}
            </Text>
            <Text className="text-sm text-muted" numberOfLines={1}>
              {deck.description ? `${plural(deck.cardCount, 'card')} · ${deck.description}` : plural(deck.cardCount, 'card')}
            </Text>
          </View>
          <Icon name="chevron-forward" size={20} color={colors.muted} />
        </Pressable>
      ))}

      {cards && cards.length > 0 ? (
        <Text className={`mb-1 text-xs font-bold uppercase tracking-wider text-muted ${matchingDecks.length > 0 ? 'mt-4' : ''}`}>
          Cards · {cards.length}
        </Text>
      ) : null}
      {(cards ?? []).map((card) => (
        <Pressable
          key={card.id}
          // Open the deck already searched for this, so the card is easy to spot.
          onPress={() => router.push({ pathname: '/deck/[id]', params: { id: card.deckId, q: query.trim() } })}
          accessibilityRole="button"
          className="gap-1 rounded-2xl border border-line bg-card p-3 active:bg-surface"
        >
          <View className="flex-row items-center gap-2">
            <Icon name="layers-outline" size={14} color={colors.muted} />
            <Text className="flex-1 text-xs font-semibold text-muted" numberOfLines={1}>
              {card.deckName}
            </Text>
            <RatingBadge rating={ratingOf(card)} />
            {card.favoritedAt !== null ? <Icon name="star" size={16} color={colors.warning} /> : null}
          </View>
          <Text className="text-base font-medium text-ink" numberOfLines={2}>
            {card.front}
          </Text>
          <Text className="text-sm text-muted" numberOfLines={2}>
            {snippet(card.back, query)}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

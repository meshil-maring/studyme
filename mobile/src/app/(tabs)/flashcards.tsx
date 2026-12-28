import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MathText } from '@/components/ui/math-text';
import { spokenMath } from '@/lib/plain-math';
import { ActionSheet } from '@/components/ui/action-sheet';
import { DetailsSheet, historyDetails, type Detail } from '@/components/ui/details-sheet';
import { FileIcon } from '@/components/ui/file-icon';
import { FormModal, type FormField } from '@/components/ui/form-modal';
import { HeaderHomeButton } from '@/components/ui/header-home-button';
import { TopBar, TopBarAction, TopBarTitle } from '@/components/ui/nav';
import { ScreenTip } from '@/components/ui/screen-tip';
import { SearchBox } from '@/components/ui/search-box';
import { SortButton } from '@/components/ui/sort-button';
import { ViewSwitch } from '@/components/ui/view-switch';
import { Button, DeckBadge, EmptyState, Icon, IconButton, plural, RatingBadge, useColors, type IconName } from '@/components/ui';
import { listRecallCards, searchCards } from '@/data/cards';
import { duplicateDeck } from '@/data/copy';
import { createDeck, deleteDeck, listDecks, updateDeck } from '@/data/decks';
import type { ViewLayout } from '@/data/settings';
import { TRASH_DAYS } from '@/data/trash';
import type { DeckWithCount, FavoriteCard } from '@/data/types';
import { useRefocus } from '@/hooks/use-refocus';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { useGrid } from '@/hooks/use-grid';
import { useSortOrder } from '@/hooks/use-sort-order';
import { useViewLayout } from '@/hooks/use-view-layout';
import { deckEditedAt, fullDate } from '@/lib/details';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { snippet } from '@/lib/notes';
import { isRecallDue, recallWhen } from '@/lib/recall';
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
  const { columns: cardColumns, pageWidth } = useGrid(view);
  // Icons are small, so one more fits in a row than with cards.
  const columns = cardColumns + 1;
  const [sort, setSort] = useSortOrder('decks');
  // A deck's actions: behind ⋮ in grid and compact views, or press and hold it.
  const [menuFor, setMenuFor] = useState<DeckWithCount | null>(null);

  const [detailsFor, setDetailsFor] = useState<DeckWithCount | null>(null);

  // Cards waiting for their "Recall me" time, for the Recall bar.
  const [recalls, setRecalls] = useState<FavoriteCard[]>([]);

  const refresh = useCallback(async () => {
    const [nextDecks, nextRecalls] = await Promise.all([listDecks(db), listRecallCards(db)]);
    setDecks(nextDecks);
    setRecalls(nextRecalls);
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
      `"${deck.name}"${deck.cardCount > 0 ? ` and its ${plural(deck.cardCount, 'card')}` : ''} will be moved to the recycle bin. ` +
        `You can restore it from there for ${TRASH_DAYS} days.`,
    );
    if (!ok) return;
    await deleteDeck(db, deck.id);
    await refresh();
  }

  async function handleCopy(deck: DeckWithCount) {
    await duplicateDeck(db, deck.id);
    await refresh();
  }

  const list = sortDecks(decks ?? [], sort);
  const totalCards = list.reduce((sum, d) => sum + d.cardCount, 0);
  const searching = query.trim().length > 0 && list.length > 0;

  return (
    <View className="flex-1 bg-page" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
      {/* The title and search box stay put; only the list under them changes while searching
          (so the search box keeps the keyboard). */}
      <TopBar width={searching ? 'max-w-3xl' : pageWidth}>
        <View className="-ml-3">
          <HeaderHomeButton />
        </View>
        <TopBarTitle>Flashcards</TopBarTitle>
        <IconButton icon="trash-outline" label="Open the recycle bin" onPress={() => router.push('/bin')} />
        <TopBarAction label="New deck" onPress={() => setForm({ mode: 'create' })} />
      </TopBar>
      {list.length > 0 ? (
        <View className={`w-full ${searching ? 'max-w-3xl' : pageWidth} self-center px-5 pt-4`}>
          <SearchBox value={query} onChangeText={setQuery} placeholder="Search decks and cards" />
        </View>
      ) : null}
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

              {/* Three tiles, one row: mix decks, starred cards, and cards asked back with Recall me. */}
              {list.some((d) => d.cardCount > 0) || recalls.length > 0 ? (
                <View className="mb-2 flex-row gap-2.5">
                  <Shortcut
                    icon="git-merge-outline"
                    title="Create revision"
                    text="Mix decks"
                    tone="primary"
                    onPress={() => router.push('/new-revision')}
                  />
                  <Shortcut
                    icon="star"
                    title="Favourites"
                    text="Starred cards"
                    tone="warning"
                    onPress={() => router.push('/favorites')}
                  />
                  <RecallShortcut cards={recalls} />
                </View>
              ) : null}

              {list.length > 0 ? (
                <View className="mt-2 flex-row items-center justify-between px-1">
                  <View className="flex-row items-center gap-2">
                    <Text className="text-lg font-extrabold text-ink">Decks</Text>
                    <View
                      accessibilityLabel={`${plural(list.length, 'deck')}, ${plural(totalCards, 'card')}`}
                      className="rounded-full bg-primary-soft px-2.5 py-0.5"
                    >
                      <Text className="text-xs font-bold text-primary">{list.length}</Text>
                    </View>
                  </View>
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
                text="Create your first deck to start adding flashcards, or bring yours from AnkiDroid."
                action={
                  <Button label="Import from AnkiDroid" icon="download-outline" variant="secondary" onPress={() => router.push('/anki-import')} />
                }
              />
            )
          }
          ListFooterComponent={
            list.length > 0 ? (
              <Pressable
                onPress={() => router.push('/anki-import')}
                accessibilityRole="button"
                className="mt-2 flex-row items-center justify-center gap-2 rounded-2xl border border-dashed border-line p-4 active:bg-surface"
              >
                <Icon name="download-outline" size={18} color={colors.primary} />
                <Text className="text-sm font-semibold text-primary">Import from AnkiDroid</Text>
              </Pressable>
            ) : undefined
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
                onLongPress={() => setMenuFor(deck)}
                className="flex-row items-center gap-4 rounded-3xl bg-surface p-4 active:bg-line"
              >
                <FileIcon kind="deck" size={56} />
                <View className="flex-1">
                  <Text className="text-lg font-bold text-ink" numberOfLines={1}>
                    {deck.name}
                  </Text>
                  <Text className="text-sm text-muted" numberOfLines={1}>
                    {deck.description ? `${plural(deck.cardCount, 'card')} · ${deck.description}` : plural(deck.cardCount, 'card')}
                  </Text>
                  <View className="mt-1 flex-row">
                    <IconButton icon="information-circle-outline" label="Deck details" onPress={() => setDetailsFor(deck)} />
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
                ...(menuFor.cardCount > 0
                  ? [{ icon: 'play' as const, label: 'Study', onPress: () => router.push({ pathname: '/study/[id]', params: { id: menuFor.id } }) }]
                  : []),
                { icon: 'information-circle-outline', label: 'Details', onPress: () => setDetailsFor(menuFor) },
                { icon: 'copy-outline', label: 'Make a copy', onPress: () => handleCopy(menuFor) },
                { icon: 'create-outline', label: 'Edit deck', onPress: () => setForm({ mode: 'edit', deck: menuFor }) },
                { icon: 'trash-outline', label: 'Delete deck', tone: 'danger', onPress: () => handleDelete(menuFor) },
              ]
            : []
        }
      />

      <DetailsSheet
        visible={detailsFor !== null}
        title={detailsFor?.name ?? ''}
        details={detailsFor ? deckDetails(detailsFor) : []}
        item={detailsFor ? { kind: 'deck', id: detailsFor.id } : undefined}
        onClose={() => setDetailsFor(null)}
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

function deckDetails(deck: DeckWithCount): Detail[] {
  return [
    { label: 'Cards', value: String(deck.cardCount) },
    ...historyDetails({ ...deck, updatedAt: deckEditedAt(deck) }),
    { label: 'Last studied', value: deck.lastStudiedAt ? fullDate(deck.lastStudiedAt) : 'Never' },
    { label: 'Time studied', value: deck.studySeconds > 0 ? formatStudyTotal(deck.studySeconds) : null },
    { label: 'Description', value: deck.description },
  ];
}

/** One of the two tiles above the decks. */
function Shortcut({
  icon,
  title,
  text,
  tone,
  badge,
  accessibilityLabel,
  onPress,
}: {
  icon: IconName;
  title: string;
  text: string;
  tone: 'primary' | 'warning' | 'recall' | 'ready';
  /** A count on the icon's corner, e.g. cards ready now. */
  badge?: number;
  accessibilityLabel?: string;
  onPress: () => void;
}) {
  const colors = useColors();
  const look = {
    primary: { tile: 'border-primary/40 bg-primary-soft active:border-primary', icon: 'bg-primary', color: colors.white },
    warning: { tile: 'border-line bg-card active:bg-surface', icon: 'bg-warning/20', color: colors.warning },
    recall: { tile: 'border-line bg-card active:bg-surface', icon: 'bg-primary-soft', color: colors.primary },
    // Cards are waiting: the tile asks to be tapped.
    ready: { tile: 'border-cta/50 bg-card active:bg-surface', icon: 'bg-cta', color: colors.white },
  }[tone];
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? `${title}. ${text}`}
      className={`flex-1 gap-2.5 rounded-3xl border p-3 ${look.tile}`}
    >
      <View className="flex-row items-start justify-between">
        <View className={`h-11 w-11 items-center justify-center rounded-2xl ${look.icon}`}>
          <Icon name={icon} size={22} color={look.color} />
        </View>
        {badge ? (
          <View className="min-w-6 items-center rounded-full bg-cta px-2 py-0.5">
            <Text className="text-xs font-bold text-white">{badge}</Text>
          </View>
        ) : (
          <Icon name="chevron-forward" size={16} color={colors.muted} />
        )}
      </View>
      <View>
        {/* Two lines at most, so "Create revision" fits a narrow phone without being cut. */}
        <Text className="text-[15px] font-bold leading-5 text-ink" numberOfLines={2}>
          {title}
        </Text>
        <Text className="mt-0.5 text-xs text-muted" numberOfLines={1}>
          {text}
        </Text>
      </View>
    </Pressable>
  );
}

/** Cards picked with "Recall me": how many are ready, or when the next one comes back. */
function RecallShortcut({ cards }: { cards: FavoriteCard[] }) {
  const now = new Date();
  const ready = cards.filter((c) => isRecallDue(c.recallAt, now)).length;
  const next = cards.find((c) => !isRecallDue(c.recallAt, now));
  const text =
    ready > 0
      ? `${ready} ready now`
      : next?.recallAt
        ? `Next ${recallWhen(new Date(next.recallAt), now)}`
        : 'See cards again';
  return (
    <Shortcut
      icon="alarm-outline"
      title="Recall me"
      text={text}
      tone={ready > 0 ? 'ready' : 'recall'}
      badge={ready > 0 ? ready : undefined}
      accessibilityLabel={`Recall me. ${cards.length === 0 ? 'Tap Recall me while studying to see a card again later' : text}`}
      onPress={() => router.push('/recall')}
    />
  );
}

/** A deck in grid or compact view: tap to open it, ⋮ or press and hold for its actions. */
function DeckTile({ deck, view, onMenu }: { deck: DeckWithCount; view: Exclude<ViewLayout, 'list'>; onMenu: () => void }) {
  const colors = useColors();
  const grid = view === 'grid';
  // The buttons sit beside the deck's button, not inside it: on the web a button inside a button is invalid.
  const more = (
    <Pressable
      onPress={onMenu}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={`More for ${deck.name}`}
      className={`h-10 w-10 items-center justify-center rounded-full active:bg-card ${grid ? 'absolute right-0 top-0' : ''}`}
    >
      <Icon name="ellipsis-vertical" size={20} color={colors.muted} />
    </Pressable>
  );

  return (
    <View
      className={`rounded-2xl ${grid ? '' : 'flex-row items-center bg-surface'}`}
      style={grid ? { flexGrow: 1 } : undefined}
    >
      <Pressable
        onPress={() => router.push({ pathname: '/deck/[id]', params: { id: deck.id } })}
        onLongPress={onMenu}
        accessibilityRole="button"
        className={`flex-1 rounded-2xl active:bg-line ${grid ? 'items-center gap-1 px-1 py-3' : 'flex-row items-center gap-3 py-3 pl-3 pr-1'}`}
      >
        <FileIcon kind="deck" size={grid ? 96 : 40} />
        <Text className={`text-base font-bold text-ink ${grid ? 'text-center' : 'flex-1'}`} numberOfLines={grid ? 2 : 1}>
          {deck.name}
        </Text>
        <Text className="text-sm text-muted" numberOfLines={1}>
          {plural(deck.cardCount, 'card')}
        </Text>
      </Pressable>
      {more}
      {!grid && deck.cardCount > 0 ? (
        <Pressable
          onPress={() => router.push({ pathname: '/study/[id]', params: { id: deck.id } })}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`Study ${deck.name}`}
          className="ml-2 mr-3 h-10 w-10 items-center justify-center rounded-full bg-cta active:bg-cta-dark"
        >
          <Icon name="play" size={18} color={colors.white} />
        </Pressable>
      ) : null}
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
          <MathText className="text-base font-medium text-ink" numberOfLines={2}>
            {card.front}
          </MathText>
          <Text className="text-sm text-muted" numberOfLines={2}>
            {snippet(spokenMath(card.back), query)}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

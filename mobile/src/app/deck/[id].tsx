import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { BackHandler, Pressable, SectionList, Text, View } from 'react-native';

import { WhenSheet } from '@/components/calendar/when-sheet';
import { CardTile } from '@/components/cards/card-tile';
import { AutoNextPicker, autoNextLabel, autoNextShort } from '@/components/study/auto-next-picker';
import { ActionSheet, type SheetAction } from '@/components/ui/action-sheet';
import { DetailsSheet, historyDetails, type Detail } from '@/components/ui/details-sheet';
import { FilterButton, FilterChip } from '@/components/ui/filter-sheet';
import { FormModal } from '@/components/ui/form-modal';
import { ScreenTip } from '@/components/ui/screen-tip';
import { MathText } from '@/components/ui/math-text';
import { RichText, useNoteFont } from '@/components/ui/rich-text';
import { PasteBar } from '@/components/ui/paste-bar';
import { SearchBox } from '@/components/ui/search-box';
import { SelectBarButton, Tick } from '@/components/ui/select-mode';
import { SortButton } from '@/components/ui/sort-button';
import { ViewSwitch } from '@/components/ui/view-switch';
import { Button, EmptyState, Fab, Icon, IconButton, plural, RatingBadge, ratingColors, ratingIcons, SubjectIcon, type IconName, useColors } from '@/components/ui';
import { listAttachmentsForCards } from '@/data/attachments';
import { createGroup, deleteGroup, listGroups, moveGroup, renameGroup } from '@/data/card-groups';
import {
  deleteCard,
  deleteCards,
  listCards,
  moveCardsToDeck,
  setCardGroup,
  setCardsGroup,
  setFavorite,
  setFavorites,
  setRecall,
} from '@/data/cards';
import { copyCards } from '@/data/copy';
import { getDeck, listDecks } from '@/data/decks';
import {
  AUTO_NEXT_OPTIONS,
  getAutoNext,
  getAutoNextPauseOnAnswer,
  getLastCustomAutoNext,
  setAutoNext,
  setAutoNextPauseOnAnswer,
  setLastCustomAutoNext,
} from '@/data/settings';
import { TRASH_DAYS } from '@/data/trash';
import type { Attachment, AttachmentKind, Card, CardGroup, Deck, DeckWithCount } from '@/data/types';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { cardsInGroup, sectionCards, type CardSection } from '@/lib/card-groups';
import { confirm } from '@/lib/confirm';
import { setClip, useClip, type ClipMode } from '@/lib/clipboard';
import { fullDate } from '@/lib/details';
import { snippet } from '@/lib/notes';
import { cardMatches, filterCards, RATING_FILTERS, RATING_LABELS, ratingOf, type RatingFilter } from '@/lib/revision';
import { sortCards } from '@/lib/sort';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { useGrid } from '@/hooks/use-grid';
import { useSortOrder } from '@/hooks/use-sort-order';
import { useViewLayout } from '@/hooks/use-view-layout';
import { refreshRecallAlerts } from '@/services/notifications';

const KIND_ICONS: Record<AttachmentKind, IconName> = {
  image: 'image-outline',
  pdf: 'document-text-outline',
  audio: 'musical-notes-outline',
};

export default function DeckScreen() {
  const colors = useColors();
  const font = useNoteFont();
  // q: opened from a search on the Flashcards tab, so start with that search filled in.
  const { id, q } = useLocalSearchParams<{ id: string; q?: string }>();
  const db = useSQLiteContext();
  const [deck, setDeck] = useState<Deck | null | undefined>(undefined); // undefined = loading
  const [cards, setCards] = useState<Card[]>([]);
  const [attachments, setAttachments] = useState<Map<string, Attachment[]>>(new Map());
  // Answers stay hidden (so you can test yourself) until you tap to show them.
  const [shownAnswers, setShownAnswers] = useState<Set<string>>(new Set());
  // Seconds per card before study moves on by itself (0 = off).
  const [autoNext, setAutoNextState] = useState(0);
  const [pickingTime, setPickingTime] = useState(false);
  const [recentCustom, setRecentCustom] = useState(0);
  const [pauseOnAnswer, setPauseOnAnswer] = useState(false);
  const [groups, setGroups] = useState<CardGroup[]>([]);
  // Groups folded shut, so only their heading shows ('none' = the cards in no group).
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // The group form: null = closed, 'new' = making a group, 'new-picked' = a group for the
  // selected cards, else the group being renamed.
  const [groupForm, setGroupForm] = useState<'new' | 'new-picked' | CardGroup | null>(null);
  const [groupMenu, setGroupMenu] = useState<CardGroup | null>(null);
  const [movingCard, setMovingCard] = useState<Card | null>(null);
  const [view, setView] = useViewLayout('cards');
  const { columns, pageWidth } = useGrid(view);
  const [sort, setSort] = useSortOrder('cards');
  // The card whose ⋮ menu is open (grid and compact views).
  const [cardMenu, setCardMenu] = useState<Card | null>(null);
  const [detailsFor, setDetailsFor] = useState<Card | null>(null);
  // "Recall me" at a day and time picked: these cards come back then, with a reminder.
  const [recallFor, setRecallFor] = useState<Card[] | null>(null);
  const clip = useClip();
  // Narrowing the list: words to find, and which ratings / favourites to show (none picked = all).
  const [query, setQuery] = useState(q ?? '');
  const [ratingFilter, setRatingFilter] = useState<Set<RatingFilter>>(new Set());
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  // Select mode (press and hold a card): tick several cards, then study, group, move, star or delete them.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pickedSheet, setPickedSheet] = useState<'group' | 'move' | 'more' | null>(null);
  const [otherDecks, setOtherDecks] = useState<DeckWithCount[]>([]);
  // The "Add card" menu: write it yourself, or make cards with StudyMe AI, ChatGPT or Claude.
  const [adding, setAdding] = useState(false);

  const refresh = useCallback(async () => {
    const [d, c, g, a, recent, pause] = await Promise.all([
      getDeck(db, id),
      listCards(db, id),
      listGroups(db, id),
      getAutoNext(db, id),
      getLastCustomAutoNext(db),
      getAutoNextPauseOnAnswer(db, id),
    ]);
    setDeck(d);
    setCards(c);
    setGroups(g);
    setAutoNextState(a);
    setRecentCustom(recent);
    setPauseOnAnswer(pause);
    setAttachments(await listAttachmentsForCards(db, c.map((card) => card.id)));
  }, [db, id]);

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );
  useReloadAfterSync(refresh);

  function openEditor(card?: Card, groupId?: string) {
    router.push({
      pathname: '/card-editor',
      params: card ? { deckId: id, cardId: card.id } : groupId ? { deckId: id, groupId } : { deckId: id },
    });
  }

  function toggleCollapsed(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function saveGroup(name: string) {
    const form = groupForm;
    setGroupForm(null);
    if (!name.trim() || form === null) return;
    if (form === 'new') await createGroup(db, id, name);
    else if (form === 'new-picked') {
      const groupId = await createGroup(db, id, name);
      await setCardsGroup(db, [...picked], groupId);
      stopSelecting();
    } else await renameGroup(db, form.id, name);
    await refresh();
  }

  async function handleDeleteGroup(group: CardGroup) {
    const ok = await confirm(
      'Delete group?',
      `"${group.name}" will be deleted. Its cards stay in the deck, under Other cards.`,
    );
    if (!ok) return;
    await deleteGroup(db, group.id);
    await refresh();
  }

  async function moveCardTo(card: Card, groupId: string | null) {
    await setCardGroup(db, card.id, groupId);
    await refresh();
  }

  function groupActions(group: CardGroup): SheetAction[] {
    const index = groups.findIndex((g) => g.id === group.id);
    const actions: SheetAction[] = [
      { icon: 'add-circle-outline', label: 'Add card to this group', tint: 'cta', onPress: () => openEditor(undefined, group.id) },
      { icon: 'create-outline', label: 'Rename group', tint: 'primary', onPress: () => setGroupForm(group) },
    ];
    if (cards.some((card) => card.groupId === group.id))
      actions.push({ icon: 'checkmark-circle-outline', label: 'Select its cards', tint: 'primary', onPress: () => selectGroup(group.id) });
    // Reordering is its own group.
    if (index > 0)
      actions.push({ icon: 'arrow-up', label: 'Move up', divider: true, onPress: () => moveGroup(db, group.id, -1).then(refresh) });
    if (index < groups.length - 1)
      actions.push({
        icon: 'arrow-down',
        label: 'Move down',
        divider: index === 0,
        onPress: () => moveGroup(db, group.id, 1).then(refresh),
      });
    actions.push({ icon: 'trash-outline', label: 'Delete group', tone: 'danger', onPress: () => handleDeleteGroup(group) });
    return actions;
  }

  function moveActions(card: Card): SheetAction[] {
    const actions: SheetAction[] = groups
      .filter((g) => g.id !== card.groupId)
      .map((g): SheetAction => ({ icon: 'folder-outline', label: g.name, tint: 'calm', onPress: () => moveCardTo(card, g.id) }));
    if (card.groupId && groups.some((g) => g.id === card.groupId))
      actions.push({ icon: 'remove-circle-outline', label: 'Out of its group', divider: actions.length > 0, onPress: () => moveCardTo(card, null) });
    return actions;
  }

  function startSelecting(card: Card) {
    setPicked(new Set([card.id]));
    setSelecting(true);
  }

  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setPicked(new Set());
  }, []);

  function togglePicked(cardId: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }

  /** Ticks every card in a group, or clears them all when they're all ticked already. */
  function togglePickedGroup(groupCards: Card[]) {
    setPicked((prev) => {
      const next = new Set(prev);
      const all = groupCards.every((card) => next.has(card.id));
      for (const card of groupCards) {
        if (all) next.delete(card.id);
        else next.add(card.id);
      }
      return next;
    });
  }

  /** Select mode with one group's cards ticked, ready to study, move or delete just them. */
  function selectGroup(groupId: string | null) {
    setPicked(new Set(cardsInGroup(groups, cards, groupId).map((card) => card.id)));
    setSelecting(true);
  }

  // Android's back button leaves select mode before it leaves the screen.
  useEffect(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      stopSelecting();
      return true;
    });
    return () => sub.remove();
  }, [selecting, stopSelecting]);

  /** The selected cards, in the deck's order. */
  function pickedCards(): Card[] {
    return cards.filter((card) => picked.has(card.id));
  }

  function studyPicked() {
    const ids = pickedCards().map((card) => card.id);
    stopSelecting();
    router.push({ pathname: '/study/[id]', params: { id, cards: ids.join(',') } });
  }

  async function groupPicked(groupId: string | null) {
    await setCardsGroup(db, [...picked], groupId);
    stopSelecting();
    await refresh();
  }

  async function openMoveSheet() {
    const decks = (await listDecks(db)) ?? [];
    setOtherDecks(decks.filter((d) => d.id !== id));
    setPickedSheet('move');
  }

  async function movePicked(target: DeckWithCount) {
    await moveCardsToDeck(db, [...picked], target.id);
    stopSelecting();
    await refresh();
  }

  /** Keeps the selected cards to paste into this or another deck. */
  function clipPicked(mode: ClipMode) {
    setClip({ type: 'cards', mode, cardIds: pickedCards().map((card) => card.id) });
    stopSelecting();
  }

  async function paste() {
    if (clip?.type !== 'cards') return;
    if (clip.mode === 'copy') await copyCards(db, clip.cardIds, id);
    else await moveCardsToDeck(db, clip.cardIds, id);
    setClip(null);
    await refresh();
  }

  async function favoritePicked(favorite: boolean) {
    await setFavorites(db, [...picked], favorite);
    stopSelecting();
    await refresh();
  }

  async function deletePicked() {
    const ok = await confirm(
      `Delete ${plural(picked.size, 'card')}?`,
      `${picked.size === 1 ? 'The selected card' : 'The selected cards'} will be moved to the recycle bin. ` +
        `You can restore ${picked.size === 1 ? 'it' : 'them'} from there for ${TRASH_DAYS} days.`,
    );
    if (!ok) return;
    await deleteCards(db, [...picked]);
    stopSelecting();
    await refresh();
  }

  /** The select-mode actions behind "More". */
  function moreActions(): SheetAction[] {
    const actions: SheetAction[] = [
      { icon: 'cut-outline', label: 'Cut', onPress: () => clipPicked('cut') },
      { icon: 'arrow-redo-outline', label: 'Move', tint: 'primary', onPress: openMoveSheet },
      {
        icon: pickedAreFavorites ? 'star' : 'star-outline',
        label: pickedAreFavorites ? 'Unstar' : 'Star',
        tint: 'warning',
        onPress: () => favoritePicked(!pickedAreFavorites),
      },
      { icon: 'alarm-outline', label: 'Recall me…', tint: 'cta', onPress: () => setRecallFor(pickedCards()) },
    ];
    // Edit and Details are about one card.
    const [only] = pickedCards();
    if (picked.size === 1 && only) {
      actions.push(
        {
          icon: 'create-outline',
          label: 'Edit',
          divider: true,
          onPress: () => {
            stopSelecting();
            openEditor(only);
          },
        },
        { icon: 'information-circle-outline', label: 'Details', onPress: () => setDetailsFor(only) },
      );
    }
    return actions;
  }

  function pickedGroupActions(): SheetAction[] {
    const actions: SheetAction[] = [
      { icon: 'add-circle-outline', label: 'New group…', tint: 'cta', onPress: () => setGroupForm('new-picked') },
      ...groups.map((g, i): SheetAction => ({ icon: 'folder-outline', label: g.name, tint: 'calm', divider: i === 0, onPress: () => groupPicked(g.id) })),
    ];
    if (pickedCards().some((card) => card.groupId && groups.some((g) => g.id === card.groupId)))
      actions.push({ icon: 'remove-circle-outline', label: 'Out of their group', divider: true, onPress: () => groupPicked(null) });
    return actions;
  }

  function cardActions(card: Card): SheetAction[] {
    const favorite = card.favoritedAt !== null;
    const actions: SheetAction[] = [
      { icon: 'create-outline', label: 'Edit card', tint: 'primary', onPress: () => openEditor(card) },
      {
        icon: favorite ? 'star' : 'star-outline',
        label: favorite ? 'Remove from favourites' : 'Add to favourites',
        tint: 'warning',
        onPress: () => toggleFavorite(card),
      },
      { icon: 'alarm-outline', label: card.recallAt ? 'Recall me: change when' : 'Recall me…', tint: 'cta', onPress: () => setRecallFor([card]) },
    ];
    if (card.recallAt) actions.push({ icon: 'close-circle-outline', label: 'Stop recalling it', onPress: () => void recallCards([card], null) });
    if (groups.length > 0)
      actions.push({ icon: 'folder-outline', label: 'Move to group', tint: 'calm', onPress: () => setMovingCard(card) });
    actions.push({ icon: 'information-circle-outline', label: 'Details', divider: true, onPress: () => setDetailsFor(card) });
    actions.push({ icon: 'trash-outline', label: 'Delete card', tone: 'danger', onPress: () => handleDelete(card) });
    return actions;
  }

  function toggleRatingFilter(rating: RatingFilter) {
    setRatingFilter((prev) => {
      const next = new Set(prev);
      if (next.has(rating)) next.delete(rating);
      else next.add(rating);
      return next;
    });
  }

  function clearFilters() {
    setQuery('');
    setRatingFilter(new Set());
    setFavoritesOnly(false);
  }

  function toggleAnswer(cardId: string) {
    setShownAnswers((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }

  /** Brings the cards back at `at` with a reminder ("Recall me"), or stops that (null). */
  async function recallCards(list: Card[], at: Date | null) {
    for (const card of list) await setRecall(db, card.id, at ? at.toISOString() : null);
    void refreshRecallAlerts(db, { ask: at !== null }).catch(() => undefined);
    if (selecting) stopSelecting();
    await refresh();
  }

  async function toggleFavorite(card: Card) {
    await setFavorite(db, card.id, card.favoritedAt === null);
    await refresh();
  }

  async function handleDelete(card: Card) {
    const question = snippet(card.front, '');
    const ok = await confirm(
      'Delete card?',
      `${question ? `"${question}"` : 'This card'} will be moved to the recycle bin. You can restore it from there for ${TRASH_DAYS} days.`,
    );
    if (!ok) return;
    await deleteCard(db, card.id);
    await refresh();
  }

  if (deck === undefined) {
    return <Stack.Screen options={{ title: '' }} />;
  }

  if (deck === null) {
    return (
      <View className="flex-1 justify-center bg-page">
        <Stack.Screen options={{ title: 'Not found' }} />
        <EmptyState
          icon="alert-circle-outline"
          title="Deck not found"
          text="This deck no longer exists."
        />
      </View>
    );
  }

  const grouped = groups.length > 0;
  const filtering = query.trim().length > 0 || ratingFilter.size > 0 || favoritesOnly;
  const shownCards = filtering
    ? filterCards(cards, { ratings: [...ratingFilter], favoritesOnly }).filter((card) => cardMatches(card, query))
    : cards;
  // Sorting is within each group; the groups keep their own order.
  const sections = sectionCards(groups, sortCards(shownCards, sort))
    // While filtering, leave out groups with nothing that matches.
    .filter((section) => !filtering || section.cards.length > 0)
    .map((section) => {
      const key = section.group?.id ?? 'none';
      // Each row of the list holds several cards in grid view, else one.
      const perRow = view === 'grid' ? columns : 1;
      const rows: Card[][] = [];
      if (!collapsed.has(key)) {
        for (let i = 0; i < section.cards.length; i += perRow) rows.push(section.cards.slice(i, i + perRow));
      }
      return { ...section, key, data: rows };
    });
  const allPicked = shownCards.length > 0 && shownCards.every((card) => picked.has(card.id));
  const pickedAreFavorites = picked.size > 0 && pickedCards().every((card) => card.favoritedAt !== null);

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen
        options={{
          title: deck.name,
          headerRight: () => (
            <IconButton
              icon="alarm-outline"
              label="Remind me to study this deck"
              onPress={() =>
                router.push({ pathname: '/calendar/reminder', params: { linkKind: 'deck', linkId: deck.id, linkTitle: deck.name } })
              }
            />
          ),
        }}
      />

      <SectionList
        sections={sections}
        keyExtractor={(row) => row.map((card) => card.id).join()}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName={`w-full ${pageWidth} self-center gap-3 px-4 pb-32 pt-2`}
        ListHeaderComponent={
          <View className="mb-2 gap-3">
            {/* The deck: a short blue panel with a card stacked behind it, so it stands apart from its cards. */}
            <View style={{ paddingBottom: 5 }}>
              <View className="absolute bottom-0 left-4 right-4 h-8 rounded-2xl bg-primary/35" />
              <View className="gap-3 overflow-hidden rounded-2xl bg-primary p-3.5 shadow-lg">
                <View pointerEvents="none" className="absolute h-36 w-36 rounded-full bg-white/10" style={{ right: -36, top: -48 }} />

                <View className="flex-row items-center gap-3">
                  <View className="h-12 w-12 items-center justify-center rounded-xl bg-white/15">
                    <SubjectIcon name={deck.name} size={24} color={colors.white} />
                  </View>
                  <View className="flex-1">
                    <Text className="text-xl font-extrabold text-white" numberOfLines={1}>
                      {deck.name}
                    </Text>
                    {deck.description ? (
                      <Text className="text-sm text-white/85" numberOfLines={2}>
                        {deck.description}
                      </Text>
                    ) : null}
                    <View className="flex-row flex-wrap gap-x-3">
                      <Stat icon="copy-outline" label={plural(cards.length, 'card')} />
                      <Stat
                        icon="time-outline"
                        label={deck.studySeconds > 0 ? `${formatStudyTotal(deck.studySeconds)} studied` : 'Not studied yet'}
                        accessibilityLabel={`Studied for ${formatStudyTotal(deck.studySeconds)}`}
                      />
                    </View>
                  </View>
                </View>

                {cards.length > 0 ? <RatingBar cards={cards} /> : null}

                {cards.length > 0 ? (
                  <View className="flex-row gap-2">
                    <Button
                      label="Study"
                      icon="play"
                      variant="cta"
                      className="flex-1"
                      onPress={() => router.push({ pathname: '/study/[id]', params: { id } })}
                    />
                    <Pressable
                      onPress={() => setPickingTime(true)}
                      accessibilityRole="button"
                      accessibilityLabel={`Time per card: ${autoNextLabel(autoNext)}`}
                      accessibilityHint="Choose how long each card stays before moving to the next"
                      className={`min-w-20 flex-row items-center justify-center gap-1.5 rounded-2xl px-3 ${
                        autoNext > 0 ? 'bg-card' : 'border border-white/30 bg-white/15 active:bg-white/25'
                      }`}
                    >
                      <Icon name="timer-outline" size={22} color={autoNext > 0 ? colors.primary : colors.white} />
                      <Text className={`text-sm font-bold ${autoNext > 0 ? 'text-primary' : 'text-white/85'}`}>
                        {autoNextShort(autoNext)}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}

                <Pressable
                  onPress={() => router.push({ pathname: '/card-coach', params: { deckId: id } })}
                  accessibilityRole="button"
                  accessibilityLabel="Flashcard coach: hard cards and AI help"
                  className="flex-row items-center justify-center gap-1.5 rounded-2xl border border-white/30 bg-white/15 py-2.5 active:bg-white/25"
                >
                  <Icon name="sparkles-outline" size={18} color={colors.white} />
                  <Text className="text-sm font-bold text-white">Flashcard coach</Text>
                </Pressable>
              </View>
            </View>

            {cards.length > 0 ? <ScreenTip id="deck" /> : null}
            {clip?.type === 'cards' && !selecting ? (
              <PasteBar what={plural(clip.cardIds.length, 'card')} mode={clip.mode} onPaste={paste} onCancel={() => setClip(null)} />
            ) : null}
            {selecting ? (
              <View className="flex-row items-center gap-2 rounded-2xl bg-primary-soft px-2 py-1.5">
                <Pressable
                  onPress={stopSelecting}
                  accessibilityRole="button"
                  accessibilityLabel="Stop selecting"
                  className="h-11 w-11 items-center justify-center rounded-full active:bg-card"
                >
                  <Icon name="close" size={24} color={colors.ink} />
                </Pressable>
                <Text className="flex-1 text-base font-bold text-ink">
                  {picked.size === 0 ? 'Tap cards to select' : `${picked.size} selected`}
                </Text>
                <Pressable
                  onPress={() => setPicked(new Set(allPicked ? [] : shownCards.map((card) => card.id)))}
                  accessibilityRole="button"
                  className="rounded-full px-3 py-2 active:bg-card"
                >
                  <Text className="text-base font-semibold text-primary">{allPicked ? 'Select none' : 'Select all'}</Text>
                </Pressable>
              </View>
            ) : (
              // One row for how the cards are listed; their count is on the panel above.
              <View className="flex-row items-center gap-2">
                {cards.length > 0 ? (
                  <>
                    <SortButton area="cards" value={sort} onChange={setSort} />
                    <ViewSwitch value={view} onChange={setView} />
                  </>
                ) : null}
                <View className="flex-1" />
                {cards.length > 0 ? (
                  <Pressable
                    onPress={() => {
                      setPicked(new Set());
                      setSelecting(true);
                    }}
                    hitSlop={{ top: 6, bottom: 6 }}
                    accessibilityRole="button"
                    accessibilityLabel="Select cards"
                    accessibilityHint={grouped ? 'Tick cards or whole groups to study, move or delete them' : 'Tick cards to study, move or delete them'}
                    className="h-9 flex-row items-center gap-1.5 rounded-full bg-primary-soft px-3 active:bg-primary/20"
                  >
                    <Icon name="checkmark-circle-outline" size={16} color={colors.primary} />
                    <Text className="text-sm font-semibold text-primary">Select</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => setGroupForm('new')}
                  hitSlop={{ top: 6, bottom: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel="New group"
                  accessibilityHint="Make a group to sort this deck's cards, like a chapter or topic"
                  className="h-9 flex-row items-center gap-1.5 rounded-full bg-primary-soft px-3 active:bg-primary/20"
                >
                  <Icon name="folder-open-outline" size={16} color={colors.primary} />
                  <Text className="text-sm font-semibold text-primary">New group</Text>
                </Pressable>
              </View>
            )}
            {cards.length > 0 ? (
              <CardFilters
                query={query}
                onQueryChange={setQuery}
                ratings={ratingFilter}
                onToggleRating={toggleRatingFilter}
                favoritesOnly={favoritesOnly}
                onToggleFavorites={() => setFavoritesOnly((on) => !on)}
                onClear={() => {
                  setRatingFilter(new Set());
                  setFavoritesOnly(false);
                }}
              />
            ) : null}
            {filtering ? (
              <View className="flex-row items-center justify-between px-1">
                <Text className="text-sm text-muted">
                  Showing {shownCards.length} of {plural(cards.length, 'card')}
                </Text>
                <Pressable onPress={clearFilters} hitSlop={8} accessibilityRole="button">
                  <Text className="text-sm font-semibold text-primary">Clear filters</Text>
                </Pressable>
              </View>
            ) : null}
            <AutoNextPicker
              visible={pickingTime}
              value={autoNext}
              recent={recentCustom}
              pauseOnAnswer={pauseOnAnswer}
              onPauseOnAnswerChange={(on) => {
                setPauseOnAnswer(on);
                setAutoNextPauseOnAnswer(db, id, on);
              }}
              onClose={() => setPickingTime(false)}
              onChange={(seconds) => {
                setAutoNextState(seconds);
                setAutoNext(db, id, seconds);
                // Remember a custom time so it's offered first next time (in every deck).
                if (seconds > 0 && !AUTO_NEXT_OPTIONS.includes(seconds)) {
                  setRecentCustom(seconds);
                  setLastCustomAutoNext(db, seconds);
                }
              }}
            />
          </View>
        }
        ListEmptyComponent={
          cards.length > 0 ? (
            <EmptyState icon="search" title="No matching cards" text="Try other words, or clear the filters." />
          ) : (
            <EmptyState
              icon="copy-outline"
              title="No cards yet"
              text="Add a card with a question on the front and the answer on the back, or let AI make some."
              action={<Button label="Add cards" icon="add" onPress={() => setAdding(true)} />}
            />
          )
        }
        renderSectionHeader={({ section }) =>
          grouped ? (
            <GroupHeader
              section={section}
              collapsed={collapsed.has(section.key)}
              onToggle={() => toggleCollapsed(section.key)}
              pick={
                selecting && section.cards.length > 0
                  ? section.cards.every((card) => picked.has(card.id))
                    ? 'all'
                    : section.cards.some((card) => picked.has(card.id))
                      ? 'some'
                      : 'none'
                  : undefined
              }
              onPick={() => togglePickedGroup(section.cards)}
              onStudy={
                !selecting && section.group && section.cards.length > 0
                  ? () => router.push({ pathname: '/study/[id]', params: { id, groupId: section.group!.id } })
                  : undefined
              }
              onMenu={!selecting && section.group ? () => setGroupMenu(section.group) : undefined}
            />
          ) : null
        }
        renderSectionFooter={({ section }) =>
          section.group && section.cards.length === 0 && !collapsed.has(section.key) ? (
            <Pressable
              onPress={() => openEditor(undefined, section.group!.id)}
              accessibilityRole="button"
              accessibilityLabel={`Add a card to ${section.group.name}`}
              className="flex-row items-center justify-center gap-1.5 rounded-2xl border border-dashed border-line p-4 active:bg-surface"
            >
              <Icon name="add" size={18} color={colors.primary} />
              <Text className="text-sm font-semibold text-primary">No cards yet · add one</Text>
            </Pressable>
          ) : null
        }
        renderItem={({ item: row, index }) => {
          if (view !== 'list') {
            return (
              <View className="flex-row gap-3">
                {row.map((card, column) => (
                  <CardTile
                    key={card.id}
                    card={card}
                    view={view}
                    number={view === 'grid' ? index * columns + column + 1 : index + 1}
                    shown={shownAnswers.has(card.id)}
                    picked={selecting ? picked.has(card.id) : undefined}
                    onToggleAnswer={() => toggleAnswer(card.id)}
                    onTogglePicked={() => togglePicked(card.id)}
                    onStartSelecting={() => startSelecting(card)}
                    onMenu={() => setCardMenu(card)}
                  />
                ))}
                {/* Empty places keep the last row's tiles the same width as the others. */}
                {view === 'grid'
                  ? Array.from({ length: columns - row.length }, (_, i) => <View key={i} className="flex-1" />)
                  : null}
              </View>
            );
          }
          const card = row[0];
          const shown = shownAnswers.has(card.id);
          const favorite = card.favoritedAt !== null;
          const kinds = [...new Set((attachments.get(card.id) ?? []).map((a) => a.kind))];
          const rating = ratingOf(card);
          const isPicked = picked.has(card.id);
          return (
            <Pressable
              onPress={selecting ? () => togglePicked(card.id) : undefined}
              onLongPress={selecting ? undefined : () => startSelecting(card)}
              delayLongPress={350}
              accessibilityRole={selecting ? 'checkbox' : undefined}
              accessibilityState={selecting ? { checked: isPicked } : undefined}
              accessibilityLabel={selecting ? card.front : undefined}
              accessibilityHint={selecting ? undefined : 'Press and hold to select cards'}
              className={`overflow-hidden rounded-2xl border bg-card shadow-sm ${isPicked ? 'border-2 border-primary' : 'border-line'}`}
            >
              {/* Coloured edge: how this card felt last time (grey = new). */}
              <View className="absolute bottom-0 left-0 top-0 w-1.5" style={{ backgroundColor: ratingColors[rating] }} />
              <View className="flex-row items-start gap-3 p-4 pb-3 pl-5">
                {selecting ? (
                  <View className="-m-1">
                    <Tick picked={isPicked} />
                  </View>
                ) : (
                  <View className="h-9 w-9 items-center justify-center rounded-full bg-primary-soft">
                    <Text className="text-xs font-extrabold text-primary">{index + 1}</Text>
                  </View>
                )}
                {/* In select mode a tap anywhere on the card ticks it, so the answer button steps aside. */}
                <View className="flex-1 gap-3" pointerEvents={selecting ? 'none' : 'auto'}>
                  <View>
                    <View className="mb-1 flex-row items-center gap-2">
                      <Text className="text-xs font-bold uppercase tracking-wider text-muted">Question</Text>
                      <RatingBadge rating={rating} />
                      {kinds.map((kind) => (
                        <Icon key={kind} name={KIND_ICONS[kind]} size={16} color={colors.muted} />
                      ))}
                    </View>
                    <MathText className="text-base font-medium leading-6 text-ink" style={font}>
                      {card.front}
                    </MathText>
                  </View>
                  <Pressable
                    onPress={() => toggleAnswer(card.id)}
                    onLongPress={() => startSelecting(card)}
                    delayLongPress={350}
                    accessibilityRole="button"
                    accessibilityLabel={shown ? 'Hide answer' : 'Show answer'}
                    className={`rounded-xl p-3 ${shown ? 'bg-primary-soft' : 'border border-dashed border-line bg-surface'}`}
                  >
                    {shown ? (
                      <RichText text={card.back} plainMath />
                    ) : (
                      <View className="flex-row items-center justify-center gap-1.5">
                        <Icon name="eye-outline" size={18} color={colors.primary} />
                        <Text className="text-sm font-semibold text-primary">Tap to show answer</Text>
                      </View>
                    )}
                  </Pressable>
                </View>
              </View>
              {selecting ? null : (
                <View className="flex-row justify-end border-t border-line px-2 py-1">
                  {card.noteId ? (
                    <IconButton
                      icon="document-text-outline"
                      label={`Open the note ${card.noteTitle ?? ''}`}
                      onPress={() => router.push({ pathname: '/note/[id]', params: { id: card.noteId! } })}
                    />
                  ) : null}
                  <IconButton icon="information-circle-outline" label="Card details" onPress={() => setDetailsFor(card)} />
                  <IconButton
                    icon={favorite ? 'star' : 'star-outline'}
                    label={favorite ? 'Remove from favourites' : 'Add to favourites'}
                    tone={favorite ? 'favorite' : 'default'}
                    onPress={() => toggleFavorite(card)}
                  />
                  {grouped ? (
                    <IconButton icon="folder-outline" label="Move to group" onPress={() => setMovingCard(card)} />
                  ) : null}
                  <IconButton icon="create-outline" label="Edit card" onPress={() => openEditor(card)} />
                  <IconButton icon="trash-outline" label="Delete card" tone="danger" onPress={() => handleDelete(card)} />
                </View>
              )}
            </Pressable>
          );
        }}
      />

      {selecting ? (
        <View className={`w-full ${pageWidth} flex-row gap-2 self-center border-t border-line bg-page px-4 py-3`}>
          <SelectBarButton
            icon="play-outline"
            label="Study"
            accessibilityLabel="Study selected cards"
            disabled={picked.size === 0}
            onPress={studyPicked}
          />
          <SelectBarButton
            icon="folder-open-outline"
            label="Group"
            accessibilityLabel="Put selected cards in a group"
            disabled={picked.size === 0}
            onPress={() => setPickedSheet('group')}
          />
          <SelectBarButton
            icon="copy-outline"
            label="Copy"
            accessibilityLabel="Copy selected cards"
            disabled={picked.size === 0}
            onPress={() => clipPicked('copy')}
          />
          <SelectBarButton
            icon="trash-outline"
            label="Delete"
            accessibilityLabel="Delete selected cards"
            danger
            disabled={picked.size === 0}
            onPress={deletePicked}
          />
          <SelectBarButton
            icon="ellipsis-horizontal"
            label="More"
            accessibilityLabel="More actions for selected cards"
            disabled={picked.size === 0}
            onPress={() => setPickedSheet('more')}
          />
        </View>
      ) : cards.length > 0 || grouped ? (
        // An empty deck has its own "Add cards" button in the middle; empty groups hide that one.
        <Fab label="Add card" onPress={() => setAdding(true)} />
      ) : null}

      <ActionSheet
        visible={adding}
        title="Add cards"
        onClose={() => setAdding(false)}
        actions={[
          { icon: 'create-outline', label: 'Write a card yourself', tint: 'cta', onPress: () => openEditor() },
          {
            icon: 'sparkles-outline',
            label: 'Make cards with StudyMe AI',
            tint: 'primary',
            heading: 'Make cards with AI',
            onPress: () => router.push({ pathname: '/ai-cards', params: { mode: 'topic', deckId: id } }),
          },
          {
            icon: 'chatbubble-ellipses-outline',
            label: 'Make cards with ChatGPT or Claude',
            tint: 'calm',
            onPress: () => router.push({ pathname: '/ai-cards', params: { mode: 'topic', deckId: id, via: 'external' } }),
          },
          {
            icon: 'download-outline',
            label: 'Import from AnkiDroid',
            tint: 'warning',
            heading: 'From another app',
            onPress: () => router.push({ pathname: '/anki-import', params: { deckId: id } }),
          },
        ]}
      />
      <FormModal
        visible={groupForm !== null}
        title={groupForm === 'new' || groupForm === 'new-picked' ? 'New group' : 'Rename group'}
        fields={[{ key: 'name', label: 'Group name', placeholder: 'e.g. Chapter 1, Formulas', required: true }]}
        initialValues={typeof groupForm === 'object' && groupForm ? { name: groupForm.name } : {}}
        onCancel={() => setGroupForm(null)}
        onSave={(values) => saveGroup(values.name)}
      />
      <ActionSheet
        visible={groupMenu !== null}
        title={groupMenu?.name ?? ''}
        actions={groupMenu ? groupActions(groupMenu) : []}
        onClose={() => setGroupMenu(null)}
      />
      <ActionSheet
        visible={pickedSheet === 'more'}
        title={`${picked.size} selected`}
        actions={pickedSheet === 'more' ? moreActions() : []}
        // Only closes itself: an action may have opened the next sheet.
        onClose={() => setPickedSheet(null)}
      />
      <ActionSheet
        visible={pickedSheet === 'group'}
        title={`Put ${plural(picked.size, 'card')} in a group`}
        actions={pickedSheet === 'group' ? pickedGroupActions() : []}
        onClose={() => setPickedSheet(null)}
      />
      <ActionSheet
        visible={pickedSheet === 'move'}
        title={otherDecks.length > 0 ? `Move ${plural(picked.size, 'card')} to` : 'No other decks yet'}
        actions={otherDecks.map((d) => ({ icon: 'layers-outline', label: d.name, tint: 'primary', onPress: () => movePicked(d) }))}
        onClose={() => setPickedSheet(null)}
      />
      <WhenSheet
        visible={recallFor !== null}
        title={recallFor && recallFor.length > 1 ? `Recall ${plural(recallFor.length, 'card')}` : 'Recall this card'}
        subtitle="It comes back to study then, with a reminder."
        initial={recallFor?.length === 1 && recallFor[0].recallAt ? new Date(recallFor[0].recallAt) : null}
        setLabel="Recall me"
        onClose={() => setRecallFor(null)}
        onSet={(at) => {
          const list = recallFor ?? [];
          setRecallFor(null);
          void recallCards(list, at);
        }}
      />
      <ActionSheet
        visible={cardMenu !== null}
        title={cardMenu?.front ?? ''}
        actions={cardMenu ? cardActions(cardMenu) : []}
        onClose={() => setCardMenu(null)}
      />
      <DetailsSheet
        visible={detailsFor !== null}
        title={detailsFor?.front ?? ''}
        details={detailsFor ? cardDetails(detailsFor, deck.name, groups) : []}
        item={detailsFor ? { kind: 'card', id: detailsFor.id } : undefined}
        onClose={() => setDetailsFor(null)}
      />
      <ActionSheet
        visible={movingCard !== null}
        title="Move to group"
        actions={movingCard ? moveActions(movingCard) : []}
        onClose={() => setMovingCard(null)}
      />
    </View>
  );
}

function cardDetails(card: Card, deckName: string, groups: CardGroup[]): Detail[] {
  return [
    { label: 'Deck', value: deckName },
    { label: 'Group', value: groups.find((g) => g.id === card.groupId)?.name },
    ...historyDetails(card),
    { label: 'Rating', value: RATING_LABELS[ratingOf(card)] },
    { label: 'Last rated', value: card.ratedAt ? fullDate(card.ratedAt) : null },
    { label: 'Favourite since', value: card.favoritedAt ? fullDate(card.favoritedAt) : null },
  ];
}

/**
 * The heading over a group of cards: tap to fold it, with Study and a menu for the group.
 * In select mode (pick set) a tick in front selects or clears all the group's cards.
 */
function GroupHeader({
  section,
  collapsed,
  onToggle,
  pick,
  onPick,
  onStudy,
  onMenu,
}: {
  section: CardSection;
  collapsed: boolean;
  onToggle: () => void;
  pick?: 'all' | 'some' | 'none';
  onPick?: () => void;
  onStudy?: () => void;
  onMenu?: () => void;
}) {
  const colors = useColors();
  const name = section.group?.name ?? 'Other cards';
  return (
    <View className="mt-3 flex-row items-center gap-1 rounded-2xl bg-primary-soft p-1">
      {pick ? (
        <Pressable
          onPress={onPick}
          accessibilityRole="checkbox"
          accessibilityLabel={`Select all of ${name}`}
          accessibilityState={{ checked: pick === 'all' ? true : pick === 'some' ? 'mixed' : false }}
          className="rounded-full active:bg-primary/10"
        >
          <Tick picked={pick === 'all'} some={pick === 'some'} />
        </Pressable>
      ) : null}
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${plural(section.cards.length, 'card')}`}
        accessibilityHint={collapsed ? 'Show the cards in this group' : 'Hide the cards in this group'}
        accessibilityState={{ expanded: !collapsed }}
        className="flex-1 flex-row items-center gap-2 rounded-xl px-2 py-2 active:bg-primary/10"
      >
        <Icon name={collapsed ? 'chevron-forward' : 'chevron-down'} size={20} color={colors.primary} />
        <Icon name={section.group ? 'folder-open' : 'albums-outline'} size={20} color={colors.primary} />
        <Text className="flex-1 text-base font-bold text-ink" numberOfLines={1}>
          {name}
        </Text>
        <Text className="text-xs font-bold text-primary">{section.cards.length}</Text>
      </Pressable>
      {onStudy ? <IconButton icon="play" label={`Study ${name}`} onPress={onStudy} /> : null}
      {onMenu ? <IconButton icon="ellipsis-vertical" label={`More for ${name}`} onPress={onMenu} /> : null}
    </View>
  );
}

/** One row over a deck's cards: a search box, and a filter button that opens the rating / favourite chips. */
function CardFilters({
  query,
  onQueryChange,
  ratings,
  onToggleRating,
  favoritesOnly,
  onToggleFavorites,
  onClear,
}: {
  query: string;
  onQueryChange: (text: string) => void;
  ratings: Set<RatingFilter>;
  onToggleRating: (rating: RatingFilter) => void;
  favoritesOnly: boolean;
  onToggleFavorites: () => void;
  onClear: () => void;
}) {
  const colors = useColors();
  const active = ratings.size + (favoritesOnly ? 1 : 0);
  return (
    <View className="flex-row items-center gap-2">
      <SearchBox value={query} onChangeText={onQueryChange} placeholder="Search cards" className="flex-1" />
      <FilterButton title="Filter cards" active={active} onClear={onClear}>
        <View className="flex-row flex-wrap gap-2">
          <FilterChip
            label="Favourites"
            icon={favoritesOnly ? 'star' : 'star-outline'}
            color={colors.warning}
            on={favoritesOnly}
            onPress={onToggleFavorites}
          />
          {RATING_FILTERS.map((rating) => (
            <FilterChip
              key={rating}
              label={RATING_LABELS[rating]}
              icon={ratingIcons[rating]}
              color={ratingColors[rating]}
              on={ratings.has(rating)}
              onPress={() => onToggleRating(rating)}
            />
          ))}
        </View>
      </FilterButton>
    </View>
  );
}

/** One fact about the deck, on the blue panel. */
function Stat({ icon, label, accessibilityLabel }: { icon: IconName; label: string; accessibilityLabel?: string }) {
  const colors = useColors();
  return (
    <View accessibilityLabel={accessibilityLabel} className="flex-row items-center gap-1">
      <Icon name={icon} size={15} color={colors.white} />
      <Text className="text-xs font-semibold text-white/85">{label}</Text>
    </View>
  );
}

const BAR_ORDER: RatingFilter[] = ['easy', 'ok', 'hard', 'new'];
const NEW_ON_BLUE = 'rgba(255,255,255,0.45)';

/** How the deck's cards are rated, as one bar with a short key. */
function RatingBar({ cards }: { cards: Card[] }) {
  const counts = BAR_ORDER.map((rating) => ({ rating, count: cards.filter((c) => ratingOf(c) === rating).length }));
  const shown = counts.filter((c) => c.count > 0);
  return (
    <View
      accessibilityLabel={`Ratings: ${shown.map((c) => `${c.count} ${RATING_LABELS[c.rating]}`).join(', ')}`}
    >
      <View className="h-1.5 flex-row overflow-hidden rounded-full bg-white/20">
        {shown.map(({ rating, count }) => (
          <View
            key={rating}
            style={{ flex: count, backgroundColor: rating === 'new' ? NEW_ON_BLUE : ratingColors[rating] }}
          />
        ))}
      </View>
      <View className="mt-1 flex-row flex-wrap gap-x-3">
        {shown.map(({ rating, count }) => (
          <View key={rating} className="flex-row items-center gap-1">
            <View
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: rating === 'new' ? NEW_ON_BLUE : ratingColors[rating] }}
            />
            <Text className="text-xs font-semibold text-white/85">
              {count} {RATING_LABELS[rating]}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

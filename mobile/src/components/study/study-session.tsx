import { router, Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View, type TextStyle } from 'react-native';

import type { AttachmentItem } from '@/components/cards/attachments';
import { WhenSheet } from '@/components/calendar/when-sheet';
import { MathText } from '@/components/ui/math-text';
import { ActionSheet } from '@/components/ui/action-sheet';
import { ScreenTip } from '@/components/ui/screen-tip';
import { FlipCard } from '@/components/cards/flip-card';
import { FocusSoundButton } from '@/components/study/focus-sound';
import { useHideStudyPill } from '@/components/study/study-pill';
import { Button, EmptyState, Icon, type IconName, plural, ratingColors, ratingIcons, SubjectIcon, useColors } from '@/components/ui';
import { recordReview } from '@/data/activity';
import { listAttachmentsForCards } from '@/data/attachments';
import { getCard, rateCard, setFavorite, setRecall as setCardRecall } from '@/data/cards';
import { getStudyRecall, setStudyRecall } from '@/data/settings';
import { newEventId, saveReview } from '@/data/events';
import { recordTime, studyTags, type StudyTags } from '@/data/study-time';
import { addStudyTime } from '@/data/decks';
import type { Attachment, Card, Rating } from '@/data/types';
import {
  compareRecall,
  IN_SESSION_MAX_MINUTES,
  msUntil,
  RECALL_DELAYS,
  RECALL_LABELS,
  RECALL_SUGGESTED_RATING,
  recallTime,
  recallWhen,
  type RecallDelay,
  type RecallVerdict,
} from '@/lib/recall';
import { groupByRating, rankByTime, RATING_LABELS, SESSION_GROUP_LABELS, SESSION_GROUP_ORDER } from '@/lib/revision';
import { shuffle } from '@/lib/shuffle';
import { formatDuration, useStudyTimer } from '@/hooks/use-study-timer';
import { refreshRecallAlerts } from '@/services/notifications';

type Props = {
  title: string;
  cards: Card[]; // original order
  emptyText: string;
  backLabel: string;
  /** Start in a random order (default). Shuffle can be turned off during the session. */
  initialShuffle?: boolean;
  /** Optional small label above the card, e.g. which deck it comes from. */
  cardLabel?: (card: Card) => string | undefined;
  /** Seconds before moving to the next card by itself; 0 or missing = off. */
  autoNextSeconds?: number;
  /** Hold the countdown while the answer is showing. */
  pauseOnAnswer?: boolean;
};

const RATINGS: Rating[] = ['hard', 'ok', 'easy'];

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

function toItems(attachments: Attachment[] | undefined, side: 'front' | 'back'): AttachmentItem[] {
  return (attachments ?? [])
    .filter((a) => a.side === side)
    .map((a) => ({ key: a.id, kind: a.kind, uri: a.uri, name: a.name, mimeType: a.mimeType }));
}

/**
 * Go through cards one at a time: shared by single-deck study and multi-deck revision.
 * Each card starts on its question; after showing the answer you rate it Hard, OK or
 * Easy. At the end you see how it went and can revise the cards you pick again.
 */
export function StudySession({
  title,
  cards,
  emptyText,
  backLabel,
  initialShuffle = true, // cards come in a random order unless you turn Shuffle off
  cardLabel,
  autoNextSeconds = 0,
  pauseOnAnswer = false,
}: Props) {
  const colors = useColors();
  // The music button is in the header here, so the floating pill isn't needed.
  useHideStudyPill();
  const db = useSQLiteContext();
  // The cards in this round: all of them at first, or the ones picked on the summary.
  const [pool, setPool] = useState<Card[]>(cards);
  const [shuffled, setShuffled] = useState(initialShuffle);
  const [order, setOrder] = useState<Card[]>(() => (initialShuffle ? shuffle(cards) : cards));
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [finished, setFinished] = useState(false);
  const [ratings, setRatings] = useState<Map<string, Rating>>(new Map());
  const [favorites, setFavorites] = useState<Set<string>>(
    () => new Set(cards.filter((c) => c.favoritedAt).map((c) => c.id)),
  );
  const [attachments, setAttachments] = useState<Map<string, Attachment[]>>(new Map());
  // Cards already counted for the streak in this round (going back and forward doesn't count twice).
  const counted = useRef(new Set<string>());
  // The card open in the editor; study time and the countdown wait until you come back.
  const [editingId, setEditingId] = useState<string | null>(null);
  // One id per round, and one per card reviewed in it, so rating a card again in the same
  // round replaces its review instead of counting twice.
  const [sessionId, setSessionId] = useState(newEventId);
  const reviewIds = useRef(new Map<string, string>());
  // Active recall: type each answer from memory before turning the card over. The choice is
  // remembered; what was typed is kept per card for this round, so going back still shows it.
  const [recall, setRecall] = useState(false);
  const [typed, setTyped] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let cancelled = false;
    Promise.resolve(getStudyRecall(db))
      .then((on) => {
        if (!cancelled && on === true) setRecall(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [db]);
  // Goes up for every new round or shuffle, so per-card countdowns start fresh.
  const [round, setRound] = useState(0);
  // "Recall me": the card the delay sheet is open for, and a short line saying when it comes back.
  const [recallFor, setRecallFor] = useState<{ card: Card; subtitle: string } | null>(null);
  // "Recall me" at a day and time picked, instead of after a set delay.
  const [pickingFor, setPickingFor] = useState<Card | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(id);
  }, [notice]);
  // A card asked back within minutes returns in this round too, right after the card on screen.
  // Read through refs: the timer fires long after it was set.
  const live = useRef({ index, finished, round });
  useEffect(() => {
    live.current = { index, finished, round };
  }, [index, finished, round]);
  const comebacks = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = comebacks.current;
    return () => {
      for (const id of timers) clearTimeout(id);
    };
  }, []);
  // Time spent on this round; paused on the summary and while the app is in the background.
  const timer = useStudyTimer(!finished && order.length > 0 && editingId === null);
  useDeckStudyTime(db, sessionId, timer.seconds, finished ? undefined : order[index]?.deckId);
  const autoNext = useAutoNext(
    autoNextSeconds,
    !finished && order.length > 0 && editingId === null && !(pauseOnAnswer && flipped),
    `${round}:${index}`,
    next,
  );

  // Time spent on each card in this round, for the ranking on the summary.
  const { times: cardTimes, start: startCardTime, stop: stopCardTime, reset: resetCardTimes } = useCardTimes();
  // Round + card id: a new round on the same first card still starts a fresh timing.
  const timingKey = finished || order.length === 0 || !order[index] ? null : `${round}|${order[index].id}`;
  useFocusEffect(
    useCallback(() => {
      if (!timingKey) return;
      const timingId = timingKey.slice(timingKey.indexOf('|') + 1);
      startCardTime(timingId);
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') startCardTime(timingId);
        else stopCardTime();
      });
      return () => {
        sub.remove();
        stopCardTime();
      };
    }, [timingKey, startCardTime, stopCardTime]),
  );

  // Back from the editor: show the edited card (and its files) without restarting.
  useFocusEffect(
    useCallback(() => {
      if (!editingId) return;
      let cancelled = false;
      Promise.all([getCard(db, editingId), listAttachmentsForCards(db, [editingId])]).then(([updated, byCard]) => {
        if (cancelled) return;
        if (updated) {
          const swap = (list: Card[]) => list.map((c) => (c.id === updated.id ? updated : c));
          setOrder(swap);
          setPool(swap);
        }
        setAttachments((prev) => new Map(prev).set(editingId, byCard.get(editingId) ?? []));
        setEditingId(null);
      });
      return () => {
        cancelled = true;
      };
    }, [db, editingId]),
  );

  function editCard(card: Card) {
    setEditingId(card.id);
    router.push({ pathname: '/card-editor', params: { deckId: card.deckId, cardId: card.id } });
  }

  useEffect(() => {
    let cancelled = false;
    listAttachmentsForCards(db, cards.map((c) => c.id)).then((byCard) => {
      if (!cancelled && byCard) setAttachments(byCard);
    });
    return () => {
      cancelled = true;
    };
  }, [db, cards]);

  function restart(nextPool: Card[], nextShuffled: boolean) {
    setPool(nextPool);
    setShuffled(nextShuffled);
    setOrder(nextShuffled ? shuffle(nextPool) : nextPool);
    setIndex(0);
    setFlipped(false);
    setFinished(false);
    setRatings(new Map());
    setTyped(new Map());
    counted.current = new Set();
    reviewIds.current = new Map();
    setSessionId(newEventId());
    resetCardTimes();
    setRound((r) => r + 1);
  }

  function goTo(nextIndex: number) {
    setFlipped(false);
    setIndex(nextIndex);
  }

  /** Move on without rating; after the last card, go to the summary. */
  function next() {
    if (index < order.length - 1) goTo(index + 1);
    else setFinished(true);
  }

  function rate(rating: Rating) {
    const card = order[index];
    setRatings((prev) => new Map(prev).set(card.id, rating));
    rateCard(db, card.id, rating);
    const reviewId = reviewIds.current.get(card.id) ?? newEventId();
    reviewIds.current.set(card.id, reviewId);
    saveReview(db, { id: reviewId, cardId: card.id, deckId: card.deckId, rating });
    // A card counts as reviewed (for the streak) the first time it's rated in a round.
    if (!counted.current.has(card.id)) {
      counted.current.add(card.id);
      recordReview(db);
    }
    if (index < order.length - 1) {
      goTo(index + 1);
    } else {
      setFinished(true);
    }
  }

  function recallMe(card: Card, delay: RecallDelay) {
    recallCardAt(card, recallTime(delay));
  }

  /** Brings the card back at `at`, with a reminder; within a few minutes, in this session too. */
  function recallCardAt(card: Card, at: Date) {
    setRecallFor(null);
    const iso = at.toISOString();
    const wait = msUntil(at);
    void (async () => {
      await setCardRecall(db, card.id, iso);
      await refreshRecallAlerts(db);
    })().catch((error: unknown) => console.warn('Could not plan the recall reminder:', error));
    const withTime = (list: Card[]) => list.map((c) => (c.id === card.id ? { ...c, recallAt: iso } : c));
    setOrder(withTime);
    setPool(withTime);
    const short = card.front.replace(/\s+/g, ' ').trim();
    setNotice(`${short.length > 40 ? `${short.slice(0, 39)}…` : short} comes back ${recallWhen(at)}`);

    if (wait <= IN_SESSION_MAX_MINUTES * 60_000) {
      const askedIn = live.current.round;
      const id = setTimeout(() => {
        comebacks.current.delete(id);
        const now = live.current;
        if (now.finished || now.round !== askedIn) return;
        setOrder((list) => {
          // Already coming up later in the round: leave it there.
          if (list.slice(now.index + 1).some((c) => c.id === card.id)) return list;
          const latest = list.find((c) => c.id === card.id) ?? card;
          return [...list.slice(0, now.index + 1), latest, ...list.slice(now.index + 1)];
        });
      }, wait);
      comebacks.current.add(id);
    }

    // On to the next card, like rating it.
    if (index < order.length - 1) goTo(index + 1);
    else setFinished(true);
  }

  function toggleRecall() {
    const next = !recall;
    setRecall(next);
    setStudyRecall(db, next);
  }

  function toggleFavorite(card: Card) {
    const next = !favorites.has(card.id);
    setFavorites((prev) => {
      const copy = new Set(prev);
      if (next) copy.add(card.id);
      else copy.delete(card.id);
      return copy;
    });
    setFavorite(db, card.id, next);
  }

  if (order.length === 0) {
    return (
      <Centered title={title}>
        <EmptyState icon="copy-outline" title="No cards to study" text={emptyText} />
        <Button label={backLabel} icon="arrow-back" onPress={() => router.back()} className="w-full" />
      </Centered>
    );
  }

  if (finished) {
    return (
      <Summary
        title={title}
        cards={uniqueCards(order)}
        ratings={ratings}
        backLabel={backLabel}
        cardLabel={cardLabel}
        seconds={timer.seconds}
        times={cardTimes}
        onReviseSelected={(selected) => {
          timer.reset();
          restart(selected, shuffled);
        }}
        onStudyAgain={() => {
          timer.reset();
          restart(pool, shuffled);
        }}
      />
    );
  }

  const card = order[index];
  const isFirst = index === 0;
  const isLast = index === order.length - 1;
  const label = cardLabel?.(card);
  const favorite = favorites.has(card.id);
  const currentRating = ratings.get(card.id);
  const typedAnswer = typed.get(card.id) ?? '';
  // Only once the answer shows, and only for something typed.
  const recallResult = recall && flipped && typedAnswer.trim() ? compareRecall(typedAnswer, card.back) : null;
  const suggested = recallResult ? RECALL_SUGGESTED_RATING[recallResult.verdict] : null;

  return (
    <View className="flex-1 bg-page px-5 pb-6 pt-2">
      <Stack.Screen
        options={{
          title,
          // A long deck name ends in "…" before the sound and timer buttons, never under them.
          headerTitle: () => <HeaderTitle title={title} />,
          headerRight: () => (
            <View className="flex-row items-center gap-1">
              <FocusSoundButton />
              <TimerPill seconds={timer.seconds} />
            </View>
          ),
        }}
      />

      <View className="mx-auto w-full max-w-xl flex-1">
        {/* Progress, time left on this card, favourite and shuffle */}
        <View className="mb-3 flex-row items-center justify-between">
          <View className="flex-row items-center gap-3">
            <Text className="text-base font-bold text-muted">
              <Text className="text-ink">{index + 1}</Text> / {order.length}
            </Text>
            {autoNextSeconds > 0 ? (
              <CardCountdown
                left={autoNext.left}
                total={autoNextSeconds}
                paused={autoNext.paused}
                onAnswer={pauseOnAnswer && flipped}
                onPress={autoNext.togglePause}
              />
            ) : null}
          </View>
          <View className="flex-row items-center gap-2.5">
            <Pressable
              onPress={toggleRecall}
              hitSlop={8}
              accessibilityRole="switch"
              accessibilityLabel="Type to recall"
              accessibilityHint="Type each answer from memory before you turn the card over"
              accessibilityState={{ checked: recall }}
              className={`h-14 flex-row items-center gap-1.5 rounded-full px-4 shadow-sm ${
                recall ? 'bg-calm' : 'border border-line bg-card active:bg-surface'
              }`}
            >
              <Icon name="keypad-outline" size={20} color={recall ? colors.white : colors.ink} />
              <Text className={`text-sm font-bold ${recall ? 'text-white' : 'text-ink'}`}>Type</Text>
            </Pressable>
            <Pressable
              onPress={() => toggleFavorite(card)}
              hitSlop={8}
              accessibilityRole="switch"
              accessibilityLabel="Favourite"
              accessibilityState={{ checked: favorite }}
              className={`h-14 w-14 items-center justify-center rounded-full shadow-sm ${
                favorite ? 'bg-warning' : 'border border-line bg-card active:bg-surface'
              }`}
            >
              <Icon name={favorite ? 'star' : 'star-outline'} size={24} color={favorite ? colors.white : colors.ink} />
            </Pressable>
            <Pressable
              onPress={() => restart(pool, !shuffled)}
              hitSlop={8}
              accessibilityRole="switch"
              accessibilityLabel="Shuffle"
              accessibilityState={{ checked: shuffled }}
              className={`h-14 w-14 items-center justify-center rounded-full shadow-sm ${
                shuffled ? 'bg-primary' : 'border border-line bg-card active:bg-surface'
              }`}
            >
              <Icon name="shuffle" size={24} color={shuffled ? colors.white : colors.ink} />
            </Pressable>
          </View>
        </View>
        <View className="mb-5 h-3 overflow-hidden rounded-full bg-primary-soft">
          <View className="h-full rounded-full bg-primary" style={{ width: `${((index + 1) / order.length) * 100}%` }} />
        </View>

        <ScreenTip id="study" className="mb-3" />

        {label ? (
          <View className="mb-3 flex-row items-center gap-2 self-center rounded-full border border-line bg-card px-3 py-1.5">
            <SubjectIcon name={label} size={16} />
            <Text className="text-sm font-semibold text-ink">{label}</Text>
          </View>
        ) : null}

        {/* key = card id: a new card always starts on its front, with no flip animation. */}
        <FlipCard
          key={card.id}
          front={card.front}
          back={card.back}
          frontAttachments={toItems(attachments.get(card.id), 'front')}
          backAttachments={toItems(attachments.get(card.id), 'back')}
          flipped={flipped}
          onPress={() => setFlipped((f) => !f)}
          onEdit={() => editCard(card)}
        />

        {/* Active recall: type the answer first; once it shows, see how close you got. */}
        {recall && !flipped ? (
          <RecallInput
            key={`recall-${card.id}`}
            value={typedAnswer}
            onChange={(text) => setTyped((prev) => new Map(prev).set(card.id, text))}
          />
        ) : null}
        {recallResult ? <RecallCheck typed={typedAnswer} verdict={recallResult.verdict} missed={recallResult.missed} /> : null}

        {/* Made from a note: open it to read around the answer. */}
        {card.noteId ? (
          <Pressable
            onPress={() => router.push({ pathname: '/note/[id]', params: { id: card.noteId! } })}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`Open the note ${card.noteTitle ?? ''}`}
            className="mt-3 max-w-full flex-row items-center gap-1.5 self-center rounded-full border border-line bg-card px-3 py-1.5 active:bg-surface"
          >
            <Icon name="document-text-outline" size={16} color={colors.primary} />
            <Text className="shrink text-sm font-semibold text-primary" numberOfLines={1}>
              {card.noteTitle ?? 'Open note'}
            </Text>
            <Icon name="chevron-forward" size={14} color={colors.primary} />
          </Pressable>
        ) : null}

        {/* Rate how it went, once the answer shows; before that, a nudge to think first. Recall me
            is always there: to see a hard card again later, or skip one for now. Same height
            either way, so nothing jumps when the card turns. */}
        <View className="mt-5 h-16 flex-row gap-2">
          {flipped ? (
            RATINGS.map((rating) => {
              const chosen = currentRating === rating;
              const hinted = !currentRating && suggested === rating;
              const color = ratingColors[rating];
              return (
                <Pressable
                  key={rating}
                  onPress={() => rate(rating)}
                  accessibilityRole="button"
                  accessibilityLabel={RATING_LABELS[rating]}
                  accessibilityHint={hinted ? 'Suggested from your typed answer' : undefined}
                  accessibilityState={{ selected: chosen }}
                  className="flex-1 items-center justify-center gap-0.5 rounded-2xl active:opacity-80"
                  style={{
                    backgroundColor: chosen || hinted ? `${color}26` : colors.card,
                    borderWidth: 1.5,
                    borderColor: chosen || hinted ? color : colors.line,
                    borderStyle: hinted ? 'dashed' : 'solid',
                  }}
                >
                  <Icon name={ratingIcons[rating]} size={22} color={color} />
                  <Text className="text-sm font-bold" style={{ color: chosen || hinted ? color : colors.ink }} numberOfLines={1}>
                    {RATING_LABELS[rating]}
                  </Text>
                </Pressable>
              );
            })
          ) : (
            <View
              className="flex-1 flex-row items-center justify-center gap-2 rounded-2xl border border-dashed border-line px-3"
              accessibilityRole="text"
            >
              <Icon name={recall ? 'keypad-outline' : 'bulb-outline'} size={20} color={colors.muted} />
              <Text className="shrink text-sm font-semibold text-muted" numberOfLines={2}>
                {recall ? 'Type what you remember, then tap Check answer' : 'Think of the answer first, then rate it'}
              </Text>
            </View>
          )}
          <RecallMeButton
            set={!!card.recallAt}
            compact={flipped}
            onPress={() =>
              setRecallFor({
                card,
                subtitle:
                  card.recallAt && new Date(card.recallAt).getTime() > Date.now()
                    ? `Comes back ${recallWhen(new Date(card.recallAt))}. Pick again to change it.`
                    : 'When should this card come back? A reminder goes off then.',
              })
            }
          />
        </View>
        <Text
          className={`mt-2 min-h-4 text-center text-xs ${notice ? 'font-semibold text-primary' : 'text-muted'}`}
          accessibilityLiveRegion="polite"
        >
          {notice
            ? notice
            : flipped
              ? suggested && !currentRating
                ? `How well did you know it? ${RATING_LABELS[suggested]} fits your answer`
                : 'How well did you know it?'
              : ''}
        </Text>

        {/* Move between cards, and turn the card over. */}
        <View className="mt-4 flex-row items-center gap-2.5">
          <NavButton label="Prev" icon="arrow-back" disabled={isFirst} onPress={() => goTo(index - 1)} accessibilityLabel="Previous" />
          <Pressable
            onPress={() => setFlipped((f) => !f)}
            accessibilityRole="button"
            style={{ flex: 1.6 }}
            className="h-16 flex-row items-center justify-center gap-2 rounded-full bg-primary shadow-md active:bg-primary-dark"
          >
            <Icon
              name={flipped ? 'help-circle-outline' : recall ? 'checkmark-circle-outline' : 'eye-outline'}
              size={24}
              color={colors.white}
            />
            <Text className="text-base font-bold text-white">
              {flipped ? 'Show question' : recall ? 'Check answer' : 'Show answer'}
            </Text>
          </Pressable>
          <NavButton
            label={isLast ? 'Finish' : 'Next'}
            icon={isLast ? 'flag-outline' : 'arrow-forward'}
            iconAfter
            onPress={next}
            accessibilityLabel={isLast ? 'Finish' : 'Next'}
          />
        </View>
      </View>

      <ActionSheet
        visible={recallFor !== null}
        title="Recall me"
        subtitle={recallFor?.subtitle}
        wrapSubtitle
        actions={[
          ...RECALL_DELAYS.map((delay, i) => ({
            icon: (delay.minutes <= IN_SESSION_MAX_MINUTES ? 'timer-outline' : 'calendar-outline') as IconName,
            label: `After ${delay.label}`,
            tint: delay.minutes <= IN_SESSION_MAX_MINUTES ? ('primary' as const) : ('calm' as const),
            heading: i === 0 ? 'Soon, in this session too' : i === 3 ? 'Later, with a reminder' : undefined,
            onPress: () => recallFor && recallMe(recallFor.card, delay),
          })),
          {
            icon: 'calendar-number-outline',
            label: 'Pick a day and time…',
            tint: 'cta',
            divider: true,
            onPress: () => recallFor && setPickingFor(recallFor.card),
          },
        ]}
        onClose={() => setRecallFor(null)}
      />
      <WhenSheet
        visible={pickingFor !== null}
        title="Recall me"
        subtitle="When should this card come back? A reminder goes off then."
        initial={pickingFor?.recallAt ? new Date(pickingFor.recallAt) : null}
        setLabel="Recall me"
        onClose={() => setPickingFor(null)}
        onSet={(at) => {
          const card = pickingFor;
          setPickingFor(null);
          if (card) recallCardAt(card, at);
        }}
      />
    </View>
  );
}

/**
 * "Recall me": not a rating but an action, so it looks like one: tinted with the main colour,
 * filled once a time is set for the card. Wider before the answer shows, beside the hint.
 */
function RecallMeButton({ set, compact, onPress }: { set: boolean; compact: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Recall me"
      accessibilityHint="Pick when this card comes back. A reminder goes off then."
      accessibilityState={{ selected: set }}
      className={`items-center justify-center rounded-2xl active:opacity-80 ${
        compact ? 'flex-1 gap-0.5' : 'flex-row gap-1.5 px-4'
      }`}
      style={{
        backgroundColor: set ? colors.primary : `${colors.primary}1f`,
        borderWidth: 1.5,
        borderColor: set ? colors.primary : `${colors.primary}66`,
      }}
    >
      <Icon name={set ? 'alarm' : 'alarm-outline'} size={22} color={set ? colors.white : colors.primary} />
      <Text className="text-sm font-bold" style={{ color: set ? colors.white : colors.primary }} numberOfLines={1}>
        {set ? 'Recall set' : 'Recall me'}
      </Text>
    </Pressable>
  );
}

/** Each card once, in the order first seen (a card asked back can be in a round twice). */
function uniqueCards(cards: Card[]): Card[] {
  const seen = new Set<string>();
  return cards.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
}

/** Where you type the answer from memory, under the question. */
function RecallInput({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder="Type the answer from memory…"
      placeholderTextColor={colors.faint}
      accessibilityLabel="Your answer"
      multiline
      textAlignVertical="top"
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        ...NO_WEB_FOCUS_RING,
        borderWidth: 1.5,
        borderColor: focused ? colors.primary : colors.line,
        backgroundColor: focused ? colors.card : colors.surface,
        maxHeight: 120,
      }}
      className="mt-3 min-h-14 rounded-2xl px-4 py-3 text-base text-ink"
    />
  );
}

const VERDICT_COLORS: Record<RecallVerdict, Rating> = { match: 'easy', close: 'ok', off: 'hard' };
const VERDICT_ICONS: Record<RecallVerdict, IconName> = {
  match: 'checkmark-circle',
  close: 'ellipse-outline',
  off: 'close-circle',
};

/** What you typed, how close it was to the answer, and the key words you left out. */
function RecallCheck({ typed, verdict, missed }: { typed: string; verdict: RecallVerdict; missed: string[] }) {
  const color = ratingColors[VERDICT_COLORS[verdict]];
  return (
    <View
      accessibilityLabel={`${RECALL_LABELS[verdict]}. You typed: ${typed}`}
      className="mt-3 rounded-2xl border px-4 py-3"
      style={{ borderColor: color, backgroundColor: `${color}14` }}
    >
      <View className="mb-1 flex-row items-center gap-1.5">
        <Icon name={VERDICT_ICONS[verdict]} size={18} color={color} />
        <Text className="text-sm font-bold" style={{ color }}>
          {RECALL_LABELS[verdict]}
        </Text>
        <Text className="text-sm text-muted">· Your answer</Text>
      </View>
      <Text className="text-base text-ink" numberOfLines={3}>
        {typed.trim()}
      </Text>
      {missed.length > 0 && verdict !== 'match' ? (
        <Text className="mt-1 text-sm text-muted">
          Missed: <Text className="font-semibold text-ink">{missed.join(', ')}</Text>
        </Text>
      ) : null}
    </View>
  );
}

function NavButton({
  label,
  icon,
  iconAfter = false,
  disabled = false,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  icon: IconName;
  iconAfter?: boolean;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  const colors = useColors();
  const color = disabled ? colors.faint : colors.ink;
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      className={`h-16 flex-1 flex-row items-center justify-center gap-1.5 rounded-full border border-line shadow-sm ${
        disabled ? 'bg-surface' : 'bg-card active:bg-surface'
      }`}
    >
      {iconAfter ? null : <Icon name={icon} size={20} color={color} />}
      <Text className="text-base font-semibold" style={{ color }}>
        {label}
      </Text>
      {iconAfter ? <Icon name={icon} size={20} color={color} /> : null}
    </Pressable>
  );
}

/**
 * Adds up the time each card is on screen (ms). `start` begins timing a card (ending the
 * one before), `stop` ends it; leaving the screen or the app stops the clock.
 */
function useCardTimes() {
  const [times, setTimes] = useState<Map<string, number>>(() => new Map());
  const current = useRef<{ id: string; since: number } | null>(null);

  const stop = useCallback(() => {
    const running = current.current;
    if (!running) return;
    current.current = null;
    const ms = Date.now() - running.since;
    setTimes((prev) => new Map(prev).set(running.id, (prev.get(running.id) ?? 0) + ms));
  }, []);

  const start = useCallback(
    (id: string) => {
      stop();
      current.current = { id, since: Date.now() };
    },
    [stop],
  );

  /** Forget all times (a new round). The card being timed is dropped, not added. */
  const reset = useCallback(() => {
    current.current = null;
    setTimes(new Map());
  }, []);

  return { times, start, stop, reset };
}

/**
 * Counts down the time left on the current card and calls `onTimeUp` at zero.
 * `cardKey` changes for every card (and new round), which starts a fresh countdown.
 */
function useAutoNext(seconds: number, running: boolean, cardKey: string, onTimeUp: () => void) {
  const [ticks, setTicks] = useState({ cardKey, elapsed: 0 });
  const [paused, setPaused] = useState(false);

  const counting = seconds > 0 && running && !paused;
  useEffect(() => {
    if (!counting) return;
    const id = setInterval(() => {
      setTicks((t) => ({ cardKey, elapsed: (t.cardKey === cardKey ? t.elapsed : 0) + 1 }));
    }, 1000);
    return () => clearInterval(id);
  }, [counting, cardKey]);

  const elapsed = ticks.cardKey === cardKey ? ticks.elapsed : 0;
  const left = Math.max(0, seconds - elapsed);

  useEffect(() => {
    if (counting && left === 0) onTimeUp();
  }, [counting, left, onTimeUp]);

  return { left, paused, togglePause: () => setPaused((p) => !p) };
}

/**
 * Adds the time spent to the deck of the card on screen (so a revision that mixes
 * decks credits each one). Saved every ~10 seconds, at the end and when leaving.
 */
function useDeckStudyTime(
  db: ReturnType<typeof useSQLiteContext>,
  sessionId: string,
  seconds: number,
  deckId: string | undefined,
) {
  // Read when saving, so a new round doesn't move time already counted to another session.
  const session = useRef(sessionId);
  useEffect(() => {
    session.current = sessionId;
  }, [sessionId]);
  const lastSeconds = useRef(seconds);
  const pending = useRef(new Map<string, number>());
  // Which learning path each deck belongs to (looked up once per deck).
  const tags = useRef(new Map<string, Promise<StudyTags>>());

  const flush = useCallback(() => {
    for (const [id, secs] of pending.current) {
      addStudyTime(db, id, secs);
      const about = { kind: 'flashcards', deckId: id };
      let tagged = tags.current.get(id);
      if (!tagged) {
        tagged = studyTags(db, about).catch(() => ({ pathId: null, nodeId: null }));
        tags.current.set(id, tagged);
      }
      // The day's total, the statistics, and the deck's learning path (data/study-time.ts).
      const sessionKey = session.current;
      void tagged.then((t) => recordTime(db, sessionKey, about, t, secs));
    }
    pending.current = new Map();
  }, [db]);

  useEffect(() => {
    const delta = seconds - lastSeconds.current;
    lastSeconds.current = seconds;
    if (delta <= 0 || !deckId) return; // a reset back to 0:00 adds nothing
    const total = (pending.current.get(deckId) ?? 0) + delta;
    pending.current.set(deckId, total);
    if (total >= 10) flush();
  }, [seconds, deckId, flush]);

  // Reaching the summary, or leaving the screen.
  useEffect(() => {
    if (!deckId) flush();
  }, [deckId, flush]);
  useEffect(() => flush, [flush]);
}

/** Room on the header's right for the sound button and the timer, and on its left for Back. */
const HEADER_SIDES = 250;

function HeaderTitle({ title }: { title: string }) {
  const { width } = useWindowDimensions();
  return (
    <Text numberOfLines={1} className="text-lg font-bold text-ink" style={{ maxWidth: Math.max(120, width - HEADER_SIDES) }}>
      {title}
    </Text>
  );
}

/**
 * Total study time, in the header. Kept quiet (no pill, grey stopwatch) so it isn't
 * mixed up with the per-card countdown, which is coloured and says "Next in".
 */
function TimerPill({ seconds }: { seconds: number }) {
  const colors = useColors();
  return (
    <View
      accessibilityRole="timer"
      accessibilityLabel={`Study time ${formatDuration(seconds)}`}
      className="flex-row items-center gap-1.5 pr-1"
    >
      <Icon name="stopwatch-outline" size={26} color={colors.muted} />
      <View className="items-start">
        <Text className="text-xs font-semibold uppercase tracking-wider text-muted">
          Study time
        </Text>
        <Text className="text-base font-bold text-ink" style={{ fontVariant: ['tabular-nums'] }}>
          {formatDuration(seconds)}
        </Text>
      </View>
    </View>
  );
}

/**
 * Time left before the next card shows by itself. Orange, says "Next in", and its
 * fill drains as time runs out; red in the last 5 seconds. Tap to pause.
 */
function CardCountdown({
  left,
  total,
  paused: pausedByTap,
  onAnswer,
  onPress,
}: {
  left: number;
  total: number;
  paused: boolean;
  /** Waiting because the answer is showing (Pause on answer is on). */
  onAnswer: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const paused = pausedByTap || onAnswer;
  const urgent = !paused && left <= 5;
  const tint = paused ? colors.muted : urgent ? colors.alert : colors.cta;
  const share = total > 0 ? left / total : 0;
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={
        !pausedByTap && onAnswer
          ? `Auto next waits while the answer shows, ${left} seconds left`
          : `${paused ? 'Resume' : 'Pause'} auto next, ${left} seconds left`
      }
      className="overflow-hidden rounded-full"
      style={{ borderWidth: 1.5, borderColor: tint, backgroundColor: colors.card }}
    >
      {/* The fill shrinks from right to left as the time runs out. */}
      <View
        pointerEvents="none"
        className="absolute bottom-0 left-0 top-0"
        style={{ width: `${share * 100}%`, backgroundColor: `${tint}26` }}
      />
      <View className="flex-row items-center gap-1 px-3 py-1.5">
        <Icon name={!pausedByTap && onAnswer ? 'eye-outline' : paused ? 'play' : 'play-skip-forward'} size={16} color={tint} />
        <Text className="text-sm font-bold" style={{ color: tint, fontVariant: ['tabular-nums'] }}>
          {pausedByTap ? 'Paused' : onAnswer ? 'Reading · ' : 'Next in '}
          {pausedByTap ? null : <Text>{formatDuration(left)}</Text>}
        </Text>
        {paused ? null : <Icon name="pause" size={14} color={tint} />}
      </View>
    </Pressable>
  );
}

// --- End of a round ----------------------------------------------------------------

function Summary({
  title,
  cards,
  ratings,
  backLabel,
  cardLabel,
  seconds,
  times,
  onReviseSelected,
  onStudyAgain,
}: {
  title: string;
  cards: Card[];
  ratings: Map<string, Rating>;
  seconds: number;
  /** Time spent on each card, in ms. */
  times: Map<string, number>;
  backLabel: string;
  cardLabel?: (card: Card) => string | undefined;
  onReviseSelected: (cards: Card[]) => void;
  onStudyAgain: () => void;
}) {
  const colors = useColors();
  const groups = groupByRating(cards, ratings);
  // Hard cards are picked for the next round to start with; change it as you like.
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(cards.filter((c) => ratings.get(c.id) === 'hard').map((c) => c.id)),
  );
  const selectedCards = cards.filter((c) => selected.has(c.id));

  function toggle(ids: string[], on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title }} />
      <ScrollView contentContainerClassName="w-full max-w-xl self-center px-5 pb-8 pt-4">
        <View className="mb-5 items-center">
          <View className="mb-4 h-20 w-20 items-center justify-center rounded-full bg-calm-soft">
            <Icon name="trophy" size={40} color={colors.warning} />
          </View>
          <Text className="mb-1 text-3xl font-bold text-ink">Well done!</Text>
          <Text className="text-center text-base text-muted">You went through all {plural(cards.length, 'card')}.</Text>
          <View className="mt-3 flex-row items-center gap-1.5 rounded-full bg-primary-soft px-3.5 py-1.5">
            <Icon name="time-outline" size={20} color={colors.primary} />
            <Text className="text-sm font-bold text-primary">Study time {formatDuration(seconds)}</Text>
          </View>
        </View>

        {/* How it went */}
        <View className="mb-6 flex-row gap-2">
          {SESSION_GROUP_ORDER.map((rating) => {
            const count = cards.filter((c) => (ratings.get(c.id) ?? 'new') === rating).length;
            if (rating === 'new' && count === 0) return null; // only when cards were skipped
            return (
              <View
                key={rating}
                accessibilityLabel={`${SESSION_GROUP_LABELS[rating]}: ${count}`}
                className="flex-1 items-center rounded-2xl py-3"
                style={{ backgroundColor: `${ratingColors[rating]}1f` }}
              >
                <Icon name={ratingIcons[rating]} size={24} color={ratingColors[rating]} />
                <Text className="mt-1 text-2xl font-extrabold text-ink">{count}</Text>
                <Text className="text-sm font-semibold text-muted">{SESSION_GROUP_LABELS[rating]}</Text>
              </View>
            );
          })}
        </View>

        {groups.some((g) => g.rating === 'hard') ? <ScreenTip id="summary" className="mb-4" /> : null}

        <Text className="mb-1 text-xl font-bold text-ink">Revise again</Text>
        <Text className="mb-3 text-sm text-muted">Pick the cards for a new round. Hard ones are picked for you.</Text>

        {groups.map((group) => {
          const ids = group.cards.map((c) => c.id);
          const allOn = ids.every((id) => selected.has(id));
          const color = ratingColors[group.rating];
          return (
            <View key={group.rating} className="mb-4 overflow-hidden rounded-2xl border border-line bg-card">
              <View className="flex-row items-center gap-2 px-4 py-3" style={{ backgroundColor: `${color}1f` }}>
                <Icon name={ratingIcons[group.rating]} size={20} color={color} />
                <Text className="flex-1 text-base font-bold text-ink">
                  {SESSION_GROUP_LABELS[group.rating]} · {group.cards.length}
                </Text>
                <Pressable
                  onPress={() => toggle(ids, !allOn)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`${allOn ? 'Clear' : 'Select all'} ${SESSION_GROUP_LABELS[group.rating]}`}
                >
                  <Text className="text-sm font-semibold text-primary">{allOn ? 'Clear' : 'Select all'}</Text>
                </Pressable>
              </View>
              {group.cards.map((card) => {
                const on = selected.has(card.id);
                const label = cardLabel?.(card);
                return (
                  <Pressable
                    key={card.id}
                    onPress={() => toggle([card.id], !on)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    className="flex-row items-center gap-3 border-t border-line px-4 py-3 active:bg-surface"
                  >
                    <View
                      className={`h-6 w-6 items-center justify-center rounded-md border-2 ${
                        on ? 'border-primary bg-primary' : 'border-line'
                      }`}
                    >
                      {on ? <Icon name="checkmark" size={14} color={colors.white} /> : null}
                    </View>
                    <View className="flex-1">
                      <MathText className="text-base text-ink" numberOfLines={2}>
                        {card.front}
                      </MathText>
                      {label ? <Text className="text-xs text-muted">{label}</Text> : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          );
        })}

        <TimeRanking cards={cards} times={times} selected={selected} onToggle={toggle} />

        <View className="mt-2 gap-3">
          <Button
            label={selectedCards.length > 0 ? `Revise selected (${selectedCards.length})` : 'Select cards to revise'}
            icon="play"
            variant="cta"
            disabled={selectedCards.length === 0}
            onPress={() => onReviseSelected(selectedCards)}
          />
          <Button label="Study all again" icon="refresh" variant="primary" onPress={onStudyAgain} />
          <Button label={backLabel} variant="secondary" onPress={() => router.back()} />
        </View>
      </ScrollView>
    </View>
  );
}

/**
 * Which cards took longest, slowest first. Hidden until "Show" is tapped, so the
 * summary stays about how well you knew the cards; tick slow ones to revise them.
 */
function TimeRanking({
  cards,
  times,
  selected,
  onToggle,
}: {
  cards: Card[];
  times: Map<string, number>;
  selected: Set<string>;
  onToggle: (ids: string[], on: boolean) => void;
}) {
  const colors = useColors();
  const [shown, setShown] = useState(false);
  const ranked = rankByTime(cards, times);
  const slowest = ranked[0]?.ms || 1;
  const totalMs = ranked.reduce((sum, r) => sum + r.ms, 0);
  const average = cards.length > 0 ? totalMs / cards.length / 1000 : 0;
  const top3 = ranked.slice(0, 3).map((r) => r.card.id);
  const top3On = top3.length > 0 && top3.every((id) => selected.has(id));

  return (
    <View className="mb-4 overflow-hidden rounded-2xl border border-line bg-card">
      <View className="flex-row items-center gap-2 bg-primary-soft px-4 py-3">
        <Icon name="podium-outline" size={22} color={colors.primary} />
        <View className="flex-1">
          <Text className="text-base font-bold text-ink">Time per card</Text>
          <Text className="text-xs text-muted">Which cards took you longest</Text>
        </View>
        <Pressable
          onPress={() => setShown((s) => !s)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={shown ? 'Hide time ranking' : 'Show time ranking'}
          className={`flex-row items-center gap-1 rounded-full px-3 py-1.5 ${
            shown ? 'border border-primary bg-card' : 'bg-primary active:bg-primary-dark'
          }`}
        >
          <Icon name={shown ? 'eye-off-outline' : 'eye-outline'} size={18} color={shown ? colors.primary : colors.white} />
          <Text className={`text-sm font-bold ${shown ? 'text-primary' : 'text-white'}`}>{shown ? 'Hide' : 'Show'}</Text>
        </Pressable>
      </View>

      {shown ? (
        <>
          <View className="flex-row items-center justify-between border-t border-line px-4 py-2.5">
            <Text className="text-sm text-muted">
              Average <Text className="font-bold text-ink">{formatDuration(average)}</Text> a card
            </Text>
            <Pressable
              onPress={() => onToggle(top3, !top3On)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={top3On ? 'Clear slowest 3' : 'Select slowest 3'}
            >
              <Text className="text-sm font-semibold text-primary">{top3On ? 'Clear slowest 3' : 'Select slowest 3'}</Text>
            </Pressable>
          </View>
          {ranked.map(({ card, ms }, i) => {
            const on = selected.has(card.id);
            const time = formatDuration(ms / 1000);
            const podium = i < 3 && ms > 0;
            return (
              <Pressable
                key={card.id}
                onPress={() => onToggle([card.id], !on)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                accessibilityLabel={`${i + 1}. ${card.front}, ${time}`}
                className="flex-row items-center gap-3 border-t border-line px-4 py-3 active:bg-surface"
              >
                <View
                  className={`h-8 w-8 items-center justify-center rounded-full ${podium ? 'bg-cta' : 'bg-surface'}`}
                >
                  <Text className={`text-xs font-extrabold ${podium ? 'text-white' : 'text-muted'}`}>{i + 1}</Text>
                </View>
                <View className="flex-1 gap-1.5">
                  <MathText className="text-base text-ink" numberOfLines={1}>
                    {card.front}
                  </MathText>
                  <View className="h-1.5 overflow-hidden rounded-full bg-surface">
                    <View
                      className={`h-full rounded-full ${podium ? 'bg-cta' : 'bg-primary/50'}`}
                      style={{ width: `${(ms / slowest) * 100}%` }}
                    />
                  </View>
                </View>
                <Text className="w-12 text-right text-sm font-bold text-ink" style={{ fontVariant: ['tabular-nums'] }}>
                  {time}
                </Text>
                <View
                  className={`h-6 w-6 items-center justify-center rounded-md border-2 ${
                    on ? 'border-primary bg-primary' : 'border-line'
                  }`}
                >
                  {on ? <Icon name="checkmark" size={14} color={colors.white} /> : null}
                </View>
              </Pressable>
            );
          })}
        </>
      ) : (
        <Text className="border-t border-line px-4 py-3 text-sm text-muted">
          Hidden for now. Tap Show to see your slowest cards and tick them to revise.
        </Text>
      )}
    </View>
  );
}

export function Centered({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View className="flex-1 items-center justify-center bg-page px-8">
      <Stack.Screen options={{ title }} />
      <View className="w-full max-w-sm items-center">{children}</View>
    </View>
  );
}

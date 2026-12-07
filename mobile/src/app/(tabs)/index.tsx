import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ScreenTip } from '@/components/ui/screen-tip';
import { DeckBadge, Icon, plural, scaled, SectionHeader, SubjectIcon, useColors } from '@/components/ui';
import { ActivityHeatmap } from '@/components/study/activity-heatmap';
import { listActivity, type DayActivity } from '@/data/activity';
import { loadStudyData, type StudyData } from '@/data/analytics';
import { listDecks, pickContinueDeck } from '@/data/decks';
import { listGoals } from '@/data/goals';
import { getLastReadNote, type LastReadNote as LastNote } from '@/data/notes';
import { getSeen, loadInbox } from '@/data/notifications';
import type { DeckWithCount } from '@/data/types';
import { useBackgroundJobs } from '@/hooks/use-background-jobs';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { achievements, lossLines, todayNudge, type XpSummary } from '@/lib/achievements';
import { dayKey } from '@/lib/dates';
import { goalDays, goalsOn, type GoalChange } from '@/lib/goals';
import { unseen } from '@/lib/inbox';
import { goalStreaks } from '@/lib/streaks';

const NEW_DECK: Href = { pathname: '/flashcards', params: { new: 'deck' } };

/** Streaks, goals and calendar (app/consistency.tsx). */
const openConsistency = () => router.push('/consistency');
/** Every statistic (app/stats.tsx). */
const openProgress = () => router.push('/stats');

export default function HomeScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const [decks, setDecks] = useState<DeckWithCount[]>([]);
  const [activity, setActivity] = useState<Map<string, DayActivity>>(new Map());
  const [lastNote, setLastNote] = useState<LastNote | null>(null);
  const [xp, setXp] = useState<XpSummary | null>(null);
  const [goals, setGoals] = useState<GoalChange[]>([]);
  const [study, setStudy] = useState<StudyData | null>(null);
  const [news, setNews] = useState(0);
  const jobs = useBackgroundJobs();

  // Reload when Home comes back into view (e.g. after a study session).
  const load = useCallback(() => {
    listDecks(db).then(setDecks);
    getLastReadNote(db).then(setLastNote);
    listActivity(db).then((rows) => setActivity(new Map(rows.map((r) => [r.day, r]))));
    listGoals(db).then(setGoals);
    loadStudyData(db).then(
      (data) => {
        setXp(achievements(data, new Date()).level);
        setStudy(data);
      },
      (error: unknown) => console.error('Could not work out XP:', error),
    );
  }, [db]);
  useFocusEffect(load);
  useReloadAfterSync(load);

  // The bell's dot: something on the Notifications screen not seen yet (app/notifications.tsx).
  useEffect(() => {
    if (!study) return;
    let live = true;
    Promise.all([loadInbox(db, { jobs, data: study }), getSeen(db)])
      .then(([items, seen]) => live && setNews(unseen(items, seen).length))
      .catch((error: unknown) => console.error('Could not load notifications:', error));
    return () => {
      live = false;
    };
  }, [db, jobs, study]);

  // Continue with whichever was opened last: a deck studied or a note read.
  const deck = pickContinueDeck(decks);
  const continueNote = lastNote && (!deck?.lastStudiedAt || lastNote.readAt > deck.lastStudiedAt) ? lastNote : null;
  const continueDeck = continueNote ? null : deck;

  return (
    <ScrollView
      className="flex-1 bg-page"
      contentContainerClassName="px-5 pb-8"
      contentContainerStyle={{ paddingTop: insets.top + scaled(12) }}
    >
      {/* App header */}
      <View className="mb-7 flex-row items-center">
        <MaterialCommunityIcons name="book-open-variant" size={scaled(48)} color={colors.primary} />
        <View className="ml-2 flex-1">
          <Text className="text-2xl font-extrabold leading-7 text-ink">StudyMeAI</Text>
          <Text className="text-base text-ink">with FlashCard</Text>
        </View>
        <Pressable
          onPress={() => router.push('/calendar')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Calendar"
          className="mr-4"
        >
          <Icon name="calendar-outline" size={28} color={colors.ink} />
        </Pressable>
        <Pressable
          onPress={() => router.push('/notifications')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={news > 0 ? `Notifications, ${news} new` : 'Notifications'}
          className="mr-4"
        >
          <Icon name="notifications-outline" size={30} color={colors.ink} />
          {news > 0 ? <View testID="bell-dot" className="absolute right-0.5 top-0 h-3 w-3 rounded-full border-2 border-page bg-alert" /> : null}
        </Pressable>
        <Pressable
          onPress={() => router.push('/account')}
          accessibilityRole="button"
          accessibilityLabel="Account"
          className="h-12 w-12 items-center justify-center rounded-full bg-primary"
        >
          <Icon name="person-outline" size={24} color={colors.white} />
        </Pressable>
      </View>

      {/* Greeting */}
      <Text className="text-4xl font-extrabold text-ink">Hi there! 👋</Text>
      <Text className="mb-6 mt-1 text-lg text-muted">Study, create, and revise smarter.</Text>

      {/* Ask AI */}
      <Pressable
        onPress={() => router.push('/ai')}
        accessibilityRole="search"
        className="mb-7 flex-row items-center gap-3 rounded-2xl bg-surface py-2 pl-4 pr-2"
      >
        <Icon name="search-outline" size={24} color={colors.ink} />
        <Text className="flex-1 text-base text-muted" numberOfLines={1}>
          Ask AI to make notes or flashcards...
        </Text>
        <View className="h-12 w-14 items-center justify-center rounded-xl bg-primary">
          <Icon name="sparkles" size={22} color={colors.white} />
        </View>
      </Pressable>

      {/* Continue studying */}
      <SectionHeader title="Continue Studying" onMore={() => router.navigate(continueNote ? '/notes' : '/flashcards')} />
      {continueNote ? (
        <ContinueNote last={continueNote} />
      ) : continueDeck ? (
        <Pressable
          onPress={() => router.push({ pathname: '/study/[id]', params: { id: continueDeck.id } })}
          accessibilityRole="button"
          accessibilityLabel={`Continue studying ${continueDeck.name}`}
          className="mb-8 flex-row items-center gap-4 rounded-3xl bg-surface p-4 active:bg-line"
        >
          <DeckBadge name={continueDeck.name} size={60} />
          <View className="flex-1">
            <Text className="text-xl font-bold text-ink" numberOfLines={1}>
              {continueDeck.name}
            </Text>
            <Text className="text-base text-muted">{plural(continueDeck.cardCount, 'flashcard')}</Text>
          </View>
          <View className="h-12 w-12 items-center justify-center rounded-full bg-cta">
            <Icon name="play" size={22} color={colors.white} />
          </View>
        </Pressable>
      ) : (
        <Pressable
          onPress={() => router.navigate(NEW_DECK)}
          accessibilityRole="button"
          className="mb-8 flex-row items-center gap-4 rounded-3xl bg-surface p-4 active:bg-line"
        >
          <View className="h-15 w-15 items-center justify-center rounded-2xl bg-calm-soft">
            <Icon name="add" size={30} color={colors.primary} />
          </View>
          <View className="flex-1">
            <Text className="text-lg font-bold text-ink">Nothing to study yet</Text>
            <Text className="text-sm text-muted">Create a deck of flashcards, or read a note.</Text>
          </View>
        </Pressable>
      )}

      {/* Subjects (decks, for now) */}
      <SectionHeader title="Your Subjects" />
      {decks.length <= 4 ? (
        // Few subjects: fill the row like the design (up to 4 + "Add").
        <View className="flex-row gap-2">
          {decks.map((deck) => (
            <SubjectTile key={deck.id} deck={deck} fill />
          ))}
          <AddSubjectTile fill />
        </View>
      ) : (
        // Many subjects: scroll sideways.
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2">
          {decks.map((deck) => (
            <SubjectTile key={deck.id} deck={deck} />
          ))}
          <AddSubjectTile />
        </ScrollView>
      )}

      {/* Consistency: day streak and GitHub-style activity grid */}
      <View className="mt-8">
        <SectionHeader title="Consistency" onMore={openProgress} />
        <ScreenTip id="home" className="mb-3" />
        <Consistency activity={activity} goals={goals} xp={xp} />
      </View>
    </ScrollView>
  );
}

function ContinueNote({ last }: { last: LastNote }) {
  const colors = useColors();
  const { note, folder } = last;
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/note/[id]', params: { id: note.id } })}
      accessibilityRole="button"
      accessibilityLabel={`Continue reading ${note.title}`}
      className="mb-8 flex-row items-center gap-4 rounded-3xl bg-surface p-4 active:bg-line"
    >
      <View className="h-15 w-15 items-center justify-center rounded-2xl bg-calm-soft">
        <Icon
          name={note.style === 'cornell' ? 'reader-outline' : note.style === 'handwritten' ? 'brush-outline' : 'document-text-outline'}
          size={30}
          color={colors.primary}
        />
      </View>
      <View className="flex-1">
        <Text className="text-xl font-bold text-ink" numberOfLines={1}>
          {note.title}
        </Text>
        <Text className="text-base text-muted" numberOfLines={1}>
          {note.style === 'cornell' ? 'Cornell note' : note.style === 'handwritten' ? 'Handwritten note' : 'Note'}
          {folder ? ` · ${folder}` : ''}
        </Text>
      </View>
      <View className="h-12 w-12 items-center justify-center rounded-full bg-cta">
        <Icon name="book-outline" size={22} color={colors.white} />
      </View>
    </Pressable>
  );
}

function Consistency({ activity, goals, xp }: { activity: Map<string, DayActivity>; goals: GoalChange[]; xp: XpSummary | null }) {
  const colors = useColors();
  const today = new Date();
  const todayKey = dayKey(today);
  // A day counts for the streak once its study reaches the daily goal; the grid shows the same.
  const { current: streak, longest: best, frozen } = goalStreaks(activity, goals, today);
  const goal = goalsOn(goals, todayKey).dailyMinutes;
  const goalMet = goalDays(activity, goals).includes(todayKey);
  const left = Math.max(1, Math.ceil(goal - (activity.get(todayKey)?.seconds ?? 0) / 60));

  const status = goalMet
    ? 'Daily goal reached: today counts. Nice work!'
    : left < goal
      ? `${left} more ${left === 1 ? 'minute' : 'minutes'} today to ${streak > 0 ? 'keep your streak' : 'start a streak'}`
      : streak > 0
        ? `Study ${goal} minutes today to keep your streak`
        : `Study ${goal} minutes a day to start a streak`;

  return (
    <View className="rounded-3xl bg-surface p-4">
      {/* Opens the full stats; the grid below keeps its own taps, for reading a day. */}
      <Pressable
        onPress={openConsistency}
        accessibilityRole="button"
        accessibilityHint="Shows your study stats"
        className="mb-4 flex-row items-center gap-3"
      >
        <View className="h-12 w-12 items-center justify-center rounded-2xl bg-card">
          <Icon name="flame" size={28} color={streak > 0 ? colors.cta : colors.faint} />
        </View>
        <View className="flex-1">
          <Text className="text-2xl font-extrabold text-ink">{streak}-day streak</Text>
          <Text className="text-sm text-muted">{status}</Text>
        </View>
        <View className="items-end">
          <Text className="text-xs text-muted">Best</Text>
          <Text className="text-base font-bold text-ink">{plural(best, 'day')}</Text>
        </View>
        <Icon name="chevron-forward" size={20} color={colors.muted} />
      </Pressable>
      <ActivityHeatmap activity={activity} goals={goals} frozen={new Set(frozen)} today={today} />
      {xp ? <LevelBar xp={xp} /> : null}
    </View>
  );
}

/** Level and XP, opening where it came from (app/progress/achievements.tsx). */
function LevelBar({ xp }: { xp: XpSummary }) {
  const colors = useColors();
  const nudge = todayNudge(xp);
  const percent = Math.min(100, Math.max(0, ((xp.points - xp.from) / (xp.next - xp.from)) * 100));
  return (
    <Pressable
      onPress={() => router.push('/progress/achievements')}
      accessibilityRole="button"
      accessibilityLabel={`Level ${xp.level}, ${xp.points} XP, ${xp.next - xp.points} to level ${xp.level + 1}. ${xp.today} XP today`}
      className="mt-4 flex-row items-center gap-3 border-t border-line pt-4"
    >
      <View className="h-12 w-12 items-center justify-center rounded-2xl bg-calm-soft">
        <Text className="text-lg font-extrabold text-primary">{xp.level}</Text>
      </View>
      <View className="flex-1 gap-1.5">
        <View className="flex-row justify-between gap-2">
          <Text className="text-base font-bold text-ink">Level {xp.level}</Text>
          <Text className={`text-sm ${xp.today < 0 ? 'text-alert' : 'text-muted'}`}>
            {xp.today > 0 ? `+${xp.today.toLocaleString()} XP today` : xp.today < 0 ? `−${Math.abs(xp.today).toLocaleString()} XP today` : 'Study to earn XP'}
          </Text>
        </View>
        <View className="h-2 overflow-hidden rounded-full bg-line">
          <View className="h-2 rounded-full bg-primary" style={{ width: `${percent}%` }} />
        </View>
        <Text className="text-xs text-muted">
          {xp.points.toLocaleString()} XP · {(xp.next - xp.points).toLocaleString()} to level {xp.level + 1}
        </Text>
        <Text className={`text-xs font-bold ${nudge.warn ? 'text-alert' : 'text-primary'}`}>{nudge.text}</Text>
        {lossLines(xp).map((line) => (
          <Text key={line} className="text-xs font-bold text-alert">
            {line}
          </Text>
        ))}
      </View>
      <Icon name="chevron-forward" size={20} color={colors.muted} />
    </Pressable>
  );
}

function SubjectTile({ deck, fill = false }: { deck: DeckWithCount; fill?: boolean }) {
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/deck/[id]', params: { id: deck.id } })}
      accessibilityRole="button"
      accessibilityLabel={`Open subject ${deck.name}`}
      className={`h-22 items-center justify-center gap-2 rounded-2xl bg-surface px-1 active:bg-line ${
        fill ? 'flex-1' : 'w-18'
      }`}
    >
      <SubjectIcon name={deck.name} size={28} />
      <Text className="text-xs font-semibold text-ink" numberOfLines={1}>
        {deck.name}
      </Text>
    </Pressable>
  );
}

function AddSubjectTile({ fill = false }: { fill?: boolean }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => router.navigate(NEW_DECK)}
      accessibilityRole="button"
      accessibilityLabel="Add subject"
      className={`h-22 items-center justify-center gap-2 rounded-2xl bg-surface active:bg-line ${
        fill ? 'flex-1' : 'w-18'
      }`}
    >
      <Icon name="add" size={28} color={colors.primary} />
      <Text className="text-xs font-semibold text-ink">Add</Text>
    </Pressable>
  );
}

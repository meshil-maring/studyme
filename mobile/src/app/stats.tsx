import { router, type Href } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  Dropdown,
  ExploreRow,
  Glyph,
  GoalRing,
  Panel,
  StatTile,
  WeekBars,
  YearGrid,
  type DashboardIcon,
} from '@/components/stats/dashboard-parts';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { STUDY_SETTINGS } from '@/components/stats/goals-section';
import { Button, EmptyState, scaled } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useStudyData } from '@/hooks/use-study-data';
import { accuracy, deckStats } from '@/lib/card-stats';
import { dailyProgress } from '@/lib/goals';
import { todayPlan } from '@/lib/insights';
import { goalStreaks } from '@/lib/streaks';
import { inRange, percentChange, periodRange, timeStats } from '@/lib/time-stats';

const PERIODS = [
  { key: 'week', label: 'This Week' },
  { key: 'month', label: 'This Month' },
  { key: 'year', label: 'This Year' },
] as const;

const SPANS = [
  { key: '12', label: 'Last 12 Months' },
  { key: '6', label: 'Last 6 Months' },
  { key: '3', label: 'Last 3 Months' },
] as const;

const SECTIONS: { icon: DashboardIcon; title: string; detail: string; href: Href; badge?: string }[] = [
  { icon: 'calendar-month-outline', title: 'Consistency', detail: 'Streaks, goals and study calendar', href: '/consistency' },
  { icon: 'chart-bar', title: 'Study Statistics', detail: 'Study time, sessions and activity', href: '/progress/study' },
  { icon: 'layers-outline', title: 'Flashcard Statistics', detail: 'Reviews, retention and mastery', href: '/progress/flashcards' },
  { icon: 'clipboard-text-outline', title: 'Quiz Statistics', detail: 'Scores, accuracy and improvement', href: '/progress/quizzes' },
  { icon: 'book-open-outline', title: 'Subject Performance', detail: 'Progress across your subjects', href: '/progress/subjects' },
  { icon: 'trophy-outline', title: 'Achievements', detail: 'Level, XP, badges and challenges', href: '/progress/achievements' },
  { icon: 'file-chart-outline', title: 'Reports', detail: 'Weekly and monthly study summaries', href: '/progress/reports' },
  { icon: 'creation', title: 'Learning Insights', detail: 'Strong and weak topics, what to revise next', href: '/progress/insights', badge: 'AI' },
];

/** The Stats screen, opened from Home: the overview of every statistic, with links to each in full. */
export default function StatsScreen() {
  const colors = useDashboardColors();
  const insets = useSafeAreaInsets();
  const { data, failed, reload } = useStudyData();

  return (
    <ScrollView
      className="flex-1"
      style={{ backgroundColor: colors.page }}
      contentContainerClassName="px-5 pb-8"
      contentContainerStyle={{ paddingTop: insets.top + scaled(12) }}
    >
      <View className="mx-auto w-full max-w-xl">
        <Header />
        {failed ? (
          <EmptyState
            icon="alert-circle-outline"
            title="Couldn't load your stats"
            text="Your study history is safe. Try again."
            action={<Button label="Try again" onPress={reload} />}
          />
        ) : data === null ? (
          <ActivityIndicator className="mt-16" color={colors.accent} accessibilityLabel="Loading" />
        ) : (
          <Dashboard data={data} />
        )}
      </View>
    </ScrollView>
  );
}

/** Back to where the screen was opened from, and the study settings (goals and reminder). */
function Header() {
  const colors = useDashboardColors();
  return (
    <View className="mb-4 flex-row items-center justify-between gap-2">
      <Pressable
        // Opened straight from a link there is nothing behind it, so go Home.
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        accessibilityRole="button"
        accessibilityLabel="Back"
        hitSlop={10}
      >
        <Glyph name="arrow-left" size={38} color={colors.ink} />
      </Pressable>
      <Pressable
        onPress={() => router.push(STUDY_SETTINGS)}
        accessibilityRole="button"
        accessibilityLabel="Study settings"
        accessibilityHint="Change your daily and weekly goals and your study reminder"
        hitSlop={8}
        className="flex-row items-center gap-1.5 rounded-xl px-3 py-2"
        style={{ borderWidth: 1, borderColor: colors.line, backgroundColor: colors.card }}
      >
        <Glyph name="cog-outline" size={22} color={colors.ink} />
        <Text className="text-sm font-semibold" style={{ color: colors.ink }}>
          Settings
        </Text>
      </Pressable>
    </View>
  );
}

type Change = NonNullable<ReturnType<typeof percentChange>>;

/** "↑ 12%", "↓ 8%", or "↑ 999%+" for a rise past the cap; the arrow gives the direction. */
function changeText({ percent, capped }: Change): string {
  if (percent === 0) return 'Same as last week';
  return `${percent < 0 ? '↓' : '↑'} ${Math.abs(percent)}%${capped ? '+' : ''}`;
}

function changeLabel({ percent, capped }: Change): string {
  if (percent === 0) return 'The same as this time last week';
  return `${capped ? 'Over ' : ''}${Math.abs(percent)}% ${percent < 0 ? 'less' : 'more'} than this time last week`;
}

/** "12.5 h", or minutes under an hour (seconds under a minute). */
export function shortHours(seconds: number): string {
  if (seconds > 0 && seconds < 60) return `${seconds} sec`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  const hours = Math.round(seconds / 360) / 10;
  return `${hours} h`;
}

function Dashboard({ data }: { data: StudyData }) {
  const colors = useDashboardColors();
  const today = new Date();
  const [period, setPeriod] = useState<(typeof PERIODS)[number]['key']>('week');
  const [span, setSpan] = useState<(typeof SPANS)[number]['key']>('12');

  const streak = goalStreaks(data.activity, data.goals, today).current;
  const chosen = timeStats(data, period, today);
  const range = periodRange(period, today);
  const percent = accuracy(data.reviews.filter((r) => inRange(r.day, range)));

  const week = timeStats(data, 'week', today);
  const change = percentChange(week.seconds, week.previousSeconds);
  const goal = dailyProgress(data.activity, data.goals, today);

  return (
    <>
      <View className="mb-4 flex-row flex-wrap items-center justify-between gap-2">
        <View className="min-w-[55%] flex-1">
          <Text className="text-2xl font-extrabold" style={{ color: colors.ink }}>
            Consistency &amp; Stats
          </Text>
          <Text className="text-sm" style={{ color: colors.muted }}>
            Track your study habits, progress and improvement
          </Text>
        </View>
        <Dropdown label="Period" icon="calendar-blank-outline" options={PERIODS} value={period} onChange={setPeriod} />
      </View>

      <View className="flex-row flex-wrap gap-2.5">
        <StatTile highlight icon="fire" value={`${streak} ${streak === 1 ? 'Day' : 'Days'}`} label="Current Streak" />
        <StatTile icon="clock-outline" value={shortHours(chosen.seconds)} label="Study Time" />
        <StatTile icon="layers-outline" value={String(chosen.cards)} label="Cards Reviewed" />
        <StatTile icon="target" value={percent === null ? '—' : `${percent}%`} label="Review Accuracy" />
      </View>

      <View className="mt-3">
        <Panel>
          <View className="mb-2 flex-row items-center justify-between gap-2">
            <Text className="text-lg font-extrabold" style={{ color: colors.ink }}>
              Study Activity
            </Text>
            <Dropdown label="Activity shown" options={SPANS} value={span} onChange={setSpan} />
          </View>
          <YearGrid activity={data.activity} today={today} months={Number(span)} />
        </Panel>
      </View>

      <View className="mt-3 flex-row flex-wrap gap-2.5">
        <View style={{ flexGrow: 3, flexBasis: scaled(320) }}>
          <Panel style={{ flexGrow: 1 }}>
            <Text className="text-base font-extrabold" style={{ color: colors.ink }}>
              Weekly Study Time
            </Text>
            <View className="mb-3 flex-row items-baseline gap-2">
              <Text className="text-base font-extrabold" style={{ color: colors.ink }}>
                {shortHours(week.seconds)}
              </Text>
              {change !== null ? (
                <Text
                  accessibilityLabel={changeLabel(change)}
                  className="text-sm font-bold"
                  style={{ color: change.percent > 0 ? colors.accent : colors.muted }}
                >
                  {changeText(change)}
                </Text>
              ) : null}
            </View>
            <WeekBars days={week.buckets} />
          </Panel>
        </View>
        <Pressable
          onPress={() => router.push(STUDY_SETTINGS)}
          accessibilityRole="button"
          accessibilityLabel={`Daily goal: ${Math.floor(goal.seconds / 60)} of ${goal.targetSeconds / 60} minutes`}
          accessibilityHint="Opens Study settings to change your goal"
          style={{ flexGrow: 2, flexBasis: scaled(200) }}
        >
          <Panel style={{ flexGrow: 1 }}>
            <View className="flex-row items-center gap-1.5">
              <Glyph name="target" size={28} color={colors.ink} />
              <Text className="text-base font-extrabold" style={{ color: colors.ink }}>
                Daily Goal
              </Text>
            </View>
            <Text className="mb-3 text-sm" style={{ color: colors.muted }}>
              <Text className="font-bold" style={{ color: colors.ink }}>
                {Math.floor(goal.seconds / 60)}
              </Text>{' '}
              / {goal.targetSeconds / 60} min
            </Text>
            <GoalRing percent={goal.percent} />
          </Panel>
        </Pressable>
      </View>

      <Text className="mb-2 mt-5 text-lg font-extrabold" style={{ color: colors.ink }}>
        Explore
      </Text>
      <View className="gap-1.5">
        {SECTIONS.map(({ href, ...section }) => (
          <ExploreRow key={section.title} {...section} onPress={() => router.push(href)} />
        ))}
      </View>

      <InsightBanner data={data} today={today} streak={streak} />
    </>
  );
}

/** The most useful thing to say right now, from the measured numbers (lib/insights.ts). */
export function insightText(data: StudyData, today: Date, streak: number): string {
  const opening = streak >= 2 ? `You've reached your daily goal ${streak} days in a row! ` : '';
  const weak = deckStats(data, today)
    .filter((d) => d.accuracy !== null && d.standing !== 'not-enough' && d.standing !== 'strong')
    .sort((a, b) => a.accuracy! - b.accuracy!)[0];
  if (weak) return `${opening}Focus on “${weak.name}”: your review accuracy is ${weak.accuracy}% there.`;
  if (data.activity.size === 0) return 'Study a few cards and your first insight will appear here.';
  const next = todayPlan(data, today)[0];
  return next ? `${opening}${next.title}.` : `${opening}You're all done for today.`;
}

function InsightBanner({ data, today, streak }: { data: StudyData; today: Date; streak: number }) {
  const colors = useDashboardColors();
  return (
    <View className="mt-4">
      <Panel highlight>
        <View className="flex-row items-center gap-3">
          <Glyph name="star-four-points" size={44} color={colors.accent} />
          <View className="flex-1">
            <Text className="text-base font-extrabold" style={{ color: colors.ink }}>
              Your Study Insight
            </Text>
            <Text className="text-sm" style={{ color: colors.ink }}>
              {insightText(data, today, streak)}
            </Text>
          </View>
          <Pressable
            onPress={() => router.push('/progress/insights')}
            accessibilityRole="button"
            hitSlop={8}
            className="flex-row items-center rounded-full py-2 pl-3 pr-2"
            style={{ backgroundColor: colors.accent }}
          >
            <Text className="text-sm font-extrabold" style={{ color: colors.onAccent }}>
              View Plan
            </Text>
            <Glyph name="chevron-right" size={24} color={colors.onAccent} />
          </Pressable>
        </View>
      </Panel>
    </View>
  );
}

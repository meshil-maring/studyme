import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { ActivityHeatmap, dayTitle } from '@/components/study/activity-heatmap';
import { WeeklyChart } from '@/components/study/weekly-chart';
import { Button, EmptyState, Icon, plural, SectionHeader, useColors, type IconName } from '@/components/ui';
import { listActivity, type DayActivity } from '@/data/activity';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { addDays, currentStreak, fromDayKey, longestStreak } from '@/lib/dates';
import { bestDay, monthlyTotals, sumDays, sumRange, weekdayCounts, weeklyTotals } from '@/lib/study-stats';

const WEEKS_SHOWN = 8;
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Everything about the study habit: streaks, totals, weeks, months and records. */
export default function ConsistencyScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const [activity, setActivity] = useState<Map<string, DayActivity> | null>(null); // null = loading

  const load = useCallback(() => {
    listActivity(db).then((rows) => setActivity(new Map(rows.map((r) => [r.day, r]))));
  }, [db]);
  useFocusEffect(load);
  useReloadAfterSync(load);

  if (activity === null) return <View className="flex-1 bg-page" />;

  if (activity.size === 0) {
    return (
      <View className="flex-1 bg-page">
        <EmptyState
          icon="flame-outline"
          title="No study yet"
          text="Study a card to start a streak. Your stats will build up here."
          action={<Button label="Go to flashcards" onPress={() => router.navigate('/flashcards')} />}
        />
      </View>
    );
  }

  const today = new Date();
  const studiedDays = new Set(activity.keys());
  const streak = currentStreak(studiedDays, today);
  const best = longestStreak(studiedDays);
  const total = sumDays(activity.values());
  const week = sumRange(activity, today, 7);
  const weekBefore = sumRange(activity, addDays(today, -7), 7);
  const month = sumRange(activity, today, 30);
  const mostTime = bestDay(activity, 'seconds');
  const mostCards = bestDay(activity, 'cards');
  const weekdays = weekdayCounts(activity);
  const usualWeekday = weekdays.indexOf(Math.max(...weekdays));
  const dateOf = (entry: DayActivity) => {
    const date = fromDayKey(entry.day);
    const title = dayTitle(date, today);
    return date.getFullYear() === today.getFullYear() ? title : `${title}, ${date.getFullYear()}`;
  };

  return (
    <ScrollView className="flex-1 bg-page" contentContainerClassName="px-5 pb-10 pt-3">
      <View className="flex-row gap-3">
        <Stat icon="flame" color={streak > 0 ? colors.cta : colors.faint} label="Current streak" value={plural(streak, 'day')} />
        <Stat icon="trophy-outline" color={colors.warning} label="Best streak" value={plural(best, 'day')} />
      </View>

      <Section title="How regular you are">
        <Meter label="Last 7 days" studied={week.days} of={7} />
        <Meter label="Last 30 days" studied={month.days} of={30} />
        <Text className="text-sm text-muted">{compareWeeks(week.days, weekBefore.days)}</Text>
      </Section>

      <Section title="All time">
        <Row label="Days studied" value={plural(total.days, 'day')} />
        <Row label="Study time" value={formatStudyTotal(total.seconds)} />
        <Row label="Cards reviewed" value={plural(total.cards, 'card')} />
        <Row label="Time per study day" value={formatStudyTotal(total.seconds / total.days)} />
        <Row label="Cards per study day" value={plural(Math.round(total.cards / total.days), 'card')} />
      </Section>

      <Section title={`Last ${WEEKS_SHOWN} weeks`}>
        <WeeklyChart weeks={weeklyTotals(activity, today, WEEKS_SHOWN)} />
      </Section>

      <Section title="Your records">
        {mostTime ? (
          <Row label="Longest study day" detail={dateOf(mostTime)} value={formatStudyTotal(mostTime.seconds)} />
        ) : null}
        {mostCards ? (
          <Row label="Most cards in a day" detail={dateOf(mostCards)} value={plural(mostCards.cards, 'card')} />
        ) : null}
        <Row
          label="Your usual day"
          detail={`Studied on ${plural(weekdays[usualWeekday], WEEKDAYS[usualWeekday])}`}
          value={WEEKDAYS[usualWeekday]}
        />
      </Section>

      <Section title="Activity">
        <ActivityHeatmap activity={activity} today={today} />
      </Section>

      <Section title="By month">
        {monthlyTotals(activity).map((m) => (
          <Row
            key={`${m.year}-${m.month}`}
            label={`${MONTHS[m.month]} ${m.year}`}
            detail={`${plural(m.days, 'day')} studied`}
            value={[m.seconds > 0 ? formatStudyTotal(m.seconds) : '', m.cards > 0 ? plural(m.cards, 'card') : '']
              .filter(Boolean)
              .join(' · ')}
          />
        ))}
      </Section>

      <Pressable
        onPress={() => router.push({ pathname: '/help/[topic]', params: { topic: 'streak' } })}
        accessibilityRole="link"
        className="mt-6 self-center"
        hitSlop={8}
      >
        <Text className="text-sm font-semibold text-muted underline">How streaks are counted</Text>
      </Pressable>
    </ScrollView>
  );
}

/** This week's study days next to the week before, in words. */
function compareWeeks(now: number, before: number): string {
  if (now === before) return `Same as the 7 days before: ${plural(before, 'day')}.`;
  const difference = Math.abs(now - before);
  return `${plural(difference, 'day')} ${now > before ? 'more' : 'fewer'} than the 7 days before.`;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View className="mt-6">
      <SectionHeader title={title} />
      <View className="gap-3 rounded-3xl bg-surface p-4">{children}</View>
    </View>
  );
}

function Stat({ icon, color, label, value }: { icon: IconName; color: string; label: string; value: string }) {
  return (
    <View accessible accessibilityLabel={`${label}: ${value}`} className="flex-1 rounded-3xl bg-surface p-4">
      <Icon name={icon} size={28} color={color} />
      <Text className="mt-2 text-2xl font-extrabold text-ink">{value}</Text>
      <Text className="text-sm text-muted">{label}</Text>
    </View>
  );
}

/** "Last 7 days · 5 of 7 days" over a bar filled that far. */
function Meter({ label, studied, of }: { label: string; studied: number; of: number }) {
  const percent = Math.round((studied / of) * 100);
  return (
    <View accessible accessibilityLabel={`${label}: studied ${studied} of ${of} days`}>
      <View className="mb-1.5 flex-row justify-between">
        <Text className="text-sm font-semibold text-ink">{label}</Text>
        <Text className="text-sm text-ink">
          {studied} of {of} days · {percent}%
        </Text>
      </View>
      <View className="h-3 overflow-hidden rounded-full bg-line">
        <View className="h-3 rounded-full bg-calm" style={{ width: `${percent}%` }} />
      </View>
    </View>
  );
}

function Row({ label, detail, value }: { label: string; detail?: string; value: string }) {
  return (
    <View className="flex-row items-center justify-between gap-3">
      <View className="flex-1">
        <Text className="text-sm font-semibold text-ink">{label}</Text>
        {detail ? <Text className="text-xs text-muted">{detail}</Text> : null}
      </View>
      <Text className="text-sm text-ink">{value}</Text>
    </View>
  );
}

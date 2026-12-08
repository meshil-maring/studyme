import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Glyph } from '@/components/stats/dashboard-parts';
import { Icon, plural, useColors } from '@/components/ui';
import { loadStudyData } from '@/data/analytics';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { achievements } from '@/lib/achievements';

type Summary = ReturnType<typeof achievements>;

export const hours = (seconds: number) => {
  const h = seconds / 3600;
  return h >= 10 ? `${Math.round(h).toLocaleString()} h` : `${Math.round(h * 10) / 10} h`;
};

/**
 * The student's profile: level and XP, what they have done in total (study hours, streaks, cards,
 * topics, exercises, quizzes) and their badges, opening the full list.
 *
 * `compact`: a short card for the sign-in screen — the guest's progress on this device (level and
 * four headline numbers), which moves into the account when they sign in.
 */
/** The student's level, totals and badges from this device's study data; null until loaded. */
export function useProgressSummary(): Summary | null {
  const db = useSQLiteContext();
  const [summary, setSummary] = useState<Summary | null>(null);

  const load = useCallback(() => {
    let live = true;
    loadStudyData(db).then(
      (data) => live && setSummary(achievements(data, new Date())),
      () => live && setSummary(null),
    );
    return () => {
      live = false;
    };
  }, [db]);
  useFocusEffect(load);
  useReloadAfterSync(load);
  return summary;
}

export function ProfileSummary({ compact = false }: { compact?: boolean } = {}) {
  const colors = useColors();
  const summary = useProgressSummary();
  if (!summary) return null;

  const { level, totals, list, earned } = summary;
  const top = list.filter((a) => a.unbreakable);
  const unbroken = top.filter((a) => a.earnedOn).length;
  const percent = Math.min(100, Math.max(0, ((level.points - level.from) / (level.next - level.from)) * 100));
  const facts: [icon: Parameters<typeof Glyph>[0]['name'], value: string, label: string][] = [
    ['clock-outline', hours(totals.studySeconds), 'studied'],
    ['calendar-check-outline', totals.studyDays.toLocaleString(), totals.studyDays === 1 ? 'study day' : 'study days'],
    ['fire', plural(totals.currentStreak, 'day'), 'current streak'],
    ['trophy-outline', plural(totals.longestStreak, 'day'), 'longest streak'],
    ['layers-outline', totals.cards.toLocaleString(), 'cards reviewed'],
    ['target', totals.goalDays.toLocaleString(), 'daily goals met'],
    ['map-marker-path', totals.topics.toLocaleString(), 'path topics done'],
    ['code-braces', totals.exercises.toLocaleString(), 'exercises solved'],
    ['help-circle-outline', totals.quizzes.toLocaleString(), 'quizzes taken'],
    ['flag-outline', totals.challenges.toLocaleString(), 'challenges done'],
  ];

  if (compact) {
    const fresh = level.points === 0 && earned.length === 0;
    const headline: [icon: Parameters<typeof Glyph>[0]['name'], value: string, label: string][] = [
      ['clock-outline', hours(totals.studySeconds), 'studied'],
      ['fire', totals.currentStreak.toLocaleString(), 'day streak'],
      ['layers-outline', totals.cards.toLocaleString(), 'cards'],
      ['medal-outline', earned.length.toLocaleString(), earned.length === 1 ? 'badge' : 'badges'],
    ];
    return (
      <Pressable
        onPress={() => router.push('/progress/achievements')}
        accessibilityRole="button"
        accessibilityLabel={`Your progress on this device: level ${level.level}, ${level.points} XP. See all achievements`}
        className="gap-4 rounded-3xl bg-surface p-4 active:opacity-80"
      >
        <View className="flex-row items-center gap-3">
          <View className="h-11 w-11 items-center justify-center rounded-xl bg-primary">
            <Text className="text-lg font-extrabold text-white">{level.level}</Text>
          </View>
          <View className="flex-1 gap-1">
            <View className="flex-row items-baseline justify-between gap-2">
              <Text className="text-base font-extrabold text-ink">Level {level.level}</Text>
              <Text className="text-xs text-muted">
                {(level.next - level.points).toLocaleString()} XP to level {level.level + 1}
              </Text>
            </View>
            <View className="h-1.5 overflow-hidden rounded-full bg-line">
              <View className="h-1.5 rounded-full bg-primary" style={{ width: `${percent}%` }} />
            </View>
          </View>
          <Icon name="chevron-forward" size={18} color={colors.muted} />
        </View>
        {fresh ? (
          <Text className="text-sm text-muted">
            Nothing studied yet. Your XP, streaks and badges will show up here as you go.
          </Text>
        ) : (
          <View className="flex-row">
            {headline.map(([icon, value, label]) => (
              <View key={label} accessible accessibilityLabel={`${value} ${label}`} className="flex-1 items-center gap-0.5">
                <Glyph name={icon} size={20} color={colors.primary} />
                <Text className="text-base font-extrabold text-ink" numberOfLines={1}>
                  {value}
                </Text>
                <Text className="text-xs text-muted" numberOfLines={1}>
                  {label}
                </Text>
              </View>
            ))}
          </View>
        )}
      </Pressable>
    );
  }

  return (
    <View className="gap-4 rounded-3xl bg-surface p-5">
      <Pressable
        onPress={() => router.push('/progress/achievements')}
        accessibilityRole="button"
        accessibilityLabel={`Level ${level.level}, ${level.points} XP. See all achievements`}
        className="flex-row items-center gap-3"
      >
        <View className="h-14 w-14 items-center justify-center rounded-2xl bg-primary">
          <Text className="text-2xl font-extrabold text-white">{level.level}</Text>
        </View>
        <View className="flex-1 gap-1.5">
          <View className="flex-row justify-between gap-2">
            <Text className="text-lg font-extrabold text-ink">Level {level.level}</Text>
            <Text className="text-sm text-muted">{level.points.toLocaleString()} XP</Text>
          </View>
          <View className="h-2 overflow-hidden rounded-full bg-line">
            <View className="h-2 rounded-full bg-primary" style={{ width: `${percent}%` }} />
          </View>
          <Text className="text-xs text-muted">
            {(level.next - level.points).toLocaleString()} XP to level {level.level + 1}
          </Text>
        </View>
        <Icon name="chevron-forward" size={20} color={colors.muted} />
      </Pressable>

      <View className="flex-row flex-wrap gap-2">
        {facts.map(([icon, value, label]) => (
          <View key={label} accessible accessibilityLabel={`${value} ${label}`} className="min-w-[45%] flex-1 flex-row items-center gap-2 rounded-2xl bg-card p-3">
            <Glyph name={icon} size={24} color={colors.primary} />
            <View className="flex-1">
              <Text className="text-base font-extrabold text-ink" numberOfLines={1}>
                {value}
              </Text>
              <Text className="text-xs text-muted" numberOfLines={1}>
                {label}
              </Text>
            </View>
          </View>
        ))}
      </View>

      <Pressable
        onPress={() => router.push('/progress/achievements')}
        accessibilityRole="button"
        accessibilityLabel={`${earned.length} of ${list.length} badges earned, ${unbroken} of ${top.length} unbreakable. See all`}
        className="gap-2"
      >
        <View className="flex-row items-center justify-between">
          <Text className="text-base font-bold text-ink">
            Badges · {earned.length} of {list.length}
          </Text>
          <Text className="text-sm font-bold text-cta">
            Unbreakable {unbroken} of {top.length}
          </Text>
        </View>
        {earned.length === 0 ? (
          <Text className="text-sm text-muted">Study to earn your first badge.</Text>
        ) : (
          <View className="flex-row flex-wrap gap-2">
            {earned.slice(0, 6).map((a) => (
              <View key={a.id} className={`rounded-full px-3 py-1 ${a.unbreakable ? 'bg-cta' : 'bg-calm-soft'}`}>
                <Text className={`text-xs font-bold ${a.unbreakable ? 'text-white' : 'text-ink'}`} numberOfLines={1}>
                  {a.title}
                </Text>
              </View>
            ))}
          </View>
        )}
        <Text className="text-sm font-bold text-primary">See all achievements</Text>
      </Pressable>
    </View>
  );
}

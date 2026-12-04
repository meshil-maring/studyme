import type { SQLiteDatabase } from 'expo-sqlite';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Meter, Section, Stepper } from '@/components/stats/parts';
import { Button, plural } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { saveGoals } from '@/data/goals';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { dayKey } from '@/lib/dates';
import { dailyProgress, GOAL_LIMITS, goalsOn, weeklyProgress, type Goals } from '@/lib/goals';

/** Study settings (app/progress/settings.tsx): the goals and the study reminder. */
export const STUDY_SETTINGS = '/progress/settings';

/** How today and this week are going against the goals, which are changed in Study settings. */
export function GoalsSection({ data, today }: { data: StudyData; today: Date }) {
  const day = dailyProgress(data.activity, data.goals, today);
  const week = weeklyProgress(data.activity, data.goals, today);

  return (
    <Section title="Goals" note="Days before you change a goal keep being counted against the goal you had then.">
      <Meter label="Today" value={`${day.percent}%`} percent={day.percent} />
      <Text className="text-sm text-muted">
        {formatStudyTotal(day.seconds)} done ·{' '}
        {day.met ? 'Daily goal met' : `${formatStudyTotal(day.remainingSeconds)} to go`}
      </Text>
      <Meter
        label="This week: study time"
        value={`${formatStudyTotal(week.seconds)} of ${formatStudyTotal(week.targetSeconds)}`}
        percent={week.timePercent}
      />
      <Meter label="This week: active days" value={`${week.days} of ${plural(week.targetDays, 'day')}`} percent={week.daysPercent} />
      <Pressable onPress={() => router.push(STUDY_SETTINGS)} accessibilityRole="button" hitSlop={8} className="self-start">
        <Text className="text-sm font-semibold text-ink underline">Change goals and reminder</Text>
      </Pressable>
    </Section>
  );
}

const same = (a: Goals, b: Goals) =>
  a.dailyMinutes === b.dailyMinutes && a.weeklyMinutes === b.weeklyMinutes && a.weeklyDays === b.weeklyDays;

/** Changing the daily and weekly goals (Study settings). A change counts from today on. */
export function GoalSettings({ db, data, today }: { db: SQLiteDatabase; data: StudyData; today: Date }) {
  // The goals as saved, and as being changed here.
  const [saved, setSaved] = useState<Goals>(() => goalsOn(data.goals, dayKey(today)));
  const [draft, setDraft] = useState<Goals>(saved);
  const [justSaved, setJustSaved] = useState(false);
  const [problem, setProblem] = useState('');
  const changed = !same(draft, saved);

  const set = (patch: Partial<Goals>) => {
    setJustSaved(false);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const save = async () => {
    try {
      await saveGoals(db, draft);
      setSaved(draft);
      setJustSaved(true);
      setProblem('');
    } catch (error) {
      console.error('Could not save the goals:', error);
      setProblem("Couldn't save your goals. Try again.");
    }
  };

  return (
    <Section
      title="Goals"
      note="A day counts for your streak once your study time reaches the daily goal. A change counts from today; earlier days keep the goal they had."
    >
      <Stepper label="Minutes a day" value={draft.dailyMinutes} text={`${draft.dailyMinutes} min`} {...GOAL_LIMITS.dailyMinutes} onChange={(dailyMinutes) => set({ dailyMinutes })} />
      <Stepper label="Minutes a week" value={draft.weeklyMinutes} text={`${draft.weeklyMinutes} min`} {...GOAL_LIMITS.weeklyMinutes} onChange={(weeklyMinutes) => set({ weeklyMinutes })} />
      <Stepper label="Days a week" value={draft.weeklyDays} text={plural(draft.weeklyDays, 'day')} {...GOAL_LIMITS.weeklyDays} onChange={(weeklyDays) => set({ weeklyDays })} />
      {changed ? (
        <View className="flex-row gap-2">
          <Button label="Cancel" variant="secondary" onPress={() => setDraft(saved)} className="flex-1" />
          <Button label="Save goals" onPress={save} className="flex-1" />
        </View>
      ) : justSaved ? (
        <Text accessibilityLiveRegion="polite" className="text-sm font-semibold text-ink">
          Saved. Your new goals count from today.
        </Text>
      ) : null}
      {problem ? <Text className="text-sm text-ink">{problem}</Text> : null}
    </Section>
  );
}

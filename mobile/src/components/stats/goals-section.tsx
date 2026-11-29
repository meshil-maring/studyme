import type { SQLiteDatabase } from 'expo-sqlite';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Meter, Section, Stepper } from '@/components/stats/parts';
import { Button, plural } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { saveGoals } from '@/data/goals';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { dayKey } from '@/lib/dates';
import { dailyProgress, GOAL_LIMITS, goalsOn, weeklyProgress, type Goals } from '@/lib/goals';

/** Today's and this week's goals, and changing them. */
export function GoalsSection({ db, data, today, onChange }: { db: SQLiteDatabase; data: StudyData; today: Date; onChange: () => void }) {
  const current = goalsOn(data.goals, dayKey(today));
  const [draft, setDraft] = useState<Goals | null>(null); // null = not editing
  const day = dailyProgress(data.activity, data.goals, today);
  const week = weeklyProgress(data.activity, data.goals, today);

  const set = (patch: Partial<Goals>) => setDraft((d) => ({ ...d!, ...patch }));
  const save = async () => {
    await saveGoals(db, draft!);
    setDraft(null);
    onChange();
  };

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

      {draft ? (
        <View className="gap-3 border-t border-line pt-3">
          <Stepper label="Minutes a day" value={draft.dailyMinutes} text={`${draft.dailyMinutes} min`} {...GOAL_LIMITS.dailyMinutes} onChange={(dailyMinutes) => set({ dailyMinutes })} />
          <Stepper label="Minutes a week" value={draft.weeklyMinutes} text={`${draft.weeklyMinutes} min`} {...GOAL_LIMITS.weeklyMinutes} onChange={(weeklyMinutes) => set({ weeklyMinutes })} />
          <Stepper label="Days a week" value={draft.weeklyDays} text={plural(draft.weeklyDays, 'day')} {...GOAL_LIMITS.weeklyDays} onChange={(weeklyDays) => set({ weeklyDays })} />
          <View className="flex-row gap-2">
            <Button label="Cancel" variant="secondary" onPress={() => setDraft(null)} className="flex-1" />
            <Button label="Save goals" onPress={save} className="flex-1" />
          </View>
        </View>
      ) : (
        <Pressable onPress={() => setDraft(current)} accessibilityRole="button" hitSlop={8} className="self-start">
          <Text className="text-sm font-semibold text-ink underline">Change goals</Text>
        </Pressable>
      )}
    </Section>
  );
}

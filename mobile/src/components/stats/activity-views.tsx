import { useState } from 'react';
import { Text, View } from 'react-native';

import { Choices } from '@/components/stats/parts';
import { ActivityHeatmap, describeGoalDay } from '@/components/study/activity-heatmap';
import { scaled, useColors } from '@/components/ui';
import type { DayActivity } from '@/data/activity';
import { addDays, dayKey, WEEKDAYS } from '@/lib/dates';
import { goalLevel, goalsOn, UNDER_GOAL, type GoalChange } from '@/lib/goals';

const VIEWS = [
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'year', label: 'Year' },
] as const;

type Props = {
  activity: ReadonlyMap<string, DayActivity>;
  /** The daily goal over time: each day is judged against the goal it had. */
  goals: GoalChange[];
  /** Days a streak freeze covered. */
  frozen?: ReadonlySet<string>;
  today: Date;
};

/** The activity heatmap over the last 7 days, 5 weeks or year. */
export function ActivityViews({ activity, goals, frozen, today }: Props) {
  const [view, setView] = useState<(typeof VIEWS)[number]['key']>('month');
  return (
    <View className="gap-3">
      <Choices options={VIEWS} value={view} onChange={setView} />
      {view === 'week' ? (
        <LastWeek activity={activity} goals={goals} frozen={frozen} today={today} />
      ) : (
        <ActivityHeatmap
          key={view}
          activity={activity}
          goals={goals}
          frozen={frozen}
          today={today}
          showWeeks={view === 'year' ? 53 : 5}
        />
      )}
    </View>
  );
}

function LastWeek({ activity, goals, frozen, today }: Props) {
  const colors = useColors();
  const todayKey = dayKey(today);
  return (
    <View className="gap-2">
      {Array.from({ length: 7 }, (_, i) => addDays(today, i - 6)).map((date) => {
        const key = dayKey(date);
        const entry = activity.get(key);
        const goal = goalsOn(goals, key).dailyMinutes;
        const level = goalLevel(entry, goal);
        const under = level === UNDER_GOAL;
        return (
          <View key={key} accessible className="flex-row items-center gap-3">
            <View
              style={{
                width: scaled(26),
                height: scaled(26),
                borderRadius: scaled(6),
                backgroundColor: colors.heat[under ? 0 : level],
                borderWidth: under ? 1.5 : 0,
                borderColor: colors.heatShort,
              }}
            />
            <Text className="flex-1 text-sm font-semibold text-ink">{WEEKDAYS[date.getDay()]}</Text>
            <Text className="shrink text-right text-sm text-ink">
              {frozen?.has(key) ? 'Streak freeze used' : describeGoalDay(entry, goal, key === todayKey)}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

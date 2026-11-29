import { useState } from 'react';
import { Text, View } from 'react-native';

import { Choices } from '@/components/stats/parts';
import { ActivityHeatmap, activityLevel, describeDay } from '@/components/study/activity-heatmap';
import { scaled, useColors } from '@/components/ui';
import type { DayActivity } from '@/data/activity';
import { addDays, dayKey, WEEKDAYS } from '@/lib/dates';

const VIEWS = [
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'year', label: 'Year' },
] as const;

/** The activity heatmap over the last 7 days, 5 weeks or year. */
export function ActivityViews({ activity, today }: { activity: ReadonlyMap<string, DayActivity>; today: Date }) {
  const [view, setView] = useState<(typeof VIEWS)[number]['key']>('month');
  return (
    <View className="gap-3">
      <Choices options={VIEWS} value={view} onChange={setView} />
      {view === 'week' ? (
        <LastWeek activity={activity} today={today} />
      ) : (
        <ActivityHeatmap key={view} activity={activity} today={today} showWeeks={view === 'year' ? 53 : 5} />
      )}
    </View>
  );
}

function LastWeek({ activity, today }: { activity: ReadonlyMap<string, DayActivity>; today: Date }) {
  const colors = useColors();
  return (
    <View className="gap-2">
      {Array.from({ length: 7 }, (_, i) => addDays(today, i - 6)).map((date) => {
        const entry = activity.get(dayKey(date));
        return (
          <View key={dayKey(date)} accessible className="flex-row items-center gap-3">
            <View
              style={{
                width: scaled(26),
                height: scaled(26),
                borderRadius: scaled(6),
                backgroundColor: colors.heat[activityLevel(entry?.cards ?? 0, entry?.seconds ?? 0)],
              }}
            />
            <Text className="flex-1 text-sm font-semibold text-ink">{WEEKDAYS[date.getDay()]}</Text>
            <Text className="text-sm text-ink">{describeDay(entry)}</Text>
          </View>
        );
      })}
    </View>
  );
}

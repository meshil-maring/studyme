import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { dayTitle, describeGoalDay } from '@/components/study/activity-heatmap';
import { Pager } from '@/components/stats/parts';
import { scaled, useColors } from '@/components/ui';
import type { DayActivity } from '@/data/activity';
import { addDays, dayKey, fromDayKey, MONTHS, WEEKDAYS } from '@/lib/dates';
import { goalLevel, goalsOn, UNDER_GOAL, type GoalChange } from '@/lib/goals';
import { calendarMonth } from '@/lib/time-stats';

type Props = {
  activity: ReadonlyMap<string, DayActivity>;
  /** The daily goal over time: each day is judged against the goal it had. */
  goals: GoalChange[];
  today: Date;
  /** Days a streak freeze covered. */
  frozen?: ReadonlySet<string>;
};

/**
 * A month at a time: days that met their daily goal are filled, darker the longer the study; days
 * under it are only outlined. Tap a day to read it.
 */
export function StudyCalendar({ activity, goals, today, frozen }: Props) {
  const colors = useColors();
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const month = calendarMonth(today, offset);
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  // Blank squares before the 1st, then the days.
  const cells: (Date | null)[] = [
    ...Array.from({ length: month.getDay() }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => addDays(month, i)),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const todayKey = dayKey(today);
  const first = [...activity.keys()].sort()[0];
  const hasEarlier = !!first && dayKey(month) > first;
  const selectedKey = selected ?? todayKey;
  const dayText = (key: string) =>
    frozen?.has(key)
      ? 'Streak freeze used'
      : describeGoalDay(activity.get(key), goalsOn(goals, key).dailyMinutes, key === todayKey);

  return (
    <View>
      <Pager
        label={`${MONTHS[month.getMonth()]} ${month.getFullYear()}`}
        onPrevious={hasEarlier ? () => setOffset(offset - 1) : undefined}
        onNext={offset < 0 ? () => setOffset(offset + 1) : undefined}
      />
      <View className="mt-3 flex-row">
        {WEEKDAYS.map((day) => (
          <Text key={day} className="flex-1 text-center text-xs text-muted">
            {day.slice(0, 2)}
          </Text>
        ))}
      </View>
      {Array.from({ length: cells.length / 7 }, (_, week) => (
        <View key={week} className="mt-1 flex-row">
          {cells.slice(week * 7, week * 7 + 7).map((date, i) => {
            if (!date) return <View key={i} className="flex-1" />;
            const key = dayKey(date);
            const level = goalLevel(activity.get(key), goalsOn(goals, key).dailyMinutes);
            const under = level === UNDER_GOAL;
            const future = key > todayKey;
            const isSelected = key === selectedKey;
            const isFrozen = frozen?.has(key) ?? false;
            return (
              <Pressable
                key={i}
                disabled={future}
                onPress={() => setSelected(key)}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected, disabled: future }}
                accessibilityLabel={`${dayTitle(date, today)}: ${dayText(key)}`}
                className="flex-1 items-center"
              >
                <View
                  className="items-center justify-center"
                  style={{
                    width: scaled(52),
                    height: scaled(52),
                    borderRadius: scaled(12),
                    // Filled when the goal was met; only outlined in yellow when under it.
                    backgroundColor: future ? 'transparent' : colors.heat[under ? 0 : level],
                    borderWidth: isSelected ? 2.5 : isFrozen || under ? 1.5 : 0,
                    borderStyle: isFrozen && !isSelected ? 'dashed' : 'solid',
                    borderColor: isSelected || isFrozen ? colors.primary : colors.heatShort,
                  }}
                >
                  <Text className={`text-xs ${future ? 'text-muted' : level >= 3 ? 'font-bold text-white' : 'text-ink'}`}>
                    {date.getDate()}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
      <View accessibilityLiveRegion="polite" className="mt-3 flex-row items-center justify-between rounded-2xl bg-card px-3 py-2">
        <Text className="text-sm font-semibold text-ink">{dayTitle(fromDayKey(selectedKey), today)}</Text>
        <Text className="ml-3 shrink text-right text-sm text-ink">{dayText(selectedKey)}</Text>
      </View>
    </View>
  );
}

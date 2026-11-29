import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { activityLevel, dayTitle, describeDay } from '@/components/study/activity-heatmap';
import { Pager } from '@/components/stats/parts';
import { scaled, useColors } from '@/components/ui';
import type { DayActivity } from '@/data/activity';
import { addDays, dayKey, fromDayKey, MONTHS, WEEKDAYS } from '@/lib/dates';
import { calendarMonth } from '@/lib/time-stats';

type Props = {
  activity: ReadonlyMap<string, DayActivity>;
  today: Date;
  /** Days a streak freeze covered. */
  frozen?: ReadonlySet<string>;
};

/** A month at a time; darker days had more study. Tap a day to read it. */
export function StudyCalendar({ activity, today, frozen }: Props) {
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
            const entry = activity.get(key);
            const level = activityLevel(entry?.cards ?? 0, entry?.seconds ?? 0);
            const future = key > todayKey;
            const isFrozen = frozen?.has(key) ?? false;
            return (
              <Pressable
                key={i}
                disabled={future}
                onPress={() => setSelected(key)}
                accessibilityRole="button"
                accessibilityState={{ selected: key === selectedKey, disabled: future }}
                accessibilityLabel={`${dayTitle(date, today)}: ${isFrozen ? 'Streak freeze used' : describeDay(entry)}`}
                className="flex-1 items-center"
              >
                <View
                  className="items-center justify-center"
                  style={{
                    width: scaled(52),
                    height: scaled(52),
                    borderRadius: scaled(12),
                    backgroundColor: future ? 'transparent' : colors.heat[level],
                    borderWidth: key === selectedKey ? 2.5 : isFrozen ? 1.5 : 0,
                    borderStyle: isFrozen && key !== selectedKey ? 'dashed' : 'solid',
                    borderColor: colors.primary,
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
        <Text className="text-sm text-ink">
          {frozen?.has(selectedKey) ? 'Streak freeze used' : describeDay(activity.get(selectedKey))}
        </Text>
      </View>
    </View>
  );
}

import { Pressable, Text, View } from 'react-native';

import { scaled, useColors } from '@/components/ui';
import { monthCells, type AgendaTone } from '@/lib/calendar';
import { fromDayKey, MONTHS, WEEKDAY_NAMES, WEEKDAYS } from '@/lib/dates';

/** "Wednesday, Dec 9 2026", for screen readers. */
export function fullDay(day: string): string {
  const date = fromDayKey(day);
  return `${WEEKDAY_NAMES[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()} ${date.getFullYear()}`;
}

/**
 * One month, a week to a row from Sunday: tap a day to choose it. The chosen day is filled, today
 * ringed, and each day can carry up to four coloured marks (what's on it). Used by the Calendar and
 * by the day picker in forms.
 */
export function MonthGrid({
  month,
  selected,
  today,
  onSelect,
  marks,
  disabled,
  describe,
  compact = false,
}: {
  /** Any day in the month to show. */
  month: Date;
  selected: string | null;
  today: string;
  onSelect: (day: string) => void;
  /** The colours of a day's marks. */
  marks?: (day: string) => AgendaTone[];
  /** Days that can't be chosen, e.g. before today. */
  disabled?: (day: string) => boolean;
  /** What's on a day, read out after its date. */
  describe?: (day: string) => string;
  /** Smaller cells, for a picker inside a form. */
  compact?: boolean;
}) {
  const colors = useColors();
  const cells = monthCells(month);
  const size = scaled(compact ? 38 : 46);
  return (
    <View accessibilityLabel={`${MONTHS[month.getMonth()]} ${month.getFullYear()}`}>
      <View className="flex-row">
        {WEEKDAYS.map((name) => (
          <Text key={name} className="flex-1 text-center text-xs font-semibold text-muted">
            {name.slice(0, 2)}
          </Text>
        ))}
      </View>
      {Array.from({ length: cells.length / 7 }, (_, week) => (
        <View key={week} className="mt-1 flex-row">
          {cells.slice(week * 7, week * 7 + 7).map((day, i) => {
            if (!day) return <View key={i} className="flex-1" />;
            const isSelected = day === selected;
            const isToday = day === today;
            const off = disabled?.(day) ?? false;
            const dayMarks = marks?.(day) ?? [];
            const about = describe?.(day);
            return (
              <Pressable
                key={day}
                onPress={() => onSelect(day)}
                disabled={off}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected, disabled: off }}
                accessibilityLabel={`${isToday ? 'Today, ' : ''}${fullDay(day)}${about ? `: ${about}` : ''}`}
                className="flex-1 items-center"
              >
                <View
                  className={`items-center justify-center rounded-xl ${isSelected ? 'bg-primary' : 'active:bg-surface'}`}
                  style={{
                    width: size,
                    height: size,
                    borderWidth: isToday && !isSelected ? 1.5 : 0,
                    borderColor: colors.primary,
                  }}
                >
                  <Text
                    className={`text-sm ${isSelected ? 'font-bold text-white' : isToday ? 'font-bold text-primary' : 'text-ink'}`}
                    style={off && !isSelected ? { color: colors.faint } : undefined}
                  >
                    {fromDayKey(day).getDate()}
                  </Text>
                  <View className="h-1.5 flex-row gap-0.5" style={{ marginTop: compact ? 1 : 3 }}>
                    {dayMarks.map((tone) => (
                      <View
                        key={tone}
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: isSelected ? colors.white : colors[tone] }}
                      />
                    ))}
                  </View>
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

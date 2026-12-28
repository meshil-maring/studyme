import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Icon, useColors } from '@/components/ui';
import { addDays, dayKey, fromDayKey, monthStart, MONTHS, WEEKDAYS } from '@/lib/dates';
import { dayLabel } from '@/lib/path-view';

import { MonthGrid } from './month-grid';

/** How many days, from today, are offered as quick choices. */
const QUICK_DAYS = 7;

/** "Today", "Tomorrow", "Wed 9". */
function chipLabel(day: string, today: string): string {
  const offset = Math.round((fromDayKey(day).getTime() - fromDayKey(today).getTime()) / 86_400_000);
  if (offset === 0) return 'Today';
  if (offset === 1) return 'Tomorrow';
  const date = fromDayKey(day);
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()}`;
}

/**
 * Picks a day: the next week as quick choices, or any day from a month to page through. Days
 * before `min` can't be picked.
 */
export function DayField({
  label,
  hideLabel = false,
  value,
  onChange,
  today,
  min,
}: {
  label: string;
  /** For screen readers only, under a heading that says it already. */
  hideLabel?: boolean;
  value: string;
  onChange: (day: string) => void;
  today: string;
  min?: string;
}) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => monthStart(fromDayKey(value)));
  const quick = Array.from({ length: QUICK_DAYS }, (_, i) => dayKey(addDays(fromDayKey(today), i))).filter((d) => !min || d >= min);
  const other = !quick.includes(value);
  const canGoBack = !min || dayKey(addDays(month, -1)) >= min;

  return (
    <View className="gap-2">
      {hideLabel ? null : <Text className="px-1 text-sm font-bold text-ink">{label}</Text>}
      <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}>
        {quick.map((day) => {
          const on = day === value;
          return (
            <Pressable
              key={day}
              onPress={() => onChange(day)}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={dayLabel(day, today)}
              className={`rounded-full px-3.5 py-2 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
            >
              <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{chipLabel(day, today)}</Text>
            </Pressable>
          );
        })}
        <Pressable
          onPress={() => {
            setMonth(monthStart(fromDayKey(value)));
            setOpen((v) => !v);
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={other ? `${dayLabel(value, today)}, pick another day` : 'Pick another day'}
          className={`flex-row items-center gap-1.5 rounded-full px-3.5 py-2 ${other ? 'bg-primary' : 'bg-surface active:bg-line'}`}
        >
          <Icon name="calendar-outline" size={16} color={other ? colors.white : colors.primary} />
          <Text className={`text-sm font-semibold ${other ? 'text-white' : 'text-primary'}`}>{other ? dayLabel(value, today) : 'Other day'}</Text>
        </Pressable>
      </View>
      {open ? (
        <View className="gap-2 rounded-2xl border border-line bg-card p-3">
          <View className="flex-row items-center justify-between">
            <MonthButton icon="chevron-back" label="Previous month" disabled={!canGoBack} onPress={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))} />
            <Text accessibilityLiveRegion="polite" className="text-base font-bold text-ink">
              {MONTHS[month.getMonth()]} {month.getFullYear()}
            </Text>
            <MonthButton icon="chevron-forward" label="Next month" onPress={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))} />
          </View>
          <MonthGrid
            compact
            month={month}
            selected={value}
            today={today}
            disabled={min ? (day) => day < min : undefined}
            onSelect={(day) => {
              onChange(day);
              setOpen(false);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

export function MonthButton({
  icon,
  label,
  onPress,
  disabled = false,
}: {
  icon: 'chevron-back' | 'chevron-forward';
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={8}
      className="h-10 w-10 items-center justify-center rounded-xl border border-line bg-card active:bg-surface"
    >
      <Icon name={icon} size={20} color={disabled ? colors.faint : colors.ink} />
    </Pressable>
  );
}

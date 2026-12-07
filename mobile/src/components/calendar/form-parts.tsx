import type { ReactNode } from 'react';
import { Pressable, Switch, Text, View, type TextStyle } from 'react-native';

import { useColors } from '@/components/ui';
import type { Repeat } from '@/lib/calendar-reminders';

// Parts the Calendar's forms share: the reminder and exam form (app/calendar/reminder.tsx) and the
// study session form (app/calendar/study.tsx).

/** Keeps the browser's focus ring off the form's text boxes (they have their own border). */
export const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

/** The last minute of the day, for time pickers. */
export const LAST_MINUTE = 24 * 60 - 1;

/** How a reminder or study session can repeat. */
export const REPEAT_OPTIONS: { value: Repeat; label: string }[] = [
  { value: 'none', label: 'Once' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
];

/** A labelled part of a form. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View className="gap-2">
      <Text className="px-1 text-sm font-bold text-ink">{label}</Text>
      {children}
    </View>
  );
}

/** A switch with what it does and a line about it. */
export function SwitchRow({ label, hint, value, onChange }: { label: string; hint: string; value: boolean; onChange: (on: boolean) => void }) {
  const colors = useColors();
  return (
    <View className="flex-row items-center gap-3">
      <View className="flex-1">
        <Text className="text-base font-semibold text-ink">{label}</Text>
        <Text className="text-xs text-muted">{hint}</Text>
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={onChange} trackColor={{ true: colors.primary }} />
    </View>
  );
}

/** One choice of a few, as a row of chips. */
export function ChipRow<T extends string | number | null>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            onPress={() => onChange(o.value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={o.label}
            className={`rounded-full px-3.5 py-2 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
          >
            <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

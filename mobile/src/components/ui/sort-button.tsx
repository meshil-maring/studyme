import { useState } from 'react';
import { Pressable, Text } from 'react-native';

import { Icon, useColors, type IconName } from '@/components/ui';
import { ActionSheet } from '@/components/ui/action-sheet';
import { SORT_OPTIONS, sortLabel, type SortArea, type SortOrder } from '@/lib/sort';

/** A small pill showing how a list is sorted. It opens a sheet to pick another order. */
export function SortButton<A extends SortArea>({
  area,
  value,
  onChange,
  option,
}: {
  area: A;
  value: SortOrder<A>;
  onChange: (next: SortOrder<A>) => void;
  /** An extra on / off choice, under a line below the orders. */
  option?: { label: string; icon: IconName; on: boolean; onChange: (on: boolean) => void };
}) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const options: readonly SortOrder<A>[] = SORT_OPTIONS[area];
  const current = sortLabel(area, value);
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={{ top: 6, bottom: 6 }}
        accessibilityRole="button"
        accessibilityLabel={`Sort by: ${current}`}
        className="h-9 flex-shrink flex-row items-center gap-1.5 rounded-full bg-surface px-3 active:bg-line"
      >
        <Icon name="swap-vertical" size={16} color={colors.muted} />
        <Text className="flex-shrink text-sm font-semibold text-muted" numberOfLines={1}>
          {current}
        </Text>
      </Pressable>
      <ActionSheet
        visible={open}
        title="Sort by"
        onClose={() => setOpen(false)}
        actions={[
          ...options.map((order) => ({
            icon: order === value ? ('radio-button-on' as const) : ('radio-button-off' as const),
            label: sortLabel(area, order),
            onPress: () => onChange(order),
          })),
          ...(option
            ? [{ icon: option.icon, label: option.label, checked: option.on, divider: true, onPress: () => option.onChange(!option.on) }]
            : []),
        ]}
      />
    </>
  );
}

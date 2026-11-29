import { useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Icon, scaled, useColors, type IconName } from '@/components/ui';
import { NAV_ICON } from '@/components/ui/nav';

/**
 * The square button beside a search box. It opens a sheet of filter chips (the children)
 * and shows how many filters are on.
 */
export function FilterButton({
  title,
  active,
  onClear,
  onOpen,
  compact = false,
  children,
}: {
  /** The sheet's heading and the button's name, e.g. "Filter cards". */
  title: string;
  active: number;
  onClear: () => void;
  onOpen?: () => void;
  /** A plain round icon, for a top bar. */
  compact?: boolean;
  children: ReactNode;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        onPress={() => {
          setOpen(true);
          onOpen?.();
        }}
        hitSlop={compact ? 4 : undefined}
        accessibilityRole="button"
        accessibilityLabel={active > 0 ? `${title}, ${active} on` : title}
        className={`items-center justify-center ${compact ? 'h-[38px] w-[38px] rounded-full' : 'w-[52px] self-stretch rounded-2xl'} ${
          active > 0 ? 'bg-primary' : compact ? 'active:bg-surface' : 'bg-surface active:bg-line'
        }`}
      >
        <Icon
          name="options-outline"
          size={compact ? NAV_ICON : 24}
          color={active > 0 ? colors.white : compact ? colors.ink : colors.muted}
        />
        {active > 0 ? (
          <View className="absolute -right-1 -top-1 h-5 min-w-5 items-center justify-center rounded-full bg-cta px-1">
            <Text className="text-xs font-bold text-white">{active}</Text>
          </View>
        ) : null}
      </Pressable>

      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <Pressable className="flex-1 bg-black/40" onPress={() => setOpen(false)} accessibilityLabel="Close filters" />
        <View className="gap-4 rounded-t-3xl bg-page px-5 pt-3" style={{ paddingBottom: insets.bottom + scaled(16) }}>
          <View className="h-1.5 w-12 self-center rounded-full bg-line" />
          <Text className="text-xl font-bold text-ink">{title}</Text>
          {/* Scrolls when there are many chips (lots of tags). */}
          <ScrollView style={{ maxHeight: scaled(360) }} contentContainerClassName="gap-4">
            {children}
          </ScrollView>
          <View className="flex-row gap-2.5">
            <Button label="Clear" variant="secondary" className="flex-1" onPress={onClear} disabled={active === 0} />
            <Button label="Done" className="flex-1" onPress={() => setOpen(false)} />
          </View>
        </View>
      </Modal>
    </>
  );
}

/** One on/off filter in the sheet, filled with its colour when on. */
export function FilterChip({
  label,
  icon,
  color,
  on,
  onPress,
}: {
  label: string;
  icon: IconName;
  color: string;
  on: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
      className="flex-row items-center gap-1.5 rounded-full px-3 py-2"
      style={{ backgroundColor: on ? color : colors.surface }}
    >
      <Icon name={icon} size={16} color={on ? colors.white : colors.muted} />
      <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-muted'}`}>{label}</Text>
    </Pressable>
  );
}

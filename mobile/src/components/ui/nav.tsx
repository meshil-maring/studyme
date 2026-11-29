// The top and bottom bars, shared so every screen has the same sizes.
import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Icon, useColors, type IconName } from '@/components/ui';

/** Every icon in a top or bottom bar is this size. */
export const NAV_ICON = 32;

/** The bar across the top of a screen: back, title and actions in one row. */
export function TopBar({ width, children }: { width: string; children: ReactNode }) {
  return (
    <View className="border-b border-line bg-card">
      {/* A set height, so the bar doesn't jump when a search box opens in it. */}
      <View className={`w-full ${width} self-center px-4 py-2.5`}>
        <View className="h-[38px] flex-row items-center gap-1">{children}</View>
      </View>
    </View>
  );
}

export function TopBarTitle({ children }: { children: string }) {
  return (
    <Text className="flex-1 text-2xl font-extrabold text-ink" numberOfLines={1}>
      {children}
    </Text>
  );
}

/** The orange button at the end of a top bar, e.g. "New deck". */
export function TopBarAction({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      hitSlop={4}
      className="ml-1 h-[38px] flex-row items-center gap-1 rounded-full bg-cta pl-3 pr-4 active:bg-cta-dark"
    >
      <Icon name="add" size={28} color={colors.white} />
      <Text className="text-sm font-bold text-white">{label}</Text>
    </Pressable>
  );
}

/** The round + button in the middle of a bottom bar. */
export function NavCreateButton({ onPress }: { onPress: () => void }) {
  const colors = useColors();
  return (
    <View className="flex-1 items-center">
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel="Create"
        className="h-12 w-12 items-center justify-center rounded-full bg-cta active:bg-cta-dark"
      >
        <Icon name="add" size={NAV_ICON} color={colors.white} />
      </Pressable>
    </View>
  );
}

/** One tab of a bottom bar: an icon (in a pill when chosen) over its name. */
export function NavItem({
  icon,
  label,
  selected,
  onPress,
  role = 'button',
  accessibilityLabel = label,
}: {
  icon: IconName;
  label: string;
  selected: boolean;
  onPress: () => void;
  role?: 'button' | 'tab';
  accessibilityLabel?: string;
}) {
  const colors = useColors();
  const color = selected ? colors.primary : colors.muted;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole={role}
      accessibilityState={{ selected }}
      accessibilityLabel={accessibilityLabel}
      className="flex-1 items-center gap-0.5 rounded-2xl py-1 active:bg-surface"
    >
      <View className={`h-8 w-16 items-center justify-center rounded-full ${selected ? 'bg-primary-soft' : ''}`}>
        <Icon name={icon} size={NAV_ICON} color={color} />
      </View>
      <Text className="text-xs font-bold" style={{ color }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

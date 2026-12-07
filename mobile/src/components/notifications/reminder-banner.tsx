import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, scaled, useColors, type IconName } from '@/components/ui';

export type BannerTone = 'cta' | 'primary' | 'alert' | 'calm';

export type BannerAction = {
  label: string;
  icon: IconName;
  onPress: () => void;
  /** The main action: filled with the banner's colour. */
  primary?: boolean;
  /** What a screen reader says, when it should differ from the label. */
  accessibilityLabel?: string;
};

const TONE_BORDER: Record<BannerTone, string> = { cta: 'border-cta/60', primary: 'border-primary/50', alert: 'border-alert/50', calm: 'border-calm/60' };
const TONE_FILL: Record<BannerTone, string> = { cta: 'bg-cta', primary: 'bg-primary', alert: 'bg-alert', calm: 'bg-calm' };

/**
 * Where reminders show while the app is open: at the top, over every screen, one under the other
 * (so a "Recall me" card and a Calendar reminder never cover each other). Lets touches through
 * everywhere else.
 */
export function BannerStack({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View
      pointerEvents="box-none"
      className="absolute left-0 right-0 items-center gap-2 px-3"
      style={{ top: insets.top + scaled(8), zIndex: 50, elevation: 12 }}
    >
      {children}
    </View>
  );
}

/** A reminder that has come: what it is, a close button, and up to three actions. */
export function ReminderBanner({
  tone,
  icon,
  title,
  body,
  more = 0,
  actions,
  onClose,
  closeLabel = 'Close reminder',
}: {
  tone: BannerTone;
  icon: IconName;
  title: string;
  body: string;
  /** How many more are waiting behind this one. */
  more?: number;
  actions: BannerAction[];
  onClose: () => void;
  closeLabel?: string;
}) {
  const colors = useColors();
  return (
    <Animated.View entering={FadeInUp} exiting={FadeOutUp} pointerEvents="box-none" className="w-full items-center">
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="assertive"
        className={`w-full rounded-3xl border bg-card p-4 shadow-xl ${TONE_BORDER[tone]}`}
        style={{ maxWidth: scaled(520) }}
      >
        <View className="flex-row items-start gap-3">
          <View className={`h-11 w-11 items-center justify-center rounded-2xl ${TONE_FILL[tone]}`}>
            <Icon name={icon} size={22} color={colors.white} />
          </View>
          <View className="flex-1">
            <View className="flex-row items-center gap-2">
              <Text className="flex-shrink text-base font-bold text-ink" numberOfLines={2}>
                {title}
              </Text>
              {more > 0 ? (
                <View className="rounded-full bg-surface px-2 py-0.5">
                  <Text className="text-xs font-semibold text-muted">+{more} more</Text>
                </View>
              ) : null}
            </View>
            {body ? (
              <Text className="mt-0.5 text-sm text-muted" numberOfLines={2}>
                {body}
              </Text>
            ) : null}
          </View>
          <Pressable
            onPress={onClose}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={closeLabel}
            className="h-8 w-8 items-center justify-center rounded-full active:bg-surface"
          >
            <Icon name="close" size={18} color={colors.muted} />
          </Pressable>
        </View>
        {actions.length > 0 ? (
          <View className="mt-3 flex-row gap-2">
            {actions.map((action) => (
              <Pressable
                key={action.label}
                onPress={action.onPress}
                accessibilityRole="button"
                accessibilityLabel={action.accessibilityLabel ?? action.label}
                className={`h-11 flex-1 flex-row items-center justify-center gap-1.5 rounded-full px-2 ${
                  action.primary ? `${TONE_FILL[tone]} active:opacity-90` : 'border border-line bg-card active:bg-surface'
                }`}
              >
                <Icon name={action.icon} size={18} color={action.primary ? colors.white : colors.ink} />
                <Text className={`text-sm font-bold ${action.primary ? 'text-white' : 'text-ink'}`} numberOfLines={1}>
                  {action.label}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    </Animated.View>
  );
}

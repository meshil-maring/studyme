import { Pressable, Text, View } from 'react-native';

import { Icon, useColors } from '@/components/ui';
import type { ClipMode } from '@/lib/clipboard';

/** Shown while something is copied or cut: put it here, or forget it. */
export function PasteBar({
  what,
  mode,
  onPaste,
  onCancel,
}: {
  /** "2 items", "1 card" */
  what: string;
  mode: ClipMode;
  onPaste: () => void;
  onCancel: () => void;
}) {
  const colors = useColors();
  return (
    <View className="flex-row items-center gap-2 rounded-2xl bg-primary-soft py-1.5 pl-2 pr-1.5">
      <Pressable
        onPress={onCancel}
        accessibilityRole="button"
        accessibilityLabel="Cancel paste"
        className="h-11 w-11 items-center justify-center rounded-full active:bg-card"
      >
        <Icon name="close" size={22} color={colors.ink} />
      </Pressable>
      <Text className="flex-1 text-base font-semibold text-ink" numberOfLines={1}>
        {what} {mode === 'cut' ? 'cut' : 'copied'}
      </Text>
      <Pressable
        onPress={onPaste}
        accessibilityRole="button"
        className="flex-row items-center gap-1.5 rounded-xl bg-primary px-4 py-2.5 active:bg-primary-dark"
      >
        <Icon name="clipboard-outline" size={18} color={colors.white} />
        <Text className="text-base font-bold text-white">Paste here</Text>
      </Pressable>
    </View>
  );
}

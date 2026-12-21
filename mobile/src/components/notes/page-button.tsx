import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps } from 'react';
import { Pressable, Text } from 'react-native';

import { useColors } from '@/components/ui';

/** A button under the handwriting page (more space, trim). */
export function PageButton({
  icon,
  label,
  onPress,
}: {
  icon: ComponentProps<typeof MaterialCommunityIcons>['name'];
  label: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      className="flex-row items-center gap-1.5 rounded-full border border-dashed border-primary px-4 py-2 active:bg-primary-soft"
    >
      <MaterialCommunityIcons name={icon} size={18} color={colors.primary} />
      <Text className="text-sm font-semibold text-primary">{label}</Text>
    </Pressable>
  );
}

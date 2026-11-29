import { router } from 'expo-router';
import { Platform, Pressable } from 'react-native';

import { Icon, useColors } from '@/components/ui';

/**
 * The header's back button for a screen with nothing behind it: on the web, one opened from a
 * link, refreshed, or returned to after Google sign-in (which reloads the page). Goes Home.
 * Screens that draw their own top row use it too, with their own `onPress`.
 */
export function HeaderHomeButton({
  onPress = () => router.replace('/'),
  label = 'Back to Home',
}: {
  onPress?: () => void;
  label?: string;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={label}
      className="h-11 w-11 items-center justify-center rounded-full active:bg-surface"
      style={Platform.OS === 'web' ? { marginLeft: 4 } : undefined}
    >
      <Icon name={Platform.OS === 'ios' ? 'chevron-back' : 'arrow-back'} size={24} color={colors.ink} />
    </Pressable>
  );
}

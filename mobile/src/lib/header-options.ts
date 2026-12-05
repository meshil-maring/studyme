import type { Colors } from '@/components/ui';
import { DEVICE_SCALE } from '@/lib/device-scale';

/** Settings → App text, for the header title (drawn by the navigator, not the app's own Text). */
type HeaderText = { scale: number; family: string | undefined };

// Same header look for every screen: blends into the page, bold title, no shadow line.
export function headerOptions(colors: Colors, text: HeaderText = { scale: 1, family: undefined }) {
  return {
    headerStyle: { backgroundColor: colors.page },
    headerShadowVisible: false,
    headerTintColor: colors.ink,
    headerTitleStyle: {
      fontWeight: '700' as const,
      fontSize: Math.round(15 * DEVICE_SCALE * text.scale),
      ...(text.family ? { fontFamily: text.family } : {}),
    },
  };
}

import { useSegments } from 'expo-router';
import { useLayoutEffect } from 'react';

import { setErrorRoute } from '@/services/crash-reports';

/**
 * Keeps which screen is showing for error reports (services/crash-reports.ts), as its file: /note/[id], never
 * which note. Draws nothing.
 */
export function ErrorRouteKeeper() {
  const segments = useSegments();
  // Before effects run: an error screen drawn in the same render sends its report from an effect.
  useLayoutEffect(() => setErrorRoute(segments), [segments]);
  return null;
}

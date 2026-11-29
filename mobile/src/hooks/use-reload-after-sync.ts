import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';

import { useSyncVersion } from '@/providers/account-context';

/**
 * Runs `load` again when a sync has brought something new, so what an AI app (or another
 * device) added shows up by itself; a screen in the background catches up when it comes
 * back. Loading on opening the screen, or when `load` itself changes, is still the
 * screen's own job. Does nothing for guests, who don't sync.
 */
export function useReloadAfterSync(load: () => unknown) {
  const version = useSyncVersion();
  const seen = useRef(version);
  useFocusEffect(
    useCallback(() => {
      if (seen.current === version) return;
      seen.current = version;
      void load();
    }, [version, load]),
  );
}

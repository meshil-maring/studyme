import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';

import { useOptionalAccount } from '@/providers/account-context';

/**
 * Runs `load` again each time a sync finishes while the screen is open, so what an AI app
 * (or another device) added shows up by itself. Loading on opening the screen is still the
 * screen's own job. Does nothing for guests, who don't sync.
 */
export function useReloadAfterSync(load: () => unknown) {
  const lastSyncedAt = useOptionalAccount()?.lastSyncedAt ?? null;
  useFocusEffect(
    useCallback(() => {
      if (lastSyncedAt) void load();
    }, [lastSyncedAt, load]),
  );
}

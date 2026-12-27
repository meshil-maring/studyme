import { useSQLiteContext, type SQLiteDatabase } from 'expo-sqlite';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';

import { accountOnDevice, clearAccountData, countPendingChanges, getLastSyncedAt, runSync } from '@/data/sync';

import { removeFile } from '@/lib/attachment-files';
import { recallsChanged } from '@/lib/recall-events';
import { remindersChanged } from '@/lib/reminder-events';

import { authClient } from '@/services/auth-client';
import { filesApi } from '@/services/files-api';
import { switchSession } from '@/services/members-api';
import { refreshStudyAlerts } from '@/services/notifications';
import { queryKeys } from '@/services/queries';
import { postSync } from '@/services/sync-api';

import { AccountContext, SyncVersionContext, type AccountUser, type SyncStatus } from './account-context';

/** How often to sync while the app is open: often, so what an AI app makes shows up soon. */
const SYNC_EVERY_MS = 20 * 1000;

export type { AccountUser, SyncStatus } from './account-context';

/**
 * Takes an account's data off this device: its rows (clearAccountData), its files, and the reminders planned
 * from them (Calendar reminders, "Recall me" cards, streak and review alerts). The phone's notifications are
 * planned again from what is left now, not the next time the app goes to the background, and a reminder banner
 * already on the screen looks again and goes, so none of them reaches the next person to use the app.
 */
async function forgetAccount(db: SQLiteDatabase): Promise<void> {
  for (const uri of await clearAccountData(db)) removeFile(uri);
  void refreshStudyAlerts(db).catch((error: unknown) => console.warn('Could not plan notifications:', error));
  remindersChanged();
  recallsChanged();
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();
  const { data: session, isPending } = authClient.useSession();
  const user = (session?.user as AccountUser | undefined) ?? null;
  const userId = user?.id ?? null;

  const queryClient = useQueryClient();

  // When the last sync finished, read from the local database.
  const lastSynced = useQuery({
    queryKey: queryKeys.sync.lastSyncedAt(userId),
    queryFn: () => getLastSyncedAt(db),
    enabled: userId !== null,
    networkMode: 'always', // local read, works offline
    staleTime: Infinity, // refreshed by the sync below
  });

  // Tells open screens to reload (hooks/use-reload-after-sync.ts).
  const [version, setVersion] = useState(0);

  // A sync sends local changes and pulls the account's. 'always' so that, offline, it fails
  // at once with an error to show instead of waiting (signing out waits for it).
  const sync = useMutation({
    mutationKey: queryKeys.sync.all,
    mutationFn: async (id: string) => {
      // Another account's data, left when its session ended elsewhere (it was signed out from another device,
      // or a user switched to here was removed from the plan): theirs, so it goes, instead of moving into this
      // account as a guest's does.
      const left = await accountOnDevice(db);
      if (left !== null && left !== id) {
        await forgetAccount(db);
        setVersion((v) => v + 1);
      }
      return runSync(db, id, postSync, filesApi, () => setVersion((v) => v + 1));
    },
    networkMode: 'always',
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.sync.all }),
  });
  const { mutateAsync, reset: resetSync } = sync;
  const syncStatus: SyncStatus = sync.isPending ? 'syncing' : sync.isError ? 'error' : 'idle';
  const syncError = sync.error ? sync.error.message || 'Sync failed.' : null;
  const lastSyncedAt = userId ? (lastSynced.data ?? null) : null;

  const running = useRef<Promise<void> | null>(null);
  /** While switching user (switchUser below): the user switched to. Nothing syncs until the session is theirs. */
  const switchingTo = useRef<string | null>(null);
  const syncNow = useCallback(async () => {
    if (!userId) return;
    if (switchingTo.current !== null) {
      // A sync now would send what is left on the device, or nothing, as this user's: it waits for the new one.
      if (switchingTo.current !== userId) return;
      switchingTo.current = null;
    }
    // One sync at a time; a second request waits for the running one.
    if (running.current) return running.current;
    const task = mutateAsync(userId)
      .then(() => undefined)
      .catch(() => undefined) // shown through syncStatus / syncError
      .finally(() => {
        running.current = null;
      });
    running.current = task;
    return task;
  }, [userId, mutateAsync]);

  // Sync when someone signs in, when the app comes back to the front, and every few seconds.
  useEffect(() => {
    if (!userId) return;
    void syncNow();
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void syncNow();
    });
    // In a browser, going to another window (like the AI app's) and back leaves the page
    // "active" the whole time, so listen for the window getting focus too.
    const onFocus = () => void syncNow();
    const web = Platform.OS === 'web';
    if (web) window.addEventListener('focus', onFocus);
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void syncNow();
    }, SYNC_EVERY_MS);
    return () => {
      appState.remove();
      if (web) window.removeEventListener('focus', onFocus);
      clearInterval(timer);
    };
  }, [userId, syncNow]);

  const signOut = useCallback(
    async ({ force = false }: { force?: boolean } = {}) => {
      if (userId) {
        await syncNow();
        const unsynced = await countPendingChanges(db);
        if (unsynced > 0 && !force) return { unsynced };
      }
      await authClient.signOut();
      await forgetAccount(db);
      // Nothing from this account may be shown to whoever uses the app next.
      queryClient.removeQueries({ queryKey: queryKeys.sync.all });
      resetSync();
      return null;
    },
    [db, userId, syncNow, queryClient, resetSync],
  );

  // Like signing out and in as the other user, without a password: only one user's data is ever on the device.
  const switchUser = useCallback(
    async (targetId: string, { force = false }: { force?: boolean } = {}) => {
      if (!userId || targetId === userId) return null;
      await syncNow();
      const unsynced = await countPendingChanges(db);
      if (unsynced > 0 && !force) return { unsynced };
      switchingTo.current = targetId;
      try {
        await running.current; // a sync the timer started meanwhile
        await forgetAccount(db);
        // Nothing from this user may be shown to the next.
        queryClient.removeQueries();
        resetSync();
        await switchSession(targetId);
      } catch (error) {
        // Still this user: what was cleared comes back down.
        switchingTo.current = null;
        void syncNow();
        throw error;
      }
      return null;
    },
    [db, userId, syncNow, queryClient, resetSync],
  );

  const reloadScreens = useCallback(() => setVersion((v) => v + 1), []);

  const value = useMemo(
    () => ({
      user,
      isPending,
      syncStatus,
      syncError,
      lastSyncedAt,
      syncNow,
      reloadScreens,
      signOut,
      switchUser,
    }),
    [user, isPending, syncStatus, syncError, lastSyncedAt, syncNow, reloadScreens, signOut, switchUser],
  );
  return (
    <AccountContext.Provider value={value}>
      <SyncVersionContext.Provider value={version}>{children}</SyncVersionContext.Provider>
    </AccountContext.Provider>
  );
}

export { useAccount, useOptionalAccount } from './account-context';

import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';

import { getSetting, setSetting, SETTINGS } from '@/data/settings';
import { readRecent, withRecent } from '@/lib/editor-commands';

/** The editor's commands used last on this device, newest first, and a way to add one. */
export function useRecentCommands() {
  const db = useSQLiteContext();
  const [recent, setRecent] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    getSetting(db, SETTINGS.editorRecent)
      .then((saved) => {
        if (!cancelled) setRecent(readRecent(saved));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [db]);

  function used(id: string) {
    const next = withRecent(recent, id);
    setRecent(next);
    setSetting(db, SETTINGS.editorRecent, JSON.stringify(next)).catch(() => {});
  }

  return { recent, used };
}

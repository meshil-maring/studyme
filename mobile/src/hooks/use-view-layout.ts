import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';

import { getViewLayout, setViewLayout, type ViewArea, type ViewLayout } from '@/data/settings';

// Everything showing the same list hears about a change, e.g. the Notes title and the list under it.
const listeners = new Set<(area: ViewArea, layout: ViewLayout) => void>();

/** The saved layout for one kind of list, and a way to change it. */
export function useViewLayout(area: ViewArea): [ViewLayout, (next: ViewLayout) => void] {
  const db = useSQLiteContext();
  const [layout, setLayout] = useState<ViewLayout>('list');

  useEffect(() => {
    const listener = (changed: ViewArea, next: ViewLayout) => {
      if (changed === area) setLayout(next);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [area]);

  // Read again on coming back, as another screen may have changed it (Notes tab and folders share one).
  useFocusEffect(
    useCallback(() => {
      // If it can't be read, the list view is fine.
      getViewLayout(db, area).then(setLayout, () => {});
    }, [db, area]),
  );

  const change = useCallback(
    (next: ViewLayout) => {
      listeners.forEach((listener) => listener(area, next));
      setViewLayout(db, area, next).catch(() => {});
    },
    [db, area],
  );

  return [layout, change];
}

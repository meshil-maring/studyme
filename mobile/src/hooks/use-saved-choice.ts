import { useFocusEffect } from 'expo-router';
import { useSQLiteContext, type SQLiteDatabase } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';

type Listener = (key: string, value: unknown) => void;

/**
 * Makes a hook for a saved choice about a list, like its layout or sort order.
 * Everything showing the same list hears about a change, e.g. the Notes title and the list under it.
 */
export function savedChoice<K extends string, V>(
  read: (db: SQLiteDatabase, key: K) => Promise<V>,
  write: (db: SQLiteDatabase, key: K, value: V) => Promise<void>,
  fallback: (key: K) => V,
) {
  const listeners = new Set<Listener>();

  return function useSavedChoice(key: K): [V, (next: V) => void] {
    const db = useSQLiteContext();
    const [value, setValue] = useState<V>(() => fallback(key));

    useEffect(() => {
      const listener: Listener = (changed, next) => {
        if (changed === key) setValue(() => next as V);
      };
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }, [key]);

    // Read again on coming back, as another screen may have changed it (Notes tab and folders share one).
    useFocusEffect(
      useCallback(() => {
        // If it can't be read, the fallback is fine.
        read(db, key).then(
          (saved) => setValue(() => saved),
          () => {},
        );
      }, [db, key]),
    );

    const change = useCallback(
      (next: V) => {
        listeners.forEach((listener) => listener(key, next));
        write(db, key, next).catch(() => {});
      },
      [db, key],
    );

    return [value, change];
  };
}

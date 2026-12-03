import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { catchUp } from '@/data/path-calendar';
import { refreshSessionAlerts } from '@/services/path-alerts';

/** Least time between two catch-ups. */
const EVERY_MS = 10 * 60 * 1000;

/**
 * Keeps learning-path calendars current without the student opening them: when the app opens
 * or comes back to the front, sessions whose time passed are marked missed and the calendar
 * planned again (only for paths that missed something), and the session reminders are set.
 * Draws nothing.
 */
export function PathCalendarKeeper() {
  const db = useSQLiteContext();
  const last = useRef(0);

  useEffect(() => {
    const keep = () => {
      if (Date.now() - last.current < EVERY_MS) return;
      last.current = Date.now();
      void catchUp(db)
        .then(() => refreshSessionAlerts(db))
        .catch(() => undefined);
    };
    keep();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') keep();
    });
    return () => sub.remove();
  }, [db]);

  return null;
}

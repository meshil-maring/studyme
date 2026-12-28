import { useSQLiteContext } from 'expo-sqlite';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { getTimeFormat, setTimeFormat, type TimeFormat } from '@/data/settings';
import { setUses24Hour } from '@/lib/time-format';
import { useOptionalAccount } from '@/providers/account-context';
import { refreshStudyAlerts } from '@/services/notifications';
import { phoneUses24Hour } from '@/services/phone-clock';

type TimeFormatValue = {
  /** What the user picked in Settings → Time format. */
  preference: TimeFormat;
  setPreference: (preference: TimeFormat) => Promise<void>;
  /** Whether the phone itself shows 17:30. */
  phone24: boolean;
};

const TimeFormatContext = createContext<TimeFormatValue | null>(null);

/** Applies the saved time format (5:30 pm, 17:30, or the phone's) to every time the app shows. */
export function TimeFormatProvider({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();
  const reloadScreens = useOptionalAccount()?.reloadScreens;
  const [preference, setState] = useState<TimeFormat>('system');
  const [phone24, setPhone24] = useState(() => {
    const on = phoneUses24Hour();
    setUses24Hour(on); // before the first screen draws
    return on;
  });

  useEffect(() => {
    let cancelled = false;
    getTimeFormat(db)
      .then((saved) => {
        if (!cancelled) setState(saved);
      })
      .catch(() => {}); // keep following the phone if settings can't be read
    return () => {
      cancelled = true;
    };
  }, [db]);

  // The phone's setting can change while the app is in the background.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') setPhone24(phoneUses24Hour());
    });
    return () => sub.remove();
  }, []);

  const on = preference === 'system' ? phone24 : preference === '24';
  useEffect(() => {
    if (!setUses24Hour(on)) return;
    // Screens already open, and notifications already planned, have times written in them.
    reloadScreens?.();
    void refreshStudyAlerts(db).catch(() => undefined);
  }, [on, db, reloadScreens]);

  const setPreference = useCallback(
    async (next: TimeFormat) => {
      setState(next);
      await setTimeFormat(db, next);
    },
    [db],
  );

  return <TimeFormatContext.Provider value={{ preference, setPreference, phone24 }}>{children}</TimeFormatContext.Provider>;
}

export function useTimeFormat(): TimeFormatValue {
  const value = useContext(TimeFormatContext);
  if (!value) throw new Error('useTimeFormat must be used inside TimeFormatProvider');
  return value;
}

import { PatrickHand_400Regular, useFonts } from '@expo-google-fonts/patrick-hand';
import { useSQLiteContext } from 'expo-sqlite';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

import { getAppFont, getAppTextSize, setAppFont, setAppTextSize, type AppFont, type AppTextSize } from '@/data/settings';
import { APP_TEXT_SCALES, applyAppTextScale } from '@/lib/app-text';
import { AppFontContext } from '@/lib/react-native-app-font';
import { FONT_FAMILIES } from '@/providers/reading-size';

type AppTextSetting = {
  /** What the user picked in Settings → App text size. */
  size: AppTextSize;
  setSize: (size: AppTextSize) => Promise<void>;
  /** What the user picked in Settings → App font. */
  font: AppFont;
  setFont: (font: AppFont) => Promise<void>;
  /** How much text is scaled (1 = as designed), for sizes given as numbers, like header titles. */
  scale: number;
  /** The font family in use; undefined = the phone's own. */
  family: string | undefined;
};

const SettingContext = createContext<AppTextSetting | null>(null);

/**
 * Applies the saved text size and font to the whole app (Settings → App text). The size scales
 * the text-* classes (lib/app-text.ts); the font reaches every Text and TextInput through
 * lib/react-native-app-font.tsx.
 */
export function AppTextProvider({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();
  const [size, setSizeState] = useState<AppTextSize>('base');
  const [font, setFontState] = useState<AppFont>('default');
  const [handwritingLoaded] = useFonts({ PatrickHand_400Regular });

  useEffect(() => {
    let cancelled = false;
    getAppTextSize(db)
      .then((saved) => {
        if (!cancelled) setSizeState(saved);
      })
      .catch(() => {}); // keep the designed size
    getAppFont(db)
      .then((saved) => {
        if (!cancelled) setFontState(saved);
      })
      .catch(() => {}); // keep the phone's font
    return () => {
      cancelled = true;
    };
  }, [db]);

  const scale = APP_TEXT_SCALES[size];
  useEffect(() => {
    applyAppTextScale(scale);
  }, [scale]);

  const setSize = useCallback(
    async (next: AppTextSize) => {
      setSizeState(next);
      await setAppTextSize(db, next);
    },
    [db],
  );

  const setFont = useCallback(
    async (next: AppFont) => {
      setFontState(next);
      await setAppFont(db, next);
    },
    [db],
  );

  // The handwriting font has to arrive before text can use it.
  const family = font === 'handwritten' && !handwritingLoaded ? undefined : FONT_FAMILIES[font];

  return (
    <SettingContext.Provider value={{ size, setSize, font, setFont, scale, family }}>
      <AppFontContext.Provider value={family}>{children}</AppFontContext.Provider>
    </SettingContext.Provider>
  );
}

export function useAppTextSetting(): AppTextSetting {
  const value = useContext(SettingContext);
  if (!value) throw new Error('useAppTextSetting must be used inside AppTextProvider');
  return value;
}

/** The scale and font for text drawn outside the app's own components (header titles); usable anywhere. */
export function useAppText(): { scale: number; family: string | undefined } {
  const value = useContext(SettingContext);
  return { scale: value?.scale ?? 1, family: value?.family };
}

import { PatrickHand_400Regular, useFonts } from '@expo-google-fonts/patrick-hand';
import { useSQLiteContext } from 'expo-sqlite';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';

import { ReadingFontContext, ReadingSizeContext } from '@/components/ui/rich-text';
import {
  getReadingFont,
  getReadingSize,
  setReadingFont,
  setReadingSize,
  type ReadingFont,
  type ReadingSize,
} from '@/data/settings';

/** The font family behind each choice: ones the phone or browser has, and the app's handwriting. */
export const FONT_FAMILIES: Record<ReadingFont, string | undefined> = {
  default: undefined,
  serif: Platform.select({ ios: 'Georgia', android: 'serif', default: 'Georgia, serif' }),
  handwritten: 'PatrickHand_400Regular',
  mono: Platform.select({ ios: 'Menlo', default: 'monospace' }),
};

type ReadingSetting = {
  /** What the user picked in Settings → Text size. */
  size: ReadingSize;
  setSize: (size: ReadingSize) => Promise<void>;
  /** What the user picked in Settings → Reading font. */
  font: ReadingFont;
  setFont: (font: ReadingFont) => Promise<void>;
};

const SettingContext = createContext<ReadingSetting | null>(null);

/**
 * Applies the saved text size and font for notes and flashcards (Settings). RichText and the
 * flashcards read them through the contexts in components/ui/rich-text.tsx.
 */
export function ReadingSizeProvider({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();
  const [size, setSizeState] = useState<ReadingSize>('base');
  const [font, setFontState] = useState<ReadingFont>('default');
  const [handwritingLoaded] = useFonts({ PatrickHand_400Regular });

  useEffect(() => {
    let cancelled = false;
    getReadingSize(db)
      .then((saved) => {
        if (!cancelled) setSizeState(saved);
      })
      .catch(() => {}); // keep Medium if settings can't be read
    getReadingFont(db)
      .then((saved) => {
        if (!cancelled) setFontState(saved);
      })
      .catch(() => {}); // keep the usual font
    return () => {
      cancelled = true;
    };
  }, [db]);

  const setSize = useCallback(
    async (next: ReadingSize) => {
      setSizeState(next);
      await setReadingSize(db, next);
    },
    [db],
  );

  const setFont = useCallback(
    async (next: ReadingFont) => {
      setFontState(next);
      await setReadingFont(db, next);
    },
    [db],
  );

  // The handwriting font has to arrive before text can use it.
  const family = font === 'handwritten' && !handwritingLoaded ? undefined : FONT_FAMILIES[font];

  return (
    <SettingContext.Provider value={{ size, setSize, font, setFont }}>
      <ReadingSizeContext.Provider value={size}>
        <ReadingFontContext.Provider value={family}>{children}</ReadingFontContext.Provider>
      </ReadingSizeContext.Provider>
    </SettingContext.Provider>
  );
}

export function useReadingSizeSetting(): ReadingSetting {
  const value = useContext(SettingContext);
  if (!value) throw new Error('useReadingSizeSetting must be used inside ReadingSizeProvider');
  return value;
}

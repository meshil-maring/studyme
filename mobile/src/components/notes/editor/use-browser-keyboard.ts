import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

/** Less than this isn't a keyboard: a browser's own bars coming and going. */
const KEYBOARD_MIN = 100;

/**
 * On the web: how much of the window's bottom a phone's keyboard covers (px), for keeping a toolbar
 * above it. Browsers lay the keyboard over the page instead of making the page shorter. 0 in apps.
 */
export function useBrowserKeyboard(): number {
  const [covered, setCovered] = useState(0);
  useEffect(() => {
    const seen = Platform.OS === 'web' ? window.visualViewport : null;
    if (!seen) return;
    const measure = () => {
      // Zoomed in with two fingers, less of the page shows, but no keyboard is why.
      const gap = seen.scale > 1.01 ? 0 : Math.round(window.innerHeight - seen.height - seen.offsetTop);
      setCovered(gap >= KEYBOARD_MIN ? gap : 0);
    };
    measure();
    seen.addEventListener('resize', measure);
    seen.addEventListener('scroll', measure);
    return () => {
      seen.removeEventListener('resize', measure);
      seen.removeEventListener('scroll', measure);
    };
  }, []);
  return covered;
}

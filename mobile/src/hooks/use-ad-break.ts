import { useEffect } from 'react';

import { adBreaks } from '@/lib/ad-breaks';

/**
 * Leaving this screen is a break (a study session, a quiz, a review): a break ad may show then, never
 * while the student is on it (lib/ad-breaks.ts says when).
 */
export function useAdBreakOnLeave() {
  useEffect(() => () => void adBreaks.atBreak(), []);
}

import { useMemo, type ComponentRef } from 'react';
import type { View } from 'react-native';

import { CELL_PAD_X, CELL_PAD_Y } from '@/lib/table';

/** The selected table's outline and its handles, as on the handwriting page's selections. */
export const FRAME = '#4A8FF7';
/** Room for the dashed "+" areas beside and under a selected table. */
export const STRIP = 44;
/** Clear space round a table, which its outline's handles use. */
export const EDGE = 10;
export const TOOLBAR_HEIGHT = 48;
/** Past this far down a table (px), its toolbar is over the selected cell's row: its top may be out of sight. */
export const TOOLBAR_FOLLOWS = 280;
/** Between the toolbar and the table: the columns' grips are there. */
export const TOOLBAR_GAP = 14;
/** The rows' and columns' grips take hold this far outside the table (px); less over it where the line above shows. */
export const GRIP_OUT = 24;
export const GRIP_OUT_BY_TEXT = 15;
/** And up to this close to it, clear of the outline's handles. */
export const GRIP_IN = 2;

/** A cell's text and the room round it, for text of `fontSize`. */
export type CellMetrics = { fontSize: number; lineHeight: number; padX: number; padY: number };

export const useCellMetrics = (fontSize: number, lineRatio: number): CellMetrics =>
  useMemo(
    () => ({
      fontSize,
      lineHeight: Math.round(fontSize * lineRatio),
      padX: Math.round(fontSize * CELL_PAD_X),
      padY: Math.round(fontSize * CELL_PAD_Y),
    }),
    [fontSize, lineRatio],
  );

/** Tells where a view is on the screen (px). */
export function whereOnScreen(view: ComponentRef<typeof View> | null, tell: (x: number, y: number, height: number) => void) {
  view?.measureInWindow((x, y, _width, height) => tell(x, y, height));
}

/** The same list while its numbers are the same, so what is drawn with it isn't drawn again for nothing. */
export function useSameNumbers(numbers: readonly number[]): number[] {
  const key = numbers.join(',');
  return useMemo(() => (key ? key.split(',').map(Number) : []), [key]);
}

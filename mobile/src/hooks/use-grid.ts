import { useWindowDimensions } from 'react-native';

import type { ViewLayout } from '@/data/settings';
import { gridColumns } from '@/lib/grid';

/**
 * How many tiles go in a row on this screen, and how wide the page may be: a big screen
 * in grid view gets a wider page so the extra columns have room.
 */
export function useGrid(view: ViewLayout): { columns: number; pageWidth: 'max-w-3xl' | 'max-w-6xl' } {
  const columns = gridColumns(useWindowDimensions().width);
  return { columns, pageWidth: view === 'grid' && columns === 4 ? 'max-w-6xl' : 'max-w-3xl' };
}

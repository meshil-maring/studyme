import { getSortOrder, setSortOrder } from '@/data/settings';
import { SORT_OPTIONS, type SortArea, type SortOrder } from '@/lib/sort';

import { savedChoice } from './use-saved-choice';

const useSavedSort = savedChoice<SortArea, SortOrder>(
  (db, area) => getSortOrder(db, area),
  (db, area, order) => setSortOrder(db, area, order),
  (area) => SORT_OPTIONS[area][0],
);

/** The saved sort order for one kind of list, and a way to change it. */
export function useSortOrder<A extends SortArea>(area: A): [SortOrder<A>, (next: SortOrder<A>) => void] {
  // getSortOrder only returns one of the area's own choices.
  return useSavedSort(area) as [SortOrder<A>, (next: SortOrder<A>) => void];
}

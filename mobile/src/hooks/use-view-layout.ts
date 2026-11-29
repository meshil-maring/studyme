import { getViewLayout, setViewLayout, type ViewArea, type ViewLayout } from '@/data/settings';

import { savedChoice } from './use-saved-choice';

/** The saved layout for one kind of list, and a way to change it. */
export const useViewLayout = savedChoice<ViewArea, ViewLayout>(
  // Read through a function, so tests can replace these after this file is loaded.
  (db, area) => getViewLayout(db, area),
  (db, area, layout) => setViewLayout(db, area, layout),
  () => 'list',
);

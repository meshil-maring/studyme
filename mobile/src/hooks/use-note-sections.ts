import { getNoteSections, setNoteSections } from '@/data/settings';

import { savedChoice } from './use-saved-choice';

const useSaved = savedChoice<'notes', boolean>(
  (db) => getNoteSections(db),
  (db, _, on) => setNoteSections(db, on),
  () => true,
);

/** Whether folders and notes are listed apart, under headings, and a way to change it. */
export function useNoteSections() {
  return useSaved('notes');
}

import type { StudyMark } from '@/data/types';

/**
 * What a student can mark a note as, in the order they are offered and drawn. Each has its own colour,
 * shown down the note's left edge (components/notes/study-marks.tsx). A note can have several, e.g. an
 * important one that has been read.
 */
export const STUDY_MARKS = [
  { key: 'important', label: 'Important', color: '#dc3b3b', icon: 'alert-circle-outline' },
  { key: 'recall', label: 'Need to recall', color: '#e07a12', icon: 'refresh-outline' },
  { key: 'doubt', label: 'Have a doubt', color: '#7a4fd0', icon: 'help-circle-outline' },
  { key: 'reading', label: 'Still reading', color: '#2f6bd8', icon: 'book-outline' },
  { key: 'read', label: 'Read', color: '#2e9e4f', icon: 'checkmark-done-outline' },
] as const satisfies { key: StudyMark; label: string; color: string; icon: string }[];

/** The marks in a saved value ("important,read"), in the order they are drawn. Unknown ones are left out. */
export function parseStudyMarks(saved: string | null | undefined): StudyMark[] {
  const names = (saved ?? '').split(',');
  return STUDY_MARKS.map((m) => m.key).filter((key) => names.includes(key));
}

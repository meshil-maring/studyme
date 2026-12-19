// Marks ("{#…}", lib/marks.ts) in a note's own view. RichText shows each as a small bookmark that
// opens its menu, and tells the view where the text with marks is drawn, so the view's mark rail can
// go to them. Elsewhere (flashcards, quizzes, AI answers) there is no context and marks don't show.
import { createContext, useContext, useMemo, type ComponentRef, type ReactNode } from 'react';
import type { View } from 'react-native';

/** A drawn view, as a ref gets it (to measure where it is). */
export type ViewNode = ComponentRef<typeof View>;

export type MarkPlaces = {
  /** The view a block of text is drawn in, for the marks in it (by their numbers in the note); null when it goes. */
  place: (indexes: number[], view: ViewNode | null) => void;
  /** A mark's bookmark was tapped. */
  open: (index: number, label: string) => void;
};

type MarksContextValue = {
  /** Added to the numbers of a text's own marks: how many marks the note has before that text. */
  offset: number;
  places: MarkPlaces;
};

export const NoteMarksContext = createContext<MarksContextValue | null>(null);

export const useNoteMarks = () => useContext(NoteMarksContext);

/** Shows the marks of the texts inside, numbered from 0. */
export function NoteMarksProvider({ places, children }: { places: MarkPlaces; children: ReactNode }) {
  const value = useMemo(() => ({ offset: 0, places }), [places]);
  return <NoteMarksContext.Provider value={value}>{children}</NoteMarksContext.Provider>;
}

/** The texts inside come `by` marks later in the note than the text around them (a later section, a Cornell row). */
export function MarkOffset({ by, children }: { by: number; children: ReactNode }) {
  const parent = useContext(NoteMarksContext);
  const value = useMemo(() => (parent ? { offset: parent.offset + by, places: parent.places } : null), [parent, by]);
  return value ? <NoteMarksContext.Provider value={value}>{children}</NoteMarksContext.Provider> : <>{children}</>;
}

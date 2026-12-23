// Checklists ("- [ ] …", lib/checklist.ts) in a note's own view: RichText draws each item's box, and
// a tap on the box ticks the item. Elsewhere (flashcards, AI answers, the editor's preview) there is
// no context, and the boxes only show.
import { createContext, useContext, useMemo, type ReactNode } from 'react';

/** Ticks (or unticks) item `index` of `within`, a text drawn by one RichText of the note. */
export type CheckToggle = (index: number, within: string) => void;

const NoteChecksContext = createContext<CheckToggle | null>(null);

export const useNoteChecks = () => useContext(NoteChecksContext);

/** Lets the checklist items of the texts inside be ticked. */
export function NoteChecksProvider({ toggle, children }: { toggle: CheckToggle | null; children: ReactNode }) {
  return <NoteChecksContext.Provider value={toggle}>{children}</NoteChecksContext.Provider>;
}

/** Ticking an item of one RichText's text (set by RichText for its blocks). */
const TextChecksContext = createContext<((index: number) => void) | null>(null);

export const useTextChecks = () => useContext(TextChecksContext);

/** The items of `text`, drawn inside, are ticked through the note's toggle (if there is one). */
export function TextChecks({ text, children }: { text: string; children: ReactNode }) {
  const toggle = useNoteChecks();
  const value = useMemo(() => (toggle ? (index: number) => toggle(index, text) : null), [toggle, text]);
  return value ? <TextChecksContext.Provider value={value}>{children}</TextChecksContext.Provider> : <>{children}</>;
}

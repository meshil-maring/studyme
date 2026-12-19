// Note links ("[[1990 history]]", lib/rich-text.ts) in the app's text: tapped, the note they name
// opens, at the section they name (the /note-link screen finds it by its title). A note's screen
// says which note the text is in, so a link to one of its own sections ("[[#Causes]]") goes there in
// place, and a note in the same folder is found first.
import { router } from 'expo-router';
import { createContext, useContext, type ReactNode } from 'react';

import type { NoteLink } from '@/lib/rich-text';

export type NoteLinks = {
  /** A link was tapped. */
  open: (link: NoteLink) => void;
};

/** Opens the note a link names (the /note-link screen finds it). `from`: the note the link is in. */
export function openNoteLink(link: NoteLink, from: string | null = null) {
  router.push({ pathname: '/note-link', params: { to: link.target, ...(from ? { from } : {}) } });
}

const NoteLinksContext = createContext<NoteLinks>({ open: (link) => openNoteLink(link) });

export const useNoteLinks = () => useContext(NoteLinksContext);

export function NoteLinksProvider({ links, children }: { links: NoteLinks; children: ReactNode }) {
  return <NoteLinksContext.Provider value={links}>{children}</NoteLinksContext.Provider>;
}

// Copied from mobile/src/lib/note-path.ts by scripts/copy-app-files.ts. Don't change it here: change
// the app's file, then run npm run share:copy.
// A path to a note, one of its tabs, and a section or mark in it: what an AI app connected to
// StudyMeAI (ChatGPT, Claude) is given to read or change just that part. The app copies it ("Copy
// path for AI"); the server's tools for AI apps read it (this file is copied there by
// backend/scripts/copy-app-files.ts, so both read it the same way). It is a link too: opened, the
// app shows that note and tab at that place.
//
//   https://studymeai.com/note/<note id>?tab=<tab id>&section=<heading>     a section
//   https://studymeai.com/note/<note id>?mark=<mark name>                   a mark ({#…}, marks.ts)
//
// Copied for AI it comes with a line that says the same in words:
//
//   StudyMeAI note: Year 12 › History › India history › Key points › Section "1990 history"

/** Where the app is on the web: a path's links open there (or in the app, where it handles them). */
export const NOTE_PATH_BASE = 'https://studymeai.com';

export type NotePath = {
  noteId: string;
  /** A tab of the note; null for the note's own text. */
  tabId: string | null;
  /** A heading's words, as the note shows them (without the reader's section number). */
  section: string | null;
  /** A mark's name. */
  mark: string | null;
};

/** The path as a link. A section wins over a mark when both are given. */
export function notePathUrl(path: NotePath, base = NOTE_PATH_BASE): string {
  const query = [
    path.tabId ? `tab=${encodeURIComponent(path.tabId)}` : '',
    path.section ? `section=${encodeURIComponent(path.section)}` : path.mark ? `mark=${encodeURIComponent(path.mark)}` : '',
  ]
    .filter(Boolean)
    .join('&');
  return `${base}/note/${encodeURIComponent(path.noteId)}${query ? `?${query}` : ''}`;
}

/** What a path names, in words: the note's folders and title, then its tab and place. */
export type NotePathNames = {
  folders: string[];
  note: string;
  tab: string | null;
};

/** The words line: "StudyMeAI note: Year 12 › History › India history › Key points › Section "1990 history"". */
export function notePathLine(path: NotePath, names: NotePathNames): string {
  const place = path.section ? `Section "${path.section}"` : path.mark ? `Mark "${path.mark}"` : null;
  const parts = [...names.folders, names.note || 'Untitled', ...(path.tabId && names.tab ? [names.tab] : []), ...(place ? [place] : [])];
  return `StudyMeAI note: ${parts.join(' › ')}`;
}

/** The path as it is copied: its words line, then its link. */
export const notePathText = (path: NotePath, names: NotePathNames, base = NOTE_PATH_BASE) =>
  `${notePathLine(path, names)}\n${notePathUrl(path, base)}`;

/** What the student asks the AI app to do with the part a path names. */
export type PathRequest = 'path' | 'read' | 'edit' | 'add' | 'cards' | 'links';

const ASKS: Record<Exclude<PathRequest, 'path'>, string> = {
  read: 'read this part of my notes and explain it to me simply',
  edit: 'improve this part of my notes: make it clearer and fix any mistakes. Change only this part, and keep my marks, links and images',
  add: 'add more to this part of my notes: examples, key facts and anything important that is missing. Change only this part',
  cards: 'make flashcards from this part of my notes, in a deck linked to the note',
  links: 'find my other notes on the same topics and add links to them in this part of my notes, where they fit',
};

/** What is copied for a request: the path alone, or a message for the AI app with the path in it. */
export function pathRequestText(request: PathRequest, pathText: string): string {
  return request === 'path' ? pathText : `Using StudyMe AI, ${ASKS[request]}.\n\n${pathText}`;
}

/** A section number written at a heading's start ("2.", "4.1"), which the reader leaves out. */
const HEADING_NUMBER = /^\s*(?:\d+[.)]|\d+(?:\.\d+)+\.?)(?:\s+(?=\S)|\s*$)/;
/** A name cut short, as the list of marks and the reader's contents show long ones: "What is a…". */
const CUT_SHORT = /(?:…|\.\.\.)\s*$/;

const normal = (text: string) =>
  text
    .normalize('NFKC')
    .replace(CUT_SHORT, '')
    .toLowerCase()
    .replace(/[*_`"“”‘’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Which of `names` (headings, marks, questions) a path's section or mark is: the same words; else
 * the same without a section number ("2.1 Causes" for "Causes"; a year such as "1990 history" is
 * not a number); else, for a name cut short ("What is a…"), the first that starts with it; else the
 * only one that has it in it. 'several' when more than one has it in it.
 */
export function pickName(names: string[], wanted: string): number | 'none' | 'several' {
  const want = normal(wanted);
  if (!want) return 'none';
  const plain = names.map(normal);
  const exact = plain.indexOf(want);
  if (exact >= 0) return exact;
  const unnumbered = (text: string) => normal(text.replace(HEADING_NUMBER, ''));
  const bare = unnumbered(wanted);
  const same = bare ? names.map(unnumbered).indexOf(bare) : -1;
  if (same >= 0) return same;
  if (CUT_SHORT.test(wanted)) {
    const starts = plain.findIndex((name) => name.startsWith(want));
    if (starts >= 0) return starts;
  }
  const containing = plain.flatMap((name, i) => (name.includes(want) || (name.length >= 3 && want.includes(name)) ? [i] : []));
  if (containing.length === 1) return containing[0];
  return containing.length > 1 ? 'several' : 'none';
}

const PATH_LINK = /(?:https?:\/\/[^\s/]+|studyme:\/)?\/note\/([A-Za-z0-9_-]+)(?:\?([^\s)>"'\]]*))?/;

/**
 * The path in some text: its link, the link with its words line, or the whole message it was pasted
 * in (the first note link counts). Null if there is none.
 */
export function parseNotePath(text: string): NotePath | null {
  const found = PATH_LINK.exec(text);
  if (!found) return null;
  const params = new Map<string, string>();
  for (const pair of (found[2] ?? '').split('&')) {
    const at = pair.indexOf('=');
    if (at <= 0) continue;
    try {
      params.set(pair.slice(0, at), decodeURIComponent(pair.slice(at + 1).replace(/\+/g, ' ')).trim());
    } catch {
      // A broken escape: that part of the path is left out.
    }
  }
  return {
    noteId: found[1],
    tabId: params.get('tab') || null,
    section: params.get('section') || null,
    mark: params.get('mark') || null,
  };
}

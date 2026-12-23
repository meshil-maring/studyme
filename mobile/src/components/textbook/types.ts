// What the textbook reader is given. It crosses into a web view on Android, so everything is
// plain data (functions only at the top level, and they can't return anything synchronously).
import type { ColumnWidth, TextbookTheme } from '@/components/textbook/textbook-theme';
import type { Handwriting } from '@/lib/ink';
import type { NoteLink } from '@/lib/rich-text';

/** Reading settings the reader saves through `onPrefsChange`. */
export type TextbookPrefs = {
  /** 0–3: Small, Medium, Large, Extra large. */
  size: number;
  width: ColumnWidth;
  /** 'app' follows the app's light / dark setting. */
  theme: 'app' | TextbookTheme;
  /** Handwriting tied to words: under their paragraph, or straight after their sentence. */
  ink: 'paragraph' | 'sentence';
};

/** One of the note's images, by every name the text may use for it (attachment id or file id). */
export type TextbookImage = {
  uri: string;
  caption: string | null;
  alt: string | null;
  name: string;
  /** Where the image came from (an https link), credited under it. */
  sourceUrl?: string | null;
};

export type TextbookChapter = {
  id: string;
  title: string;
  body: string;
  /** The folders the note is in, e.g. ["Year 12", "Mathematics"]. */
  path: string[];
  tags: { id: string; name: string; color: string }[];
  /** The AI app that wrote it, if any. */
  createdBy: string | null;
};

export type TextbookNeighbour = { title: string } | null;

export type TextbookReaderProps = {
  chapter: TextbookChapter;
  /** Images by reference; '' as uri while one is still downloading. */
  images: Record<string, TextbookImage>;
  /** Images the text doesn't place, shown as figures at the end. */
  extraImages: string[];
  appTheme: TextbookTheme;
  prefs: TextbookPrefs;
  previous: TextbookNeighbour;
  next: TextbookNeighbour;
  onPrefsChange?: (prefs: TextbookPrefs) => void | Promise<void>;
  onNavigate?: (to: 'previous' | 'next') => void | Promise<void>;
  onOpenImage?: (ref: string) => void | Promise<void>;
  /** A web link was tapped, e.g. an image's source (opened by the app, in the browser). */
  onOpenLink?: (url: string) => void | Promise<void>;
  onOpenTag?: (id: string) => void | Promise<void>;
  /** Back to the standard note view. */
  onUseStandard?: () => void | Promise<void>;
  /** Handwriting pages (by key, see lib/textbook.ts pageKey) that have writing on them. */
  writtenPages?: string[];
  /** Of those, the ones tied to words in the text (lib/ink-anchors.ts), with the words as title. */
  anchors?: { page: string; title: string }[];
  /** The writing to show with the text; empty or left out when it is hidden. */
  handwriting?: Handwriting[];
  /** A heading or question was tapped: open its handwriting page. */
  onOpenPage?: (page: string, title: string) => void | Promise<void>;
  /** Focus mode: one centred column, no side columns (the app hides its own header). */
  focus?: boolean;
  onFocusChange?: (on: boolean) => void | Promise<void>;
  /**
   * Who shows the actions for selected text: 'native' when the app's web view puts them in the
   * system's selection menu, 'page' when the reader shows its own bar over the selection (web).
   */
  selectionMenu?: 'native' | 'page';
  /** The selection changed (null when nothing is selected). */
  onSelectionChange?: (selection: ReaderSelectionInfo | null) => void | Promise<void>;
  /** An action on the reader's own selection bar was picked. */
  onSelectionAction?: (action: SelectionAction, selection: ReaderSelectionInfo) => void | Promise<void>;
  /** Changing this number clears the selection (after an action has used it). */
  clearSelection?: number;
  /** Changing this number opens the reading settings (text size, theme, handwriting). */
  openSettings?: number;
  /** The AI button in the reader's bar: the app opens its AI assistant. */
  onOpenAi?: () => void | Promise<void>;
  /** A Q&A tab: after its last question, ways to add more (write them, or have AI write them). */
  addQuestions?: boolean;
  /** More questions being written by AI for it, or written and waiting to be checked. */
  questionsStatus?: 'writing' | 'ready' | 'failed' | null;
  onAddQuestions?: (how: 'own' | 'ai') => void | Promise<void>;
  /**
   * The ⋯ of a mark in the list of marks (see lib/marks.ts): the app offers to rename or remove
   * it. `index` is its number in reading order, as lib/marks.ts noteMarks counts them.
   */
  onMarkMenu?: (index: number, label: string) => void | Promise<void>;
  /** A link to a note ("[[1990 history]]", lib/rich-text.ts) was tapped: the app opens that note. */
  onOpenNote?: (link: NoteLink) => void | Promise<void>;
  /**
   * A checklist item's box ("- [ ] …", lib/rich-text.ts) was tapped: the app ticks (or unticks) it.
   * `index` is its number in reading order in the chapter's text.
   */
  onToggleCheck?: (index: number) => void | Promise<void>;
  /**
   * Go to a place once the page is drawn: a section (a heading's words, or a question's) or a
   * mark (its name), as a path names them (lib/note-path.ts). A new `key` goes again.
   */
  jumpTo?: { section: string | null; mark: string | null; key: number } | null;
};

/** The reader's props that are functions (calls back into the app). */
export type TextbookReaderActions = {
  [K in keyof TextbookReaderProps as NonNullable<TextbookReaderProps[K]> extends (...args: never[]) => unknown
    ? K
    : never]: TextbookReaderProps[K];
};
/** The reader's props that are data. */
export type TextbookReaderData = Omit<TextbookReaderProps, keyof TextbookReaderActions>;

/**
 * The reader's data as one string, for the Android web view. react-native-webview hands the
 * first props to the page inside a JavaScript template string (`…`), which turns the JSON's
 * escapes (\n, \", \\) back into the characters, so any note with a line break failed to parse
 * and the reader stayed blank. URI-encoded, the data has no backslashes, backticks or "${".
 */
export const encodeReaderData = (data: TextbookReaderData): string => encodeURIComponent(JSON.stringify(data));
export const decodeReaderData = (encoded: string): TextbookReaderData =>
  JSON.parse(decodeURIComponent(encoded)) as TextbookReaderData;

/** The names of the reader's actions (every function prop of TextbookReaderProps). */
const READER_ACTIONS: { [K in keyof Required<TextbookReaderActions>]: true } = {
  onPrefsChange: true,
  onNavigate: true,
  onOpenImage: true,
  onOpenLink: true,
  onOpenTag: true,
  onUseStandard: true,
  onOpenPage: true,
  onFocusChange: true,
  onSelectionChange: true,
  onSelectionAction: true,
  onOpenAi: true,
  onAddQuestions: true,
  onMarkMenu: true,
  onOpenNote: true,
  onToggleCheck: true,
};

/**
 * A script that gives the reader's page its first props on Android, the way Expo's page expects
 * them. Expo hands them over through react-native-webview's injectedJavaScriptObject, but on
 * Android that version only sets it up as the page starts when there is also a before-content
 * script, so the page found no props and stayed blank. This is that script (the web view's
 * injectedJavaScriptBeforeContentLoaded), and it sets the props itself too; when the handover
 * did work, its values are kept.
 *
 * It isn't sure to run before the page's bundle: react-native-webview runs it from onPageStarted.
 * When it comes after, src/lib/dom-start.ts has already started the page without props, and
 * they arrive once the page tells the app it is ready.
 */
export function readerStartScript(props: { data: string }): string {
  const initial = JSON.stringify({ names: Object.keys(READER_ACTIONS), props });
  return (
    "window.$$EXPO_DOM_HOST_OS = window.$$EXPO_DOM_HOST_OS || 'android';\n" +
    `window.$$EXPO_INITIAL_PROPS = window.$$EXPO_INITIAL_PROPS || ${initial};\ntrue;`
  );
}

export type SelectionAction = 'highlight' | 'flashcard' | 'question' | 'mark' | 'write' | 'edit' | 'ai' | 'path' | 'copy';

/** The actions on selected text, in order (the app's selection menu lists the same). */
export const SELECTION_ACTIONS: { action: SelectionAction; label: string }[] = [
  { action: 'highlight', label: 'Highlight' },
  { action: 'flashcard', label: 'Make flashcard' },
  // A question for the note's Quiz tab: the selected words become the blank (lib/selection.ts).
  { action: 'question', label: 'Make question' },
  // A place to jump back to from the list of marks (lib/marks.ts); picked again, it is taken off.
  { action: 'mark', label: 'Mark this place' },
  { action: 'write', label: 'Write by hand' },
  { action: 'edit', label: 'Edit text' },
  { action: 'ai', label: 'Ask AI' },
  // Where the selected words are (the note, tab and section), for an AI app (lib/note-path.ts).
  { action: 'path', label: 'Copy path for AI' },
  { action: 'copy', label: 'Copy' },
];

/** The selection, as the reader sees it (see lib/selection.ts ReaderSelection). */
export type ReaderSelectionInfo = {
  text: string;
  position: number | null;
  section: string | null;
  /** The handwriting page it belongs to (its question or exercise, else its heading), if any. */
  page?: { key: string; title: string } | null;
  /** A section's heading, from the contents or the toolbar rather than selected: its mark is the section's. */
  heading?: boolean;
};

export const DEFAULT_PREFS: TextbookPrefs = { size: 1, width: 'normal', theme: 'app', ink: 'paragraph' };

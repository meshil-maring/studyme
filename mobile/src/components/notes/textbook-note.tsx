// A note in the textbook reader (components/textbook): gets what the reader needs (images,
// saved reading settings, the theme) and handles what it asks for (open an image or tag, go to
// the previous or next note, go back to the standard view, add, rename or remove a mark, copy a
// path for an AI app).
import * as Clipboard from 'expo-clipboard';
import { File } from 'expo-file-system';
import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { useUniwind } from 'uniwind';

import { MarkMenu, type MarkRef } from '@/components/notes/mark-menu';
import { openImageSource } from '@/components/notes/note-images';
import { SelectionEditSheet } from '@/components/notes/selection-edit';
import TextbookReader from '@/components/textbook/textbook-reader';
import { COLUMN_WIDTHS, TEXT_SCALES, TEXTBOOK_THEMES, type TextbookTheme } from '@/components/textbook/textbook-theme';
import {
  DEFAULT_PREFS,
  encodeReaderData,
  readerStartScript,
  SELECTION_ACTIONS,
  type ReaderSelectionInfo,
  type TextbookReaderData,
  type SelectionAction,
  type TextbookImage,
  type TextbookPrefs,
} from '@/components/textbook/types';
import { useColors } from '@/components/ui';
import { ImageViewer } from '@/components/ui/image-viewer';
import { useReadingSize } from '@/components/ui/rich-text';
import { getNoteBookmarks, getTextbookPrefs, setNoteBookmarks, setTextbookPrefs } from '@/data/settings';
import type { FolderCrumb, Note, NoteAttachment, Tag } from '@/data/types';
import { toggleNoteCheck } from '@/lib/checklist';
import { toast } from '@/lib/dialogs';
import type { Handwriting } from '@/lib/ink';
import { toggleMarkAtSelection } from '@/lib/marks';
import { bodyWithoutTitle, convertNote } from '@/lib/notes';
import type { QuizQuestion } from '@/lib/quiz';
import type { NoteLink } from '@/lib/rich-text';
import { cardFromSelection, questionFromSelection, selectionWords, toggleSelectionHighlight, type ReaderSelection } from '@/lib/selection';
import { newQuestionId } from '@/lib/tab-quiz';
import { isAnchorPage } from '@/lib/ink-anchors';
import { tabTextbookBody, type NoteTab } from '@/lib/note-tabs';
import { tagColor } from '@/lib/tags';
import { buildTextbook, parseChapterTitle } from '@/lib/textbook';
import { useQuestionJob } from '@/services/question-writer';

/** Images bigger than this aren't copied into the reader on a phone (they show as "can't load"). */
const MAX_INLINE_IMAGE_BYTES = 6 * 1024 * 1024;

/** The saved textbook settings, checked (they come from storage); null if none or unreadable. */
export function readPrefs(saved: unknown): TextbookPrefs | null {
  if (!saved || typeof saved !== 'object') return null;
  const s = saved as Partial<Record<keyof TextbookPrefs, unknown>>;
  const size = typeof s.size === 'number' && Number.isInteger(s.size) && s.size >= 0 && s.size < TEXT_SCALES.length ? s.size : DEFAULT_PREFS.size;
  const width = typeof s.width === 'string' && s.width in COLUMN_WIDTHS ? (s.width as TextbookPrefs['width']) : DEFAULT_PREFS.width;
  const theme = s.theme === 'light' || s.theme === 'dark' || s.theme === 'app' ? s.theme : DEFAULT_PREFS.theme;
  const ink = s.ink === 'paragraph' || s.ink === 'sentence' ? s.ink : DEFAULT_PREFS.ink;
  return { size, width, theme, ink };
}

/** The reader's colours: its own choice, or the app's theme. */
const readerTheme = (prefs: TextbookPrefs, app: string | undefined): TextbookTheme =>
  prefs.theme === 'app' ? (app === 'dark' ? 'dark' : 'light') : prefs.theme;

/** The reader's selection actions, as items of the system's selection menu. */
const MENU_ITEMS = SELECTION_ACTIONS.map(({ action, label }) => ({ key: action, label }));
// A tab has no handwriting pages of its own, so no Write by hand.
const TAB_MENU_ITEMS = MENU_ITEMS.filter((item) => item.key !== 'write');
// A Quiz tab is changed in its own editor, never as text: nothing to mark.
const QUIZ_MENU_ITEMS = TAB_MENU_ITEMS.filter((item) => item.key !== 'mark');

/**
 * The note with sections bookmarked in the reader before marks (kept on this device only, by
 * section id) marked in its text instead, so they show in the list of marks on every device.
 */
export function withBookmarksAsMarks(shown: Note, ids: string[]): Note {
  const book = buildTextbook(textbookBody(shown), { chapter: parseChapterTitle(shown.title).number });
  let out = shown;
  for (const id of ids) {
    const entry = book.toc.find((e) => e.id === id && !e.question);
    if (!entry) continue;
    const done = toggleMarkAtSelection(out, { text: entry.title, position: null, section: entry.title }, { mode: 'add', heading: true });
    if (done) out = done.note;
  }
  return out;
}

const NO_HANDWRITING: Handwriting[] = [];

const SIZE_FROM_READING: Record<string, number> = { sm: 0, base: 1, lg: 2, xl: 3 };
/**
 * The note's text as one chapter. Cornell notes become sections: each cue a heading with its
 * notes under it, and the summary last (the same as switching the note to plain).
 */
export function textbookBody(note: Note): string {
  if (note.style !== 'cornell') return bodyWithoutTitle(note.body, note.title);
  return convertNote(note, 'plain').body.replace(/^## Summary\n([\s\S]*)$/m, ':::summary\n$1\n:::');
}

/** What the reader shows: the note, or one of its tabs as a plain note of its own. */
export function readerNote(note: Note, tab: NoteTab | null): Note {
  return tab ? { ...note, style: 'plain', title: tab.title, body: tabTextbookBody(tab), createdBy: tab.createdBy } : note;
}

/**
 * The images as the reader can load them. On the web they are already data: URLs. In the
 * Android web view, files in the app's storage can't be loaded by path, so they are read in.
 */
function useReaderImages(images: NoteAttachment[]): Record<string, TextbookImage> | null {
  const [loaded, setLoaded] = useState<Record<string, TextbookImage> | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const out: Record<string, TextbookImage> = {};
      for (const image of images) {
        let uri = image.uri;
        if (uri && Platform.OS !== 'web' && !uri.startsWith('data:')) {
          try {
            const file = new File(uri);
            uri = file.size > MAX_INLINE_IMAGE_BYTES ? '' : `data:${image.mimeType ?? 'image/jpeg'};base64,${await file.base64()}`;
          } catch {
            uri = '';
          }
        }
        const entry: TextbookImage = {
          uri,
          caption: image.caption,
          alt: image.altText,
          name: image.name,
          sourceUrl: image.sourceUrl,
        };
        // ":::image" lines name an image by its attachment id or by its stored file's id.
        out[image.id] = entry;
        const fileId = image.remoteKey?.split('/').pop();
        if (fileId) out[fileId] = entry;
      }
      if (!cancelled) setLoaded(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [images]);
  return loaded;
}

export function TextbookNote({
  note,
  path,
  tags,
  images,
  extraImageIds,
  previous,
  next,
  onNavigate,
  onUseStandard,
  focus,
  onFocusChange,
  handwriting,
  showHandwriting,
  onHighlight,
  tab = null,
  openSettings = 0,
  onOpenAi,
  onAddQuestions,
  onMakeQuestion,
  onAskAi,
  onDeleteImage,
  onCopyPath,
  onOpenNote,
  jumpTo = null,
}: {
  note: Note;
  path: FolderCrumb[];
  tags: Tag[];
  images: NoteAttachment[];
  /** Images the text doesn't place, by attachment id. */
  extraImageIds: string[];
  previous: Note | null;
  next: Note | null;
  onNavigate: (to: 'previous' | 'next') => void;
  onUseStandard: () => void;
  /** Focus mode: just the text, without the app's header or the reader's side columns. */
  focus: boolean;
  onFocusChange: (on: boolean) => void;
  /** Headings and questions with handwritten notes, and whether to show the writing in the text. */
  handwriting: Handwriting[];
  showHandwriting: boolean;
  /** The note with a highlight added or taken off from selected text, to save. */
  onHighlight: (next: Note) => void;
  /**
   * A tab of the note to show in place of its text (Q&A as exercises with folded answers). The
   * note given to onHighlight then has the tab's text as its body, in the reader's form
   * (tabBodyFromTextbook turns it back).
   */
  tab?: NoteTab | null;
  /** Changing this number opens the reader's reading settings (from the app's ⋮ menu). */
  openSettings?: number;
  /** The reader's AI button. */
  onOpenAi?: () => void;
  /** After a Q&A tab's last question: write more yourself, or have AI write them. */
  onAddQuestions?: (how: 'own' | 'ai') => void;
  /** Make question on selected text: a question for the note's Quiz tab, to check and save. */
  onMakeQuestion?: (question: QuizQuestion) => void;
  /** AI on selected text: opens the Ask AI pop-up (components/ai/selection-ai.tsx) about it. */
  onAskAi?: (selection: ReaderSelection) => void;
  /** Delete in the full-screen viewer, by attachment id; true once the image is gone. */
  onDeleteImage?: (id: string) => Promise<boolean>;
  /** "Copy path for AI" on selected words (their section) or a mark: the app copies its path (lib/note-path.ts). */
  onCopyPath?: (place: { section: string | null; mark: string | null }) => void;
  /** A link to a note in the text ("[[1990 history]]", lib/rich-text.ts) was tapped. */
  onOpenNote?: (link: NoteLink) => void;
  /** A place to go to once the reader is drawn (a path's section or mark, or a section a link names). */
  jumpTo?: TextbookReaderData['jumpTo'];
}) {
  const db = useSQLiteContext();
  const colors = useColors();
  const shown = useMemo(() => readerNote(note, tab), [note, tab]);
  // The reader's own id: old bookmarks and the page it opened are kept apart for each tab.
  const readerId = tab ? `${note.id}/${tab.id}` : note.id;
  // A Quiz tab can't be changed as text (no highlights or marks).
  const fixed = tab?.kind === 'quiz';
  const { theme } = useUniwind();
  const readingSize = useReadingSize();
  const readerImages = useReaderImages(images);
  const [saved, setSaved] = useState<{ prefs: TextbookPrefs; bookmarks: string[] } | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const viewable = useMemo(() => images.filter((i) => i.uri !== ''), [images]);
  // Handwriting pages belong to the note's own text, not to its tabs.
  const pages = tab ? NO_HANDWRITING : handwriting;
  const writtenPages = useMemo(() => pages.map((h) => h.page), [pages]);
  const anchors = useMemo(
    () => pages.filter((h) => isAnchorPage(h.page)).map(({ page, title }) => ({ page, title })),
    [pages],
  );
  const shownHandwriting = useMemo(() => (showHandwriting ? pages : NO_HANDWRITING), [pages, showHandwriting]);
  const openPage = useCallback(
    (page: string, title: string) => router.push({ pathname: '/note-page', params: { noteId: note.id, page, title } }),
    [note.id],
  );
  const onOpenPage = tab ? undefined : openPage;

  useEffect(() => {
    let cancelled = false;
    Promise.all([getTextbookPrefs(db), getNoteBookmarks(db, readerId)])
      .then(([prefs, bookmarks]) => {
        if (cancelled) return;
        setSaved({
          // Until the reader's own size is chosen, it follows Settings → Text size.
          prefs: readPrefs(prefs) ?? { ...DEFAULT_PREFS, size: SIZE_FROM_READING[readingSize] ?? 1 },
          bookmarks,
        });
      })
      .catch(() => !cancelled && setSaved({ prefs: DEFAULT_PREFS, bookmarks: [] }));
    return () => {
      cancelled = true;
    };
  }, [db, readerId, readingSize]);

  const chapter = useMemo(
    () => ({
      id: readerId,
      title: shown.title,
      body: textbookBody(shown),
      path: path.map((p) => p.name),
      tags: tags.map((t) => ({ id: t.id, name: t.name, color: tagColor(t.color) })),
      createdBy: shown.createdBy,
    }),
    [readerId, shown, path, tags],
  );

  // Sections bookmarked before marks: marked in the note's text, once, and the old list cleared.
  const converted = useRef<string | null>(null);
  useEffect(() => {
    if (!saved || converted.current === readerId) return;
    converted.current = readerId;
    if (saved.bookmarks.length === 0) return;
    if (!fixed) {
      const next = withBookmarksAsMarks(shown, saved.bookmarks);
      if (next !== shown) onHighlight(next);
    }
    void setNoteBookmarks(db, readerId, []);
  }, [saved, readerId, fixed, shown, onHighlight, db]);

  const onPrefsChange = useCallback((prefs: TextbookPrefs) => void setTextbookPrefs(db, prefs), [db]);
  const onOpenTag = useCallback((id: string) => router.push({ pathname: '/tag/[id]', params: { id } }), []);
  const onOpenImage = useCallback(
    (ref: string) => {
      const index = viewable.findIndex((i) => i.id === ref || i.remoteKey?.endsWith(`/${ref}`));
      if (index !== -1) setViewing(index);
    },
    [viewable],
  );

  // Selected text: the reader reports it as it changes. The system's menu only gives the text, so
  // where it was on the page comes from the last report (when it is about the same text).
  const selection = useRef<ReaderSelectionInfo | null>(null);
  const [clearSelection, setClearSelection] = useState(0);
  // Selected text the edit pop-up is open for.
  const [editing, setEditing] = useState<ReaderSelectionInfo | null>(null);
  const onSelectionChange = useCallback((info: ReaderSelectionInfo | null) => {
    selection.current = info;
  }, []);
  const onSelectionAction = useCallback(
    (action: SelectionAction, picked: ReaderSelectionInfo) => {
      setClearSelection((n) => n + 1);
      if (action === 'copy') {
        void Clipboard.setStringAsync(picked.text);
        // Android 13 and later show their own "copied" notice.
        if (Platform.OS === 'android' && Number(Platform.Version) < 33) toast('Copied');
      } else if (action === 'highlight') {
        const next = toggleSelectionHighlight(shown, picked);
        if (next) onHighlight(next);
        else toast("That part can't be highlighted");
      } else if (action === 'write') {
        if (picked.page && onOpenPage) onOpenPage(picked.page.key, picked.page.title);
        else toast('Pick text under a heading or question to write about it by hand');
      } else if (action === 'ai') {
        onAskAi?.(picked);
      } else if (action === 'path') {
        onCopyPath?.({ section: picked.section, mark: null });
      } else if (action === 'edit') {
        setEditing(picked);
      } else if (action === 'question') {
        onMakeQuestion?.(questionFromSelection(picked, shown, newQuestionId()));
      } else if (action === 'mark') {
        if (fixed) {
          toast("A Quiz tab can't have marks");
          return;
        }
        // Picked again, a mark is taken off. A section's comes from the contents or the toolbar.
        const done = toggleMarkAtSelection(shown, picked, { heading: picked.heading === true });
        if (!done) {
          toast(picked.heading ? "That section can't be marked" : "That part can't be marked");
          return;
        }
        if (done.note !== shown) onHighlight(done.note);
        toast(done.marked ? 'Marked' : 'Mark removed');
      } else {
        const card = cardFromSelection(picked, shown);
        router.push({ pathname: '/note-cards', params: { noteId: note.id, front: card.front, back: card.back } });
      }
    },
    [note.id, shown, fixed, onHighlight, onOpenPage, onMakeQuestion, onAskAi, onCopyPath],
  );
  // A checklist item's box tapped: ticked in the text the reader shows (a tab's too), and saved like a highlight.
  const onToggleCheck = useCallback(
    (index: number) => {
      if (fixed) return;
      const next = toggleNoteCheck(shown, index);
      if (next) onHighlight(next);
    },
    [shown, fixed, onHighlight],
  );

  // A mark's ⋯ in the reader's list of marks (or its bookmark in the text): rename or remove it.
  const [markMenu, setMarkMenu] = useState<MarkRef | null>(null);
  const onMarkMenu = useCallback((index: number, label: string) => setMarkMenu({ index, label }), []);
  const onCustomMenuSelection = useCallback(
    (event: { nativeEvent: { key: string; selectedText: string } }) => {
      const { key, selectedText } = event.nativeEvent;
      const action = SELECTION_ACTIONS.find((a) => a.action === key)?.action;
      const text = selectedText.trim() || selection.current?.text || '';
      if (!action || !text) return;
      const last = selection.current;
      const same = last !== null && selectionWords(last.text).join(' ') === selectionWords(text).join(' ');
      onSelectionAction(
        action,
        same ? { ...last, text } : { text, position: null, section: last?.section ?? null, page: last?.page ?? null },
      );
    },
    [onSelectionAction],
  );

  const addQuestions = tab?.kind === 'qa' && onAddQuestions !== undefined;
  const questionsStatus = useQuestionJob(addQuestions ? tab?.id : null)?.status ?? null;
  const readerData: TextbookReaderData | null = useMemo(
    () =>
      readerImages && saved
        ? {
            chapter,
            images: readerImages,
            extraImages: extraImageIds,
            appTheme: theme === 'dark' ? 'dark' : 'light',
            prefs: saved.prefs,
            previous: previous ? { title: previous.title } : null,
            next: next ? { title: next.title } : null,
            writtenPages,
            anchors,
            handwriting: shownHandwriting,
            focus,
            selectionMenu: Platform.OS === 'web' ? 'page' : 'native',
            clearSelection,
            openSettings,
            addQuestions,
            questionsStatus,
            jumpTo,
          }
        : null,
    [
      chapter,
      readerImages,
      extraImageIds,
      theme,
      saved,
      previous,
      next,
      writtenPages,
      anchors,
      shownHandwriting,
      focus,
      clearSelection,
      openSettings,
      addQuestions,
      questionsStatus,
      jumpTo,
    ],
  );
  // In the Android web view the data goes as one encoded string (see encodeReaderData).
  const readerInput = useMemo(
    () => (readerData && Platform.OS !== 'web' ? { data: encodeReaderData(readerData) } : readerData),
    [readerData],
  );
  // The page's first props on Android, set by the web view's own start script (see
  // readerStartScript). Kept from when the note's reader opened: later changes go as updates.
  const [startScript, setStartScript] = useState<{ id: string; script: string } | null>(null);
  if (Platform.OS === 'android' && readerInput && 'data' in readerInput && startScript?.id !== readerId) {
    setStartScript({ id: readerId, script: readerStartScript(readerInput) });
  }

  if (!readerInput || !saved) {
    return (
      <View className="flex-1 items-center justify-center" style={{ backgroundColor: colors.page }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  return (
    <View className="flex-1" testID="textbook-note">
      <TextbookReader
        key={readerId}
        {...readerInput}
        onPrefsChange={onPrefsChange}
        onNavigate={onNavigate}
        onOpenImage={onOpenImage}
        onOpenLink={openImageSource}
        onOpenTag={onOpenTag}
        onUseStandard={onUseStandard}
        onOpenPage={onOpenPage}
        onFocusChange={onFocusChange}
        onSelectionChange={onSelectionChange}
        onSelectionAction={onSelectionAction}
        onOpenAi={onOpenAi}
        onAddQuestions={onAddQuestions}
        onMarkMenu={onMarkMenu}
        onOpenNote={onOpenNote}
        onToggleCheck={onToggleCheck}
        dom={{
          // react-native-webview, not Expo's own web view: only it can put the reader's actions
          // in the system's selection menu (in place of Copy / Select all / Web search).
          useExpoDOMWebView: false,
          menuItems: fixed ? QUIZ_MENU_ITEMS : tab ? TAB_MENU_ITEMS : MENU_ITEMS,
          onCustomMenuSelection,
          ...(Platform.OS === 'android' && startScript?.id === readerId
            ? { injectedJavaScriptBeforeContentLoaded: startScript.script }
            : null),
          // The page scrolls inside the reader (its own scroll box), so the web view itself never does.
          style: { flex: 1, backgroundColor: TEXTBOOK_THEMES[readerTheme(saved.prefs, theme)].page },
          containerStyle: { flex: 1 },
        }}
      />
      <SelectionEditSheet note={shown} selection={editing} onClose={() => setEditing(null)} onChange={onHighlight} />
      <MarkMenu
        note={shown}
        mark={fixed ? null : markMenu}
        onClose={() => setMarkMenu(null)}
        onChange={onHighlight}
        onCopyPath={onCopyPath && ((mark) => onCopyPath({ section: null, mark: mark.label }))}
      />
      <ImageViewer
        images={viewable.map((v) => ({ key: v.id, uri: v.uri, name: v.name, caption: v.caption, altText: v.altText }))}
        index={viewing}
        onIndexChange={setViewing}
        onClose={() => setViewing(null)}
        onDelete={onDeleteImage && ((image) => onDeleteImage(image.key))}
      />
    </View>
  );
}

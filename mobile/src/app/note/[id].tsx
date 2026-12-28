import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Platform, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SelectionAiSheet } from '@/components/ai/selection-ai';
import { AiPathSheet, type AiPathTarget } from '@/components/notes/ai-path-sheet';
import { AttachmentList } from '@/components/cards/attachments';
import { AiBadge, FolderTrail } from '@/components/notes/folder-browser';
import { FocusReader } from '@/components/notes/focus-reader';
import { HandwrittenPage } from '@/components/notes/handwriting';
import { NoteHighlighter } from '@/components/notes/highlighter';
import { HandwritingList } from '@/components/notes/inline-handwriting';
import { MarkMenu } from '@/components/notes/mark-menu';
import { MarkRail, useMarkRail } from '@/components/notes/mark-rail';
import { ArticleHeader, ArticleNote, CornellPaper } from '@/components/notes/note-layouts';
import { NoteAiBar } from '@/components/notes/note-ai-bar';
import { NoteImages, NoteImagesProvider, placedImageIds, type ImageSyncState } from '@/components/notes/note-images';
import { askToDeleteTab, NoteTabActions, NoteTabBar, NoteTabView } from '@/components/notes/note-tabs';
import { ShareSheet } from '@/components/notes/share-sheet';
import { StudyMarkChips, StudyMarkEdge, StudyMarkSheet } from '@/components/notes/study-marks';
import { readerNote, TextbookNote } from '@/components/notes/textbook-note';
import { ReadAloudButton, ReadAloudPlayer, useReadAloud } from '@/components/notes/read-aloud';
import { FocusSoundButton } from '@/components/study/focus-sound';
import { useHideStudyPill } from '@/components/study/study-pill';
import { PatrickHand_400Regular, useFonts } from '@expo-google-fonts/patrick-hand';

import { ActionSheet, type SheetAction } from '@/components/ui/action-sheet';
import { DetailsSheet, historyDetails } from '@/components/ui/details-sheet';
import {
  NoteLookProvider,
  useNoteFont,
  type NoteLook,
} from '@/components/ui/rich-text';
import { TagChip } from '@/components/tags/tag-chip';
import { Button, EmptyState, Icon, IconButton, scaled, useColors } from '@/components/ui';
import { NoteChecksProvider } from '@/components/ui/note-checks';
import { NoteLinksProvider, openNoteLink } from '@/components/ui/note-links';
import { NoteMarksProvider } from '@/components/ui/note-marks';
import { countCardsFromNote } from '@/data/cards';
import { getFolderPath } from '@/data/folders';
import { TRASH_DAYS } from '@/data/trash';
import {
  deleteNote,
  findLinkedNote,
  getNote,
  listNoteAttachments,
  listNotes,
  markNoteRead,
  setNoteFavorite,
  setStudyMark,
  updateNote,
} from '@/data/notes';
import {
  getNoteHandwriting,
  getNoteView,
  getNoteViewDefault,
  getShowNotePages,
  getSortOrder,
  setNoteHandwriting,
  setNoteView,
  setShowNotePages,
  type NoteView,
  type NoteViewDefault,
} from '@/data/settings';
import { listNotePages } from '@/data/note-pages';
import { listNoteTabs, updateNoteTab } from '@/data/note-tabs';
import { listTagsForNotes } from '@/data/tags';
import type { FolderCrumb, Note, NoteAttachment, StudyMark, Tag } from '@/data/types';
import { useReadingTime } from '@/hooks/use-reading-time';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { removeFile } from '@/lib/attachment-files';
import { confirm } from '@/lib/confirm';
import { tell, toast } from '@/lib/dialogs';
import { noteMarks } from '@/lib/marks';
import { pickName } from '@/lib/note-path';
import { MAX_TABS_PER_NOTE, tabBodyFromTextbook, type NoteTab } from '@/lib/note-tabs';
import type { QuizQuestion } from '@/lib/quiz';
import { useOptionalAccount } from '@/providers/account-context';
import { toggleCheckInText, toggleNoteCheck } from '@/lib/checklist';
import { bodyWithoutTitle, isGoodToKnow, noteSections, suggestCards } from '@/lib/notes';
import type { NoteLink } from '@/lib/rich-text';
import { looksLikeTextbook } from '@/lib/textbook';
import { inkPreviews, parseSheets, sheetsHaveInk, type Handwriting } from '@/lib/ink';
import type { ReaderSelection } from '@/lib/selection';
import { sortNotes } from '@/lib/sort';
import { changeWithUndo, checkEdits, deleteImageFromNote, stepEdit, type EditTarget } from '@/services/ai-edits';
import { useNoteAiJobs, type NoteAiJob } from '@/services/note-ai-jobs';

/**
 * Reading a note. Read it aloud, step through the folder, and (from the ⋮ menu) make flashcards, favourite, edit or delete it.
 * A note is shown in the standard view, or typeset like a textbook (maths, numbered sections, worked examples): notes with
 * maths or textbook blocks open as a textbook unless the ⋮ menu says otherwise for that note.
 */
export default function NoteScreen() {
  // focus=1: opened with Previous / Next from focus mode, so stay in focus mode. tab=<id>: open on that
  // tab. section=<heading> or mark=<name>: open at that place (a path from "Copy path for AI", lib/note-path.ts).
  const {
    id,
    focus: startInFocus,
    tab: startTab,
    section: startSection,
    mark: startMark,
  } = useLocalSearchParams<{ id: string; focus?: string; tab?: string; section?: string; mark?: string }>();
  // The music button is in the header here, so the floating pill isn't needed.
  useHideStudyPill();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const [note, setNote] = useState<Note | null | undefined>(undefined); // undefined = loading
  const [path, setPath] = useState<FolderCrumb[]>([]);
  const [attachments, setAttachments] = useState<NoteAttachment[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  // Handwritten notes for headings and questions (each has its own page; see /note-page),
  // shown with the text unless hidden from the ⋮ menu.
  const [pageWriting, setPageWriting] = useState<Handwriting[]>([]);
  const [showPages, setShowPages] = useState(true);
  const writtenPages = useMemo(() => new Set(pageWriting.map((w) => w.page)), [pageWriting]);
  // The note's tabs (Key points, Questions & answers…), and the one shown; null = the note itself.
  const [tabs, setTabs] = useState<NoteTab[]>([]);
  // Counts up to open the textbook reader's reading settings (from the ⋮ menu).
  const [openSettings, setOpenSettings] = useState(0);
  const [activeTab, setActiveTab] = useState<string | null>(startTab ?? null);
  // The tab whose menu (Edit, Delete) is open.
  const [tabMenu, setTabMenu] = useState<NoteTab | null>(null);
  // A question made from selected text, waiting for the student to pick which Quiz tab it goes in.
  const [newQuestion, setNewQuestion] = useState<QuizQuestion | null>(null);
  // The Ask AI pop-up: the selected text it is about, the tab that text is in (null = the note), and
  // the request it was opened again for. AI's work goes on with it closed, shown by the bar over the text.
  const [asking, setAsking] = useState<{ tabId: string | null; selection: ReaderSelection; jobId: number | null } | null>(null);
  const aiJobs = useNoteAiJobs(id);
  // How many flashcards were made from this note (Make flashcards); they open from the header.
  const [cardCount, setCardCount] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [aiMenuOpen, setAiMenuOpen] = useState(false);
  // "Mark as": Read, Need to recall, Important… (components/notes/study-marks.tsx).
  const [marking, setMarking] = useState(false);
  // Share: a link, a PDF, a StudyMe file or text (components/notes/share-sheet.tsx).
  const [shareOpen, setShareOpen] = useState(false);
  const { width: windowWidth } = useWindowDimensions();
  const [detailsOpen, setDetailsOpen] = useState(false);
  // The page scrolls to a section when one is picked from a plain note's contents.
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  // Marks in the standard view (lib/marks.ts): the rail at the right edge goes to them.
  const viewMarks = useMemo(() => (note && note.style !== 'handwritten' ? noteMarks(note) : []), [note]);
  const markRail = useMarkRail(scroll, viewMarks.length);
  // A place to go to once the text is drawn, in the reader or the standard view: the section or
  // mark the note was opened at, or one of its sections a link in it names ("[[#Causes]]"). Each
  // new key goes again; picking a tab drops it.
  const [jumpTo, setJumpTo] = useState<JumpTo | null>(() =>
    startSection || startMark ? { section: startSection || null, mark: startMark || null, key: 1 } : null,
  );
  // Keys only go up, so a place gone to before is gone to again.
  const jumps = useRef(1);
  // "Copy path for AI" (components/notes/ai-path-sheet.tsx): the part its sheet is open for.
  const [pathFor, setPathFor] = useState<AiPathTarget | null>(null);
  // The other notes in the same folder (or at the top level), in the order they're listed, for Previous / Next.
  const [siblings, setSiblings] = useState<Note[]>([]);
  const [focus, setFocus] = useState(startInFocus === '1');
  const exitFocus = useCallback(() => setFocus(false), []);
  // Highlighting: the note's words are shown to tap (to highlight them, or to mark places).
  const [highlighting, setHighlighting] = useState(false);
  const [highlightMode, setHighlightMode] = useState<'highlight' | 'mark'>('highlight');
  const stopHighlighting = useCallback(() => setHighlighting(false), []);
  const readAloud = useReadAloud(note ?? null);
  // Reading counts towards the day's study time (hooks/use-reading-time.ts).
  useReadingTime(db, note ? note.id : null);
  const stopReading = readAloud.stop;
  // Cornell notes are shown in a handwritten font, unless it was turned off from the ⋮ menu.
  const [handwriting, setHandwriting] = useState(true);
  // standard / textbook as chosen for this note; null = never chosen, so it depends on what the note has.
  const [chosenView, setChosenView] = useState<NoteView | null>(null);
  // How notes open when not switched one by one (Settings → Notes open as).
  const [viewDefault, setViewDefault] = useState<NoteViewDefault>('auto');
  const [fontLoaded] = useFonts({ PatrickHand_400Regular });

  const load = useCallback(async () => {
    // Changed in the editor or by a sync since AI changed it: no undo that would take that back.
    void checkEdits(db, id).catch(() => {});
    const n = await getNote(db, id);
    // Shown under "Continue Studying" on Home.
    if (n) void markNoteRead(db, n.id);
    const [p, a, t, s, h, v, d, w, shown, sort, tb, cc] = await Promise.all([
      getFolderPath(db, n?.folderId ?? null),
      listNoteAttachments(db, id),
      listTagsForNotes(db, [id]),
      n ? listNotes(db, n.folderId) : Promise.resolve([]),
      getNoteHandwriting(db),
      getNoteView(db, id),
      getNoteViewDefault(db),
      listNotePages(db, id),
      getShowNotePages(db),
      // Previous and Next follow the order the folder's list is in.
      getSortOrder(db, 'notes').catch(() => 'default' as const),
      listNoteTabs(db, id),
      countCardsFromNote(db, id),
    ]);
    setTabs(tb);
    setCardCount(cc);
    setPageWriting(w.map((x) => ({ page: x.page, title: x.title, sheets: inkPreviews(x.sheets) })));
    setShowPages(shown);
    setHandwriting(h);
    setChosenView(v);
    setViewDefault(d);
    setNote(n);
    setPath(p);
    setAttachments(a);
    setTags(t.get(id) ?? []);
    // Good to know stays last.
    setSiblings([...sortNotes(s.filter((x) => !isGoodToKnow(x)), sort), ...s.filter(isGoodToKnow)]);
  }, [db, id]);

  // A sync can bring images an AI app added (or finish downloading them): show them.
  const account = useOptionalAccount();
  useReloadAfterSync(load);

  useFocusEffect(
    useCallback(() => {
      load();
      // Opening the editor or another screen stops the reading.
      return stopReading;
    }, [load, stopReading]),
  );

  if (note === undefined) return <Stack.Screen options={{ title: '' }} />;

  if (note === null) {
    return (
      <View className="flex-1 justify-center bg-page">
        <Stack.Screen options={{ title: 'Not found' }} />
        <EmptyState icon="alert-circle-outline" title="Note not found" text="This note no longer exists." />
      </View>
    );
  }

  const current = note;
  const cornell = current.style === 'cornell';
  // Handwritten notes are a drawing: no text to read aloud, typeset or turn into cards.
  const handwritten = current.style === 'handwritten';
  const sheets = handwritten ? parseSheets(current.body) : null;
  // Images show as figures; PDFs and audio stay chips. A file still downloading (uri '') can
  // only be shown as loading, so only images are listed before they arrive.
  const images = attachments.filter((a) => a.kind === 'image');
  const files = attachments.filter((a) => a.kind !== 'image' && a.uri !== '');
  // Images the text places (":::image" lines, e.g. inside a Cornell row) show there; the rest at the end.
  const placed = placedImageIds(current, images);
  const otherImages = images.filter((i) => !placed.has(i.id));
  const imageSync: ImageSyncState = {
    signedIn: account?.user != null,
    syncing: account?.syncStatus === 'syncing',
    error: account?.syncError ?? null,
    onSyncNow: account?.user ? () => void account.syncNow() : undefined,
  };
  const suggested = suggestCards(current).length;
  const isEmpty = sheets
    ? !sheetsHaveInk(sheets)
    : cornell
      ? current.rows.length === 0 && !current.summary
      : !bodyWithoutTitle(current.body, current.title).trim();
  const position = siblings.findIndex((n) => n.id === current.id);
  const previous = position > 0 ? siblings[position - 1] : null;
  const next = position >= 0 && position < siblings.length - 1 ? siblings[position + 1] : null;
  const look: NoteLook = cornell
    ? { cornell: true, font: handwriting && fontLoaded ? 'PatrickHand_400Regular' : undefined }
    : { article: true };
  const plainBody = bodyWithoutTitle(current.body, current.title);
  const allText = cornell ? [...current.rows.map((r) => r.notes), current.summary].join('\n') : current.body;
  const view: NoteView =
    chosenView ?? (viewDefault !== 'auto' ? viewDefault : looksLikeTextbook(allText) ? 'textbook' : 'standard');
  const textbook = view === 'textbook' && !isEmpty && !handwritten;

  async function chooseView(next: NoteView) {
    setChosenView(next);
    if (next === 'standard') setFocus(false);
    await setNoteView(db, current.id, next);
  }

  function openSibling(to: 'previous' | 'next') {
    const target = to === 'previous' ? previous : next;
    // In focus mode the next note opens in focus mode too.
    if (target) router.replace({ pathname: '/note/[id]', params: focus ? { id: target.id, focus: '1' } : { id: target.id } });
  }

  async function toggleHandwriting() {
    await setNoteHandwriting(db, !handwriting);
    setHandwriting(!handwriting);
  }

  function edit() {
    router.push({ pathname: '/note-editor', params: { noteId: current.id } });
  }

  // A handwritten note: the AI reads the handwriting and types it out, to check and keep.
  const typeWithAi = () => router.push({ pathname: '/handwriting-ai', params: { noteId: current.id } });

  async function togglePages() {
    await setShowNotePages(db, !showPages);
    setShowPages(!showPages);
  }

  const shownWriting = showPages ? pageWriting : [];
  const openPage = (page: string, title: string) =>
    router.push({ pathname: '/note-page', params: { noteId: current.id, page, title } });

  async function toggleFavorite() {
    await setNoteFavorite(db, current.id, current.favoritedAt === null);
    await load();
  }

  async function toggleStudyMark(mark: StudyMark, on: boolean) {
    await setStudyMark(db, [current.id], mark, on);
    await load();
  }

  function highlight(mode: 'highlight' | 'mark' = 'highlight') {
    stopReading();
    setHighlightMode(mode);
    setHighlighting(true);
  }

  /** A change made in the reader or the highlighter, by the student or by AI at their word. */
  async function saveText(next: Note, by: 'student' | 'ai' = 'student') {
    setNote(next);
    await changeWithUndo(db, { noteId: next.id, tabId: null }, by, () => updateNote(db, next.id, next));
  }

  /** Delete in the full-screen viewer, e.g. on the page a note was typed from. True once it is gone. */
  async function deleteImage(imageId: string): Promise<boolean> {
    const image = images.find((i) => i.id === imageId);
    if (!image) return false;
    const sure = await confirm(
      'Delete this image?',
      `"${image.name || 'Image'}" will be taken off this note for good. What's written in the note stays.`,
    );
    if (!sure) return false;
    try {
      await deleteImageFromNote(db, current.id, image);
    } catch {
      tell('Could not delete the image', 'Please try again.');
      return false;
    }
    removeFile(image.uri);
    await load();
    return true;
  }

  async function handleDelete() {
    const ok = await confirm(
      'Delete note?',
      `"${current.title}" will be moved to the recycle bin. You can restore it from there for ${TRASH_DAYS} days.`,
    );
    if (!ok) return;
    await deleteNote(db, current.id);
    router.back();
  }

  const openCards = () => router.push({ pathname: '/note-flashcards', params: { noteId: current.id } });
  const addTab = () => router.push({ pathname: '/note-tab', params: { noteId: current.id } });
  // A tab that was deleted (here or on another device) leaves the note showing.
  const openTab = tabs.find((t) => t.id === activeTab) ?? null;
  // The AI assistant from the reader's AI button: on a tab it starts on more of the same.
  const openAi = () =>
    router.push({ pathname: '/note-ai', params: openTab ? { noteId: current.id, tabId: openTab.id } : { noteId: current.id } });
  const shownTab = focus ? null : openTab;
  const editTab = (tab: NoteTab) => router.push({ pathname: '/note-tab', params: { noteId: current.id, tabId: tab.id } });
  /** "Copy path for AI" for the note or one of its tabs, or a section or mark in it. */
  const copyPath = (tab: NoteTab | null, place: { section?: string | null; mark?: string | null } = {}) =>
    // After the sheet it was picked in has closed: two sheets opening at once can fail on iOS.
    setTimeout(
      () =>
        setPathFor({
          path: { noteId: current.id, tabId: tab?.id ?? null, section: place.section ?? null, mark: place.mark ?? null },
          names: { folders: path.map((folder) => folder.name), note: current.title, tab: tab?.title ?? null },
        }),
      Platform.OS === 'ios' ? 350 : 0,
    );
  async function deleteTab(tab: NoteTab) {
    if (await askToDeleteTab(db, tab)) await load();
  }
  // A section of this note, gone to in its own text (from a tab too). The standard view's focus
  // mode can't go to one, so it is left.
  const goToSection = (section: string) => {
    if (!textbook) {
      // The standard view goes to a heading of a plain note's text, or a mark named like it.
      const places = [...(cornell ? [] : noteSections(plainBody).map((s) => s.heading ?? '')), ...viewMarks.map((m) => m.label)];
      if (pickName(places, section) === 'none') {
        toast(`This note has no part called "${section}"`);
        return;
      }
      setFocus(false);
    }
    setActiveTab(null);
    jumps.current += 1;
    setJumpTo({ section, mark: null, key: jumps.current });
  };
  // A link in the note's text or a tab's (components/ui/note-links.tsx): the note it names opens, at
  // the section it names; one of this note's sections ("[[#Causes]]") is gone to here. A note that
  // isn't there is left to the /note-link screen, which says so and offers to write it.
  const openLink = async (link: NoteLink) => {
    if (!link.note) {
      if (link.section) goToSection(link.section);
      return;
    }
    const found = await findLinkedNote(db, link.target, current.id).catch(() => null);
    if (found?.note.id === current.id) {
      if (found.section) goToSection(found.section);
    } else if (found) {
      router.push({ pathname: '/note/[id]', params: { id: found.note.id, ...(found.section ? { section: found.section } : {}) } });
    } else {
      openNoteLink(link, current.id);
    }
  };
  const links = { open: (link: NoteLink) => void openLink(link) };
  // After a Q&A tab's last question: a new blank question in the tab editor, or the AI assistant.
  const addQuestions = (tab: NoteTab, how: 'own' | 'ai') =>
    router.push({
      pathname: how === 'ai' ? '/note-ai' : '/note-tab',
      params: { noteId: current.id, tabId: tab.id, ...(how === 'own' ? { add: '1' } : { only: 'questions' }) },
    });
  const makeTabCards = (tab: NoteTab) => router.push({ pathname: '/note-cards', params: { noteId: current.id, tabId: tab.id } });
  // A Quiz tab: a new question at the end, in the tab's editor.
  const addQuizQuestion = (tab: NoteTab) => router.push({ pathname: '/note-tab', params: { noteId: current.id, tabId: tab.id, add: '1' } });
  // Make question on selected text: into the note's Quiz tab (a new one if it has none), to check
  // and save there. With several Quiz tabs, the student picks one.
  const quizTabs = tabs.filter((t) => t.kind === 'quiz');
  const openQuestion = (question: QuizQuestion, tab: NoteTab | null) =>
    router.push({
      pathname: '/note-tab',
      params: { noteId: current.id, ...(tab ? { tabId: tab.id } : { kind: 'quiz' }), question: JSON.stringify(question) },
    });
  function makeQuestion(question: QuizQuestion) {
    if (quizTabs.length > 1) setNewQuestion(question);
    else if (quizTabs.length === 1) openQuestion(question, quizTabs[0]);
    else if (tabs.length < MAX_TABS_PER_NOTE) openQuestion(question, null);
    else tell('No room for a Quiz tab', `This note has ${MAX_TABS_PER_NOTE} tabs already. Delete one to add a Quiz tab.`);
  }

  // A highlight or edit made in a tab shown in the textbook reader: saved to the tab.
  async function saveTab(tab: NoteTab, next: Note, by: 'student' | 'ai' = 'student') {
    const body = tabBodyFromTextbook(tab, next.body);
    if (body === null) return;
    await saveTabBody(tab, body, by);
  }

  async function saveTabBody(tab: NoteTab, body: string, by: 'student' | 'ai' = 'student') {
    if (body === tab.body) return;
    setTabs((all) => all.map((t) => (t.id === tab.id ? { ...t, body } : t)));
    await changeWithUndo(db, { noteId: current.id, tabId: tab.id }, by, () => updateNoteTab(db, tab.id, { body }));
  }

  /** A checklist item's box tapped in the note's text (standard view or focus mode): ticked, and saved. */
  function tickCheck(index: number, within: string) {
    const next = toggleNoteCheck(current, index, within);
    if (next) void saveText(next);
  }

  /** A checklist item's box tapped in a tab shown on its own: ticked in the tab's text, and saved. */
  function tickTabCheck(tab: NoteTab, index: number, within: string) {
    const body = toggleCheckInText(tab.body, index, within);
    if (body !== null) void saveTabBody(tab, body);
  }

  // Ask AI about selected text. The tab it is in may have been deleted while the AI worked.
  const askingTab = tabs.find((t) => t.id === asking?.tabId) ?? null;
  const askingHere = asking !== null && (asking.tabId === null || askingTab !== null) ? asking : null;
  const shownJobs = asking ? [] : aiJobs.filter((j) => j.kind === 'write' || j.tabId === null || tabs.some((t) => t.id === j.tabId));
  function openJob(job: NoteAiJob) {
    if (job.kind === 'ask') {
      // Over the text it is about, where its answer goes.
      setActiveTab(job.tabId);
      setAsking({ tabId: job.tabId, selection: job.selection, jobId: job.id });
    } else {
      router.push({ pathname: '/note-ai', params: { noteId: current.id, ...(job.tabId ? { tabId: job.tabId } : {}) } });
    }
  }
  // The text on the screen: in focus mode the standard view has the note's only, the reader the tab's too.
  const editTarget: EditTarget = { noteId: current.id, tabId: (textbook ? openTab : shownTab)?.id ?? null };
  // The tab on the screen, which "Copy path for AI" in the ⋮ menu is for.
  const pathTab = textbook ? openTab : shownTab;
  async function undoOrRedo(way: 'undo' | 'redo') {
    const result = await stepEdit(db, editTarget, way);
    await load();
    if (result === 'changed') {
      tell(`Can't ${way} this`, `The text was changed somewhere else since, so it was left as it is. Nothing was ${way === 'undo' ? 'undone' : 'redone'}.`);
    }
  }
  const aiBar = <NoteAiBar jobs={shownJobs} target={editTarget} onOpenJob={openJob} onStep={(way) => void undoOrRedo(way)} />;

  const tabBar =
    tabs.length > 0 && !focus ? (
      <NoteTabBar
        tabs={tabs}
        active={shownTab?.id ?? null}
        onSelect={(tabId) => {
          setActiveTab(tabId);
          setJumpTo(null);
        }}
        onMenu={setTabMenu}
        onAdd={addTab}
      />
    ) : null;

  const steps =
    previous || next ? (
      <NoteSteps previous={previous} next={next} position={position} total={siblings.length} inFocus={focus && !isEmpty} />
    ) : null;

  const menu = (
    <>
    <SelectionAiSheet
      note={readerNote(current, askingTab)}
      tabId={asking?.tabId ?? null}
      selection={askingHere?.selection ?? null}
      jobId={asking?.jobId ?? null}
      onClose={() => setAsking(null)}
      onChange={(next) => void (askingTab ? saveTab(askingTab, next, 'ai') : saveText(next, 'ai'))}
    />
    <ActionSheet
      visible={tabMenu !== null}
      title={tabMenu?.title ?? ''}
      subtitle={`Tab · ${current.title || 'Untitled'}`}
      onClose={() => setTabMenu(null)}
      actions={
        tabMenu
          ? [
              { icon: 'create-outline', label: 'Edit tab', tint: 'primary', onPress: () => editTab(tabMenu) },
              // Where the tab is, for an AI app to read or change it (lib/note-path.ts).
              { icon: 'link-outline', label: 'Copy path for AI', tint: 'calm', onPress: () => copyPath(tabMenu) },
              {
                icon: 'trash-outline',
                label: 'Delete tab',
                tone: 'danger',
                // After this sheet has closed: a pop-up opening at once can fail on iOS.
                onPress: () => setTimeout(() => void deleteTab(tabMenu), Platform.OS === 'ios' ? 350 : 0),
              },
            ]
          : []
      }
    />
    <ActionSheet
      visible={newQuestion !== null}
      title="Add the question to"
      onClose={() => setNewQuestion(null)}
      actions={[
        ...quizTabs.map((tab) => ({
          icon: 'checkbox-outline' as const,
          label: tab.title,
          tint: 'primary' as const,
          onPress: () => newQuestion && openQuestion(newQuestion, tab),
        })),
        ...(tabs.length < MAX_TABS_PER_NOTE
          ? [{ icon: 'add' as const, label: 'A new Quiz tab', onPress: () => newQuestion && openQuestion(newQuestion, null) }]
          : []),
      ]}
    />
    <ActionSheet
      visible={aiMenuOpen}
      title="AI tools"
      subtitle={current.title}
      onClose={() => setAiMenuOpen(false)}
      actions={[
        {
          icon: 'chatbubbles-outline',
          label: 'Ask about this note',
          tint: 'calm',
          onPress: () => router.push({ pathname: '/assistant/[id]', params: { id: 'new', noteId: current.id } }),
        },
        { icon: 'reader-outline', label: 'Summarize', tint: 'primary', onPress: () => router.push({ pathname: '/summarize', params: { noteId: current.id } }) },
        { icon: 'help-circle-outline', label: 'Make a quiz', tint: 'warning', onPress: () => router.push({ pathname: '/quiz-new', params: { noteId: current.id } }) },
        {
          icon: 'color-wand-outline',
          label: 'Improve, or add key points and Q&A',
          tint: 'cta',
          onPress: () => router.push({ pathname: '/note-ai', params: { noteId: current.id } }),
        },
      ]}
    />
    <ActionSheet
      visible={menuOpen}
      title={current.title}
      subtitle={handwritten ? 'Handwritten note' : cornell ? 'Cornell note' : 'Note'}
      onClose={() => setMenuOpen(false)}
      actions={(
        [
          // Study
          ...(handwritten
            ? isEmpty
              ? []
              : [{ icon: 'sparkles-outline' as const, label: 'Type it with AI', tint: 'primary' as const, onPress: typeWithAi }]
            : [
                ...(isEmpty
                  ? []
                  : [
                      {
                        icon: 'sparkles-outline' as const,
                        label: 'AI tools',
                        tint: 'primary' as const,
                        // After this sheet has closed: two sheets opening at once can fail on iOS.
                        onPress: () => setTimeout(() => setAiMenuOpen(true), Platform.OS === 'ios' ? 350 : 0),
                      },
                    ]),
                {
                  icon: 'copy-outline' as const,
                  label: 'Make flashcards',
                  tint: 'cta' as const,
                  badge: suggested > 0 ? `${suggested} found` : undefined,
                  onPress: () => router.push({ pathname: '/note-cards', params: { noteId: current.id } }),
                },
              ]),
          ...(cardCount > 0
            ? [{ icon: 'layers-outline' as const, label: 'See flashcards', tint: 'primary' as const, badge: cardCount, onPress: openCards }]
            : []),
        ] as SheetAction[]
      )
        .concat(
          // This note
          [
            {
              icon: Platform.OS === 'ios' ? ('share-outline' as const) : ('share-social-outline' as const),
              label: 'Share or export',
              tint: 'primary' as const,
              // After this sheet has closed: two sheets opening at once can fail on iOS.
              onPress: () => setTimeout(() => setShareOpen(true), Platform.OS === 'ios' ? 350 : 0),
            },
            // Where the note (or the tab shown) is, for an AI app to read or change it. A handwritten
            // note's own writing is a drawing, so only its tabs.
            ...(!handwritten || pathTab
              ? [{ icon: 'link-outline' as const, label: 'Copy path for AI', tint: 'calm' as const, onPress: () => copyPath(pathTab) }]
              : []),
            ...(textbook
              ? [
                  {
                    icon: 'text-outline' as const,
                    label: 'Text size, theme and handwriting',
                    tint: 'primary' as const,
                    // After this sheet has closed, so the reader's panel isn't under it.
                    onPress: () => setTimeout(() => setOpenSettings((n) => n + 1), Platform.OS === 'ios' ? 350 : 0),
                  },
                ]
              : []),
            current.favoritedAt
              ? { icon: 'star', label: 'Remove from favourites', tint: 'warning', onPress: toggleFavorite }
              : { icon: 'star-outline', label: 'Add to favourites', tint: 'warning', onPress: toggleFavorite },
            {
              icon: 'color-palette-outline' as const,
              label: 'Mark as…',
              tint: 'cta' as const,
              badge: current.studyMarks.length > 0 ? current.studyMarks.length : undefined,
              // After this sheet has closed: two sheets opening at once can fail on iOS.
              onPress: () => setTimeout(() => setMarking(true), Platform.OS === 'ios' ? 350 : 0),
            },
            {
              icon: 'alarm-outline' as const,
              label: 'Remind me to revise it',
              tint: 'cta' as const,
              onPress: () =>
                router.push({
                  pathname: '/calendar/reminder',
                  params: { linkKind: 'note', linkId: current.id, linkTitle: current.title || 'Untitled' },
                }),
            },
            ...(cornell && !textbook
              ? [
                  {
                    icon: 'pencil-outline' as const,
                    label: handwriting ? 'Use normal font' : 'Use handwritten font',
                    onPress: toggleHandwriting,
                  },
                ]
              : []),
            ...(!handwritten && pageWriting.length > 0
              ? [
                  {
                    icon: showPages ? ('eye-off-outline' as const) : ('eye-outline' as const),
                    label: showPages ? 'Hide my handwriting' : 'Show my handwriting',
                    onPress: togglePages,
                  },
                ]
              : []),
            // Places to come back to from the mark rail. The reader marks selected text, sections from its contents.
            ...(!handwritten && !isEmpty && !textbook && !shownTab
              ? [{ icon: 'bookmark-outline' as const, label: 'Mark places', tint: 'primary' as const, onPress: () => highlight('mark') }]
              : []),
            ...(tabs.length === 0
              ? [{ icon: 'albums-outline' as const, label: 'Add a tab (Key points, Q&A, Quiz…)', tint: 'calm' as const, onPress: addTab }]
              : []),
            { icon: 'information-circle-outline', label: 'Details', onPress: () => setDetailsOpen(true) },
            { icon: 'create-outline', label: 'Edit note', onPress: edit },
          ].map((action, i) => (i === 0 ? { ...action, divider: true } : action)) as SheetAction[],
        )
        .concat([
          // With a tab open, so "Delete note" isn't taken for it.
          ...(shownTab
            ? [{ icon: 'trash-outline' as const, label: 'Delete this tab', tone: 'danger' as const, onPress: () => void deleteTab(shownTab) }]
            : []),
          { icon: 'trash-outline', label: shownTab ? 'Delete the whole note' : 'Delete note', tone: 'danger', onPress: handleDelete },
        ])}
    />
    <StudyMarkSheet
      visible={marking}
      subtitle={current.title}
      marks={current.studyMarks}
      onToggle={(mark, on) => void toggleStudyMark(mark, on)}
      onClose={() => setMarking(false)}
    />
    <DetailsSheet
      visible={detailsOpen}
      title={current.title}
      details={[
        { label: 'Folder', value: path.map((folder) => folder.name).join(' › ') || 'Notes' },
        { label: 'Type', value: handwritten ? 'Handwritten' : cornell ? 'Cornell' : 'Plain' },
        // Notes have always recorded the AI app, so without one the student wrote it.
        ...historyDetails({ ...current, createdBy: current.createdBy ?? 'You' }),
        { label: 'Files', value: images.length + files.length > 0 ? String(images.length + files.length) : null },
      ]}
      item={{ kind: 'note', id: current.id }}
      onClose={() => setDetailsOpen(false)}
    />
    <AiPathSheet target={pathFor} onClose={() => setPathFor(null)} />
    {shareOpen ? (
      <ShareSheet
        visible
        target={{ kind: 'note', noteId: current.id, title: current.title, handwriting: showPages }}
        onClose={() => setShareOpen(false)}
      />
    ) : null}
    </>
  );

  // The header's buttons, all the same height and centred in one row: first how to read the note
  // (Textbook, Read aloud, study sounds), then the note itself (its flashcards, Share, ⋮).
  //
  // Share goes in the header where everything fits: the back button and the header's edges (80dp),
  // then, in design sizes (see scaled), Textbook with its margin (123), Read aloud (48), sounds
  // with its timer running (103), the flashcards and their count (70), Share and ⋮ (48 each).
  // Where it doesn't fit, Share is first in the ⋮ menu instead.
  const textButtons = !(isEmpty || handwritten);
  const shareInHeader = 80 + scaled((textButtons ? 123 + 48 : 0) + 103 + (cardCount > 0 ? 70 : 0) + 48 * 2) <= windowWidth;

  const header = (
    <Stack.Screen
      options={{
        title: '',
        headerShown: true,
        headerRight: () => (
          <View className="flex-row items-center">
            {textButtons ? (
              <TextbookSwitch on={view === 'textbook'} onPress={() => void chooseView(view === 'textbook' ? 'standard' : 'textbook')} />
            ) : null}
            {textButtons ? <ReadAloudButton speaking={readAloud.open} onPress={readAloud.toggle} /> : null}
            <FocusSoundButton />
            {cardCount > 0 ? <NoteCardsButton count={cardCount} onPress={openCards} /> : null}
            {shareInHeader ? (
              <IconButton
                icon={Platform.OS === 'ios' ? 'share-outline' : 'share-social-outline'}
                label="Share or export this note"
                onPress={() => setShareOpen(true)}
              />
            ) : null}
            <IconButton icon="ellipsis-vertical" label="More options" onPress={() => setMenuOpen(true)} />
          </View>
        ),
      }}
    />
  );

  // What the note is marked as, down the left edge of the page like on its card in the list.
  const edge = <StudyMarkEdge marks={current.studyMarks} named />;

  if (highlighting) {
    return (
      <>
        <Stack.Screen options={{ headerShown: false }} />
        <NoteHighlighter note={current} startMode={highlightMode} onChange={(next) => void saveText(next)} onDone={stopHighlighting} />
      </>
    );
  }

  // A tab of the note: Key points, Questions & answers, a Quiz or another page. In the textbook view
  // it opens in the reader too (below), questions as exercises with their answers folded; a Quiz is
  // always its own page, to answer.
  if (shownTab && (!textbook || shownTab.kind === 'quiz')) {
    return (
      <View className="flex-1 bg-page">
        {header}
        {tabBar}
        {aiBar}
        <NoteLinksProvider links={links}>
        <NoteChecksProvider toggle={(index, within) => tickTabCheck(shownTab, index, within)}>
          <NoteTabView
            tab={shownTab}
            bottomInset={insets.bottom}
            onEdit={() => editTab(shownTab)}
            onMakeCards={() => makeTabCards(shownTab)}
            onOpenQuestions={() => addQuestions(shownTab, 'ai')}
            onAddQuestion={() => addQuizQuestion(shownTab)}
          />
        </NoteChecksProvider>
        </NoteLinksProvider>
        {edge}
        {menu}
      </View>
    );
  }

  // The textbook view: the reader has its own contents, reading settings, focus mode and previous / next.
  // Focus mode hides the app's header and the status bar, and the reader its side columns.
  if (textbook) {
    return (
      <View className="flex-1 bg-page" style={focus ? { paddingTop: insets.top } : undefined}>
        {focus ? (
          <>
            <Stack.Screen options={{ headerShown: false }} />
            <StatusBar hidden />
          </>
        ) : (
          header
        )}
        {tabBar}
        {aiBar}
        {openTab && !focus ? (
          <NoteTabActions
            tab={openTab}
            onMakeCards={() => makeTabCards(openTab)}
            onOpenQuestions={() => addQuestions(openTab, 'ai')}
          />
        ) : null}
        <TextbookNote
          focus={focus}
          onFocusChange={setFocus}
          note={current}
          tab={openTab}
          path={path}
          tags={tags}
          images={images}
          extraImageIds={openTab ? [] : otherImages.map((i) => i.id)}
          previous={openTab ? null : previous}
          next={openTab ? null : next}
          onNavigate={openSibling}
          onUseStandard={() => void chooseView('standard')}
          handwriting={pageWriting}
          showHandwriting={showPages}
          onHighlight={(next) => void (openTab ? saveTab(openTab, next) : saveText(next))}
          openSettings={openSettings}
          onOpenAi={openAi}
          onAddQuestions={(how) => openTab && addQuestions(openTab, how)}
          onMakeQuestion={makeQuestion}
          onAskAi={(selection) => setAsking({ tabId: openTab?.id ?? null, selection, jobId: null })}
          onDeleteImage={deleteImage}
          onCopyPath={(place) => copyPath(openTab, place)}
          onOpenNote={links.open}
          jumpTo={jumpTo}
        />
        {readAloud.open || (files.length > 0 && !focus) ? (
          <View className="gap-3 border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
            <ReadAloudPlayer readAloud={readAloud} />
            {files.length > 0 && !focus ? (
              <View className="w-full max-w-3xl self-center">
                <AttachmentList items={files.map((a) => ({ ...a, key: a.id }))} />
              </View>
            ) : null}
          </View>
        ) : null}
        {focus ? null : edge}
        {menu}
      </View>
    );
  }

  if (focus && !isEmpty && !handwritten) {
    return (
      <>
        <Stack.Screen options={{ headerShown: false }} />
        <StatusBar hidden />
        <NoteLookProvider look={look}>
          <NoteImagesProvider images={images} sync={imageSync} onDelete={deleteImage}>
          <NoteLinksProvider links={links}>
          <NoteChecksProvider toggle={tickCheck}>
            <FocusReader
              note={current}
              onExit={exitFocus}
              readAloud={readAloud}
              footer={steps}
              after={
                <>
                  <HandwritingList entries={shownWriting} onOpen={openPage} />
                  {otherImages.length > 0 ? <NoteImages images={otherImages} /> : null}
                </>
              }
            />
          </NoteChecksProvider>
          </NoteLinksProvider>
          </NoteImagesProvider>
        </NoteLookProvider>
      </>
    );
  }

  return (
    <View className="flex-1 bg-page">
      {header}
      {tabBar}
      {aiBar}

      <NoteLookProvider look={look}>
      <NoteImagesProvider images={images} sync={imageSync} onDelete={deleteImage}>
      <NoteMarksProvider places={markRail.places}>
      <NoteLinksProvider links={links}>
      <NoteChecksProvider toggle={tickCheck}>
      <View className="flex-1">
      <ScrollView
        ref={scroll}
        {...markRail.scrollProps}
        contentContainerClassName={`w-full max-w-3xl self-center gap-4 pb-8 pt-2 ${viewMarks.length > 0 ? 'pl-5 pr-9' : 'px-5'}`}
      >
        <View className="gap-1">
          <FolderTrail path={path} />
          {handwritten ? (
            <ArticleHeader title={current.title} body="" />
          ) : !cornell ? (
            <ArticleHeader title={current.title} body={plainBody} />
          ) : isEmpty ? (
            <NoteTitle title={current.title} />
          ) : null}
          {cornell || handwritten || current.createdBy ? (
            <View className="mt-1 flex-row gap-2">
              {cornell || handwritten ? (
                <View className="rounded-full bg-calm-soft px-2.5 py-0.5">
                  <Text className="text-xs font-bold text-calm">{cornell ? 'Cornell notes' : 'Handwritten'}</Text>
                </View>
              ) : null}
              {current.createdBy ? <AiBadge by={current.createdBy} /> : null}
            </View>
          ) : null}
          <StudyMarkChips marks={current.studyMarks} onPress={() => setMarking(true)} />
          {tags.length > 0 ? (
            <View className="mt-2 flex-row flex-wrap gap-2">
              {tags.map((tag) => (
                <TagChip
                  key={tag.id}
                  tag={tag}
                  size="md"
                  onPress={() => router.push({ pathname: '/tag/[id]', params: { id: tag.id } })}
                />
              ))}
            </View>
          ) : null}
        </View>

        {isEmpty ? (
          <Pressable onPress={edit} accessibilityRole="button" className="rounded-2xl border border-dashed border-line bg-surface p-5">
            <Text className="text-center text-base text-muted">
              {isGoodToKnow(current)
                ? 'Key points from each note in this folder will collect here. Ask your AI app: "Add good to know for these notes". You can also write your own.'
                : 'This note is empty. Tap to start writing.'}
            </Text>
          </Pressable>
        ) : sheets ? (
          <HandwrittenPage sheets={sheets} title={current.title} />
        ) : cornell ? (
          <>
            <View {...markRail.rootProps}>
              <CornellPaper note={current} />
            </View>
            <HandwritingList entries={shownWriting} onOpen={openPage} />
          </>
        ) : (
          <View {...markRail.rootProps}>
            <ArticleNote
              body={plainBody}
              onJump={(y) => scroll.current?.scrollTo({ y: Math.max(0, markRail.rootY() + y - 8), animated: true })}
              jumpTo={jumpTo?.section ? { section: jumpTo.section, key: jumpTo.key } : null}
              writtenPages={writtenPages}
              onOpenPage={openPage}
              handwriting={shownWriting}
            />
          </View>
        )}

        {otherImages.length > 0 ? (
          <View className="gap-2">
            <Text className="px-1 text-sm font-bold uppercase tracking-wider text-muted">
              {otherImages.length === 1 ? 'Image' : 'Images'}
            </Text>
            <NoteImages images={otherImages} />
          </View>
        ) : null}
        {files.length > 0 ? (
          <View className="gap-2">
            <Text className="px-1 text-sm font-bold uppercase tracking-wider text-muted">Attachments</Text>
            <AttachmentList items={files.map((a) => ({ ...a, key: a.id }))} />
          </View>
        ) : null}
      </ScrollView>
      {!isEmpty && !sheets ? (
        <MarkRail
          marks={viewMarks}
          active={markRail.active}
          onStep={markRail.step}
          onJump={markRail.jump}
          onMenu={({ index, label }) => markRail.places.open(index, label)}
        />
      ) : null}
      {sheets ? null : (
        <GoToMark jumpTo={jumpTo} marks={viewMarks} body={cornell ? null : plainBody} goTo={markRail.goTo} />
      )}
      </View>
      </NoteChecksProvider>
      </NoteLinksProvider>
      </NoteMarksProvider>
      </NoteImagesProvider>
      </NoteLookProvider>
      <MarkMenu
        note={current}
        mark={markRail.menu}
        onClose={markRail.closeMenu}
        onChange={(next) => void saveText(next)}
        onCopyPath={(mark) => copyPath(null, { mark: mark.label })}
      />

      <View className="gap-3 border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <ReadAloudPlayer readAloud={readAloud} />
        <View className="w-full max-w-3xl flex-row items-center gap-2 self-center">
          {handwritten ? (
            <Button label="Edit" icon="brush-outline" variant="secondary" onPress={edit} />
          ) : (
            <Button label="Focus" icon="book-outline" variant="secondary" disabled={isEmpty} onPress={() => setFocus(true)} />
          )}
          {isEmpty ? null : handwritten ? (
            <IconButton icon="sparkles-outline" label="Type it with AI" onPress={typeWithAi} />
          ) : (
            <IconButton icon="color-wand-outline" label="Highlight words" onPress={() => highlight()} />
          )}
          {steps ? <View className="flex-1">{steps}</View> : null}
        </View>
      </View>

      {edge}
      {menu}
    </View>
  );
}

/**
 * Previous / Next for notes in the same folder (or both at the top level). Replaces this screen rather than
 * stacking a new one, so Back still returns to the folder.
 */
function NoteSteps({
  previous,
  next,
  position,
  total,
  inFocus,
}: {
  previous: Note | null;
  next: Note | null;
  position: number;
  total: number;
  inFocus: boolean;
}) {
  const colors = useColors();
  const open = (note: Note) =>
    router.replace({ pathname: '/note/[id]', params: inFocus ? { id: note.id, focus: '1' } : { id: note.id } });
  return (
    <View className="w-full max-w-3xl flex-row items-center gap-2 self-center">
      <Pressable
        onPress={previous ? () => open(previous) : undefined}
        disabled={!previous}
        accessibilityRole="button"
        accessibilityLabel={previous ? `Previous note: ${previous.title}` : 'No previous note'}
        accessibilityState={{ disabled: !previous }}
        className={`min-h-11 flex-1 flex-row items-center gap-1 rounded-xl px-2 active:bg-surface ${previous ? '' : 'opacity-30'}`}
      >
        <Icon name="chevron-back" size={22} color={colors.primary} />
        <View className="flex-1">
          <Text className="text-xs font-bold uppercase tracking-wider text-muted">Previous</Text>
          <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
            {previous?.title ?? '—'}
          </Text>
        </View>
      </Pressable>
      <Text className="text-xs font-semibold text-muted">
        {position + 1} / {total}
      </Text>
      <Pressable
        onPress={next ? () => open(next) : undefined}
        disabled={!next}
        accessibilityRole="button"
        accessibilityLabel={next ? `Next note: ${next.title}` : 'No next note'}
        accessibilityState={{ disabled: !next }}
        className={`min-h-11 flex-1 flex-row items-center gap-1 rounded-xl px-2 active:bg-surface ${next ? '' : 'opacity-30'}`}
      >
        <View className="flex-1 items-end">
          <Text className="text-xs font-bold uppercase tracking-wider text-muted">Next</Text>
          <Text className="text-right text-sm font-semibold text-ink" numberOfLines={1}>
            {next?.title ?? '—'}
          </Text>
        </View>
        <Icon name="chevron-forward" size={22} color={colors.primary} />
      </Pressable>
    </View>
  );
}

/** The header's switch between the standard view and the textbook view of this note. */
function TextbookSwitch({ on, onPress }: { on: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="switch"
      aria-checked={on}
      accessibilityLabel="Textbook view"
      accessibilityHint={on ? 'Shows the note in the standard view' : 'Shows the note like a textbook, with typeset maths'}
      className={`mr-2 h-9 flex-row items-center gap-1.5 rounded-full border px-3 ${
        on ? 'border-primary bg-primary' : 'border-line bg-card active:bg-surface'
      }`}
    >
      <Icon name={on ? 'school' : 'school-outline'} size={18} color={on ? colors.white : colors.muted} />
      <Text className={`text-sm font-bold ${on ? 'text-white' : 'text-muted'}`}>Textbook</Text>
    </Pressable>
  );
}

/** An empty Cornell note's title (a Cornell note with content has it on its sheet). */
function NoteTitle({ title }: { title: string }) {
  const colors = useColors();
  const font = useNoteFont();
  return (
    <View className="flex-row">
      <Text
        accessibilityRole="header"
        className="rounded-lg px-2 py-0.5 text-3xl font-extrabold"
        style={[{ backgroundColor: colors.highlight, color: colors.highlightInk }, font]}
      >
        {title}
      </Text>
    </View>
  );
}

/**
 * The header button to the flashcards made from this note, with how many there are beside the
 * icon (like the sounds button's timer), the same size and colour as the buttons around it.
 */
function NoteCardsButton({ count, onPress }: { count: number; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={`See the ${count === 1 ? 'flashcard' : `${count} flashcards`} made from this note`}
      className="h-12 flex-row items-center justify-center gap-1 rounded-full px-2.5 active:bg-surface"
    >
      <Icon name="albums-outline" size={26} color={colors.muted} />
      <Text className="text-base font-bold text-muted" style={{ fontVariant: ['tabular-nums'] }}>
        {count > 99 ? '99+' : count}
      </Text>
    </Pressable>
  );
}

type JumpTo = { section: string | null; mark: string | null; key: number };

/**
 * In the standard view, goes by the rail to the mark a path names, or to one named like a section
 * the text has no heading for ("[[#Causes]]" for a place marked "Causes"). ArticleNote goes to headings.
 */
function GoToMark({
  jumpTo,
  marks,
  body,
  goTo,
}: {
  jumpTo: JumpTo | null;
  marks: { index: number; label: string }[];
  /** A plain note's text, for its headings; null for Cornell notes. */
  body: string | null;
  goTo: (index: number) => void;
}) {
  const headings = useMemo(() => (body === null ? [] : noteSections(body).map((s) => s.heading ?? '')), [body]);
  const wentFor = useRef<number | null>(null);
  useEffect(() => {
    if (!jumpTo || wentFor.current === jumpTo.key || marks.length === 0) return;
    const name = jumpTo.mark ?? (jumpTo.section !== null && pickName(headings, jumpTo.section) === 'none' ? jumpTo.section : null);
    if (name === null) return;
    wentFor.current = jumpTo.key;
    const at = pickName(
      marks.map((m) => m.label),
      name,
    );
    if (typeof at === 'number') goTo(marks[at].index);
  }, [jumpTo, marks, headings, goTo]);
  return null;
}

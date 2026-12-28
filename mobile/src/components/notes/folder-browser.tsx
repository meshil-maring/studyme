import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { router, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type ScrollViewInstance,
} from 'react-native';

import { ImportsInProgress } from '@/components/handwriting-import/imports-banner';
import { FolderPicker } from '@/components/notes/folder-picker';
import { ShareSheet, type ShareTarget } from '@/components/notes/share-sheet';
import { StudyMarkEdge, StudyMarkNames, StudyMarkSheet } from '@/components/notes/study-marks';
import { ActionSheet } from '@/components/ui/action-sheet';
import { SelectBarButton, Tick } from '@/components/ui/select-mode';
import { DetailsSheet, historyDetails } from '@/components/ui/details-sheet';
import { FileIcon } from '@/components/ui/file-icon';
import { PasteBar } from '@/components/ui/paste-bar';
import { FormModal, type FormField } from '@/components/ui/form-modal';
import { Button, EmptyState, Icon, plural, scaled, subjectIcon, useColors, type IconName } from '@/components/ui';
import {
  countFolderContents,
  createFolder,
  deleteFolder,
  FolderMoveError,
  FolderNameTakenError,
  listFolders,
  moveFolders,
  renameFolder,
  setFolderFavorite,
} from '@/data/folders';
import { createNote, deleteNote, listFavorites, listNotes, moveNotes, renameNote, setNoteFavorite, setStudyMark } from '@/data/notes';
import { copyItems } from '@/data/copy';
import { TRASH_DAYS } from '@/data/trash';
import { VIEW_LAYOUTS, type ViewLayout } from '@/data/settings';
import type { FolderWithCounts, Note, StudyMark } from '@/data/types';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { useGrid } from '@/hooks/use-grid';
import { useNoteSections } from '@/hooks/use-note-sections';
import { useSortOrder } from '@/hooks/use-sort-order';
import { useViewLayout } from '@/hooks/use-view-layout';
import { confirm } from '@/lib/confirm';
import { tell } from '@/lib/dialogs';
import { setClip, useClip, type ClipMode } from '@/lib/clipboard';
import { GOOD_TO_KNOW_TITLE, isGoodToKnow, notePreview } from '@/lib/notes';
import { SORT_OPTIONS, sortFolders, sortLabel, sortNotes, type SortOrder } from '@/lib/sort';
import { STUDY_MARKS } from '@/lib/study-marks';
import { readImportFile, type NotesFile } from '@/lib/studyme-file';
import { importedMessage, importIntoFolder } from '@/services/note-import';
import { pickImportFile } from '@/services/note-share';
import { shareTokenFrom } from '@/services/shares-api';

/** A tile fills its cell, so the tiles in a row are the same height. */
const GRID_TILE = { flexGrow: 1 } as const;

const FOLDER_FIELDS: FormField[] = [
  { key: 'name', label: 'Name', placeholder: 'e.g. Class 10, Physics, Chapter 1 or Motion', required: true },
];

const NOTE_FIELDS: FormField[] = [{ key: 'name', label: 'Title', placeholder: 'Note title', required: true }];

const LINK_FIELDS: FormField[] = [{ key: 'link', label: 'Link', placeholder: 'Paste the link to a shared note', required: true, url: true }];

/** Runs after a sheet has closed: on iOS another sheet or the file picker can't open while one is closing. */
const afterSheet = (run: () => void) => setTimeout(run, Platform.OS === 'ios' ? 350 : 0);

/** "2 folders and 3 notes" */
function listWhat(folders: number, notes: number): string {
  return [folders > 0 ? plural(folders, 'folder') : null, notes > 0 ? plural(notes, 'note') : null]
    .filter(Boolean)
    .join(' and ');
}

/** A copy of the set with the id added, or taken out if it was there. */
function toggled(set: Set<string>, id: string): Set<string> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

type FormState =
  | { mode: 'closed' }
  | { mode: 'create' }
  | { mode: 'group' } // a new folder for the selected items
  | { mode: 'rename'; folder: FolderWithCounts }
  | { mode: 'renameNote'; note: Note }
  | { mode: 'importLink' }; // a shared note's link, to save a copy here

/** "2 folders · 5 notes", or "Empty". */
export function folderSummary(folder: { folderCount: number; noteCount: number }): string {
  const parts = [];
  if (folder.folderCount > 0) parts.push(plural(folder.folderCount, 'folder'));
  if (folder.noteCount > 0) parts.push(plural(folder.noteCount, 'note'));
  return parts.length > 0 ? parts.join(' · ') : 'Empty';
}

/** A folder's icon: the subject's icon if the name is a subject (Physics → atom), else a folder. */
export function FolderBadge({ name, size = 48 }: { name: string; size?: number }) {
  const colors = useColors();
  const icon = subjectIcon(name);
  return (
    <View
      className="items-center justify-center rounded-2xl bg-primary-soft"
      style={{ width: scaled(size), height: scaled(size) }}
    >
      <MaterialCommunityIcons
        name={icon === 'book-outline' ? 'folder-outline' : icon}
        size={scaled(size * 0.52)}
        color={colors.primary}
      />
    </View>
  );
}

/** In the Options sheet: an icon for each order and layout. */
const SORT_ICONS: Record<SortOrder<'notes'>, IconName> = {
  default: 'swap-vertical',
  name: 'text-outline',
  'name-desc': 'text-outline',
  newest: 'time-outline',
  oldest: 'time-outline',
  edited: 'create-outline',
};
const VIEW_ICONS: Record<ViewLayout, IconName> = { list: 'list', grid: 'grid-outline', compact: 'reorder-four-outline' };

/** What the chips at the top narrow the page to; null = everything. */
type Shown = 'folders' | 'files' | 'favorites' | null;

const EMPTY: Record<Exclude<Shown, null>, { icon: IconName; title: string; text: string }> = {
  folders: { icon: 'folder-open-outline', title: 'No folders here', text: 'Tap New at the top to make one.' },
  files: { icon: 'document-text-outline', title: 'No files here', text: 'Tap New at the top to write one.' },
  favorites: { icon: 'star-outline', title: 'No favourites yet', text: 'Tap the star on a folder or note to keep it here.' },
};

// The chips at the top that narrow the page: outlined until chosen, then filled.
const SHOW_CHIPS: { tab: Shown; icon: IconName; activeIcon: IconName; label: string }[] = [
  { tab: null, icon: 'apps-outline', activeIcon: 'apps', label: 'All' },
  { tab: 'folders', icon: 'folder-outline', activeIcon: 'folder', label: 'Folder' },
  { tab: 'files', icon: 'document-text-outline', activeIcon: 'document-text', label: 'Files' },
  { tab: 'favorites', icon: 'star-outline', activeIcon: 'star', label: 'Favourite' },
];

/**
 * What's inside one folder (or the top level, when folderId is null): its folders,
 * then its notes, under chips to show one kind. Used by the Notes tab and the folder screen.
 */
export function FolderBrowser({
  folderId,
  header,
  emptyText,
}: {
  folderId: string | null;
  header?: ReactNode;
  emptyText: string;
}) {
  const colors = useColors();
  const db = useSQLiteContext();
  const [hereFolders, setHereFolders] = useState<FolderWithCounts[] | null>(null); // null = loading
  const [hereNotes, setHereNotes] = useState<Note[]>([]);
  // At the top level, the starred folders and notes from every folder (null inside a folder).
  const [allFavorites, setAllFavorites] = useState<{ folders: FolderWithCounts[]; notes: Note[] } | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [form, setForm] = useState<FormState>({ mode: 'closed' });
  // The New folder / New note menu, opened from the New button at the top.
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<Shown>(null);
  // At the top level, favourites come from every folder; inside one, from that folder.
  const everyFavorite = shown === 'favorites' && folderId === null;
  const [detailsFor, setDetailsFor] = useState<{ folder: FolderWithCounts } | { note: Note } | null>(null);
  const clip = useClip();
  // The rest of the select-mode actions, behind "More".
  const [moreOpen, setMoreOpen] = useState(false);
  // Select, sort and view, behind the Options button.
  const [optionsOpen, setOptionsOpen] = useState(false);
  // Whether the top row has room for every chip's name (not on a narrow phone).
  const [rowWide, setRowWide] = useState(false);
  // Select mode: tick several folders and notes, then move, star or delete them together.
  const [selecting, setSelecting] = useState(false);
  const [pickedFolders, setPickedFolders] = useState<Set<string>>(new Set());
  const [pickedNotes, setPickedNotes] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
  // "Mark as" for the picked notes.
  const [marking, setMarking] = useState(false);
  // Sharing or exporting what is picked (components/notes/share-sheet.tsx).
  const [sharing, setSharing] = useState<ShareTarget | null>(null);
  // Notes from a file are being brought in.
  const [importing, setImporting] = useState(false);
  // Sections folded away by tapping their heading.
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [view, setView] = useViewLayout('notes');
  const { columns: cardColumns, pageWidth } = useGrid(view);
  // Icons are small, so one more fits in a row than with cards.
  const columns = cardColumns + 1;
  const [sort, setSort] = useSortOrder('notes');
  // Folders and notes under their own headings, or all in one list.
  const [sections, setSections] = useNoteSections();
  // Grid tiles sit side by side (the cells pad them apart); the other views are one under the other.
  const listClass = view === 'grid' ? '-m-1.5 flex-row flex-wrap' : view === 'compact' ? 'gap-1.5' : 'gap-2';
  const cell = view === 'grid' ? { width: `${100 / columns}%` as const, padding: 6 } : undefined;

  // Everything every tab needs is loaded together, so switching tabs is instant and each
  // tab's count is right.
  const refresh = useCallback(async () => {
    const [f, n, favorites] = await Promise.all([
      listFolders(db, folderId),
      listNotes(db, folderId),
      folderId === null ? listFavorites(db) : Promise.resolve(null),
    ]);
    setHereFolders(f);
    setHereNotes(n);
    setAllFavorites(favorites);
  }, [db, folderId]);

  // What the list is drawn from: this folder's contents, or every favourite.
  const folders = everyFavorite ? (allFavorites?.folders ?? null) : hereFolders;
  const notes = everyFavorite ? (allFavorites?.notes ?? []) : hereNotes;

  /** Shows one kind on the page, from the top. */
  function showTab(tab: Shown) {
    setShown(tab);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
  );
  useReloadAfterSync(refresh);

  function startSelecting(first?: { folderId?: string; noteId?: string }) {
    setPickedFolders(new Set(first?.folderId ? [first.folderId] : []));
    setPickedNotes(new Set(first?.noteId ? [first.noteId] : []));
    setSelecting(true);
  }

  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setPickedFolders(new Set());
    setPickedNotes(new Set());
  }, []);

  // Android's back button leaves select mode before it leaves the screen.
  useEffect(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      stopSelecting();
      return true;
    });
    return () => sub.remove();
  }, [selecting, stopSelecting]);

  async function deletePicked() {
    const folderList = (folders ?? []).filter((f) => pickedFolders.has(f.id));
    let insideFolders = 0;
    let insideNotes = 0;
    for (const folder of folderList) {
      const inside = await countFolderContents(db, folder.id);
      insideFolders += inside.folders;
      insideNotes += inside.notes;
    }
    const inside = listWhat(insideFolders, insideNotes);
    const ok = await confirm(
      'Delete selected?',
      `${listWhat(folderList.length, pickedNotes.size)} will be moved to the recycle bin` +
        (inside ? `, with everything inside (${inside}).` : '.') +
        ` You can restore ${folderList.length + pickedNotes.size === 1 ? 'it' : 'them'} from there for ${TRASH_DAYS} days.`,
    );
    if (!ok) return;
    for (const folder of folderList) await deleteFolder(db, folder.id);
    for (const id of pickedNotes) await deleteNote(db, id);
    stopSelecting();
    await refresh();
  }

  async function favoritePicked(favorite: boolean) {
    for (const id of pickedFolders) await setFolderFavorite(db, id, favorite);
    for (const id of pickedNotes) await setNoteFavorite(db, id, favorite);
    stopSelecting();
    await refresh();
  }

  /** The sheet stays open to set several marks; closing it leaves select mode. */
  async function markPicked(mark: StudyMark, on: boolean) {
    await setStudyMark(db, [...pickedNotes], mark, on);
    await refresh();
  }

  async function movePicked(target: string | null) {
    setMoving(false);
    try {
      await moveFolders(db, [...pickedFolders], target);
    } catch (error) {
      if (error instanceof FolderNameTakenError) {
        tell('Name already used', `${error.message} Rename one of them first.`);
        return;
      }
      if (error instanceof FolderMoveError) {
        tell("Can't move there", error.message);
        return;
      }
      throw error;
    }
    await moveNotes(db, [...pickedNotes], target);
    stopSelecting();
    await refresh();
  }

  /** Keeps the selected items to paste somewhere else. */
  function clipPicked(mode: ClipMode) {
    setClip({ type: 'notes', mode, folderIds: [...pickedFolders], noteIds: [...pickedNotes] });
    stopSelecting();
  }

  function detailsOfPicked() {
    const folder = (folders ?? []).find((f) => pickedFolders.has(f.id));
    const note = notes.find((n) => pickedNotes.has(n.id));
    if (folder) setDetailsFor({ folder });
    else if (note) setDetailsFor({ note });
  }

  /** Opens an AI screen about the one picked folder or note: the summarizer or the study assistant. */
  function aiOnPicked(screen: 'summarize' | 'assistant' | 'quiz') {
    const folder = (folders ?? []).find((f) => pickedFolders.has(f.id));
    const note = notes.find((n) => pickedNotes.has(n.id));
    const about = folder ? { folderId: folder.id } : note ? { noteId: note.id } : null;
    if (!about) return;
    setMoreOpen(false);
    stopSelecting();
    if (screen === 'summarize') router.push({ pathname: '/summarize', params: about });
    else if (screen === 'quiz') router.push({ pathname: '/quiz-new', params: about });
    else router.push({ pathname: '/assistant/[id]', params: { id: 'new', ...about } });
  }

  function quizOnPicked() {
    const noteIds = [...pickedNotes];
    setMoreOpen(false);
    stopSelecting();
    router.push({ pathname: '/quiz-new', params: { noteIds: noteIds.join(',') } });
  }

  function renamePicked() {
    const folder = (folders ?? []).find((f) => pickedFolders.has(f.id));
    const note = notes.find((n) => pickedNotes.has(n.id));
    if (folder) setForm({ mode: 'rename', folder });
    else if (note) setForm({ mode: 'renameNote', note });
  }

  /** Shares or exports what is picked: one note every way (a link too), else as a PDF or a StudyMe file. */
  function sharePicked() {
    const folder = (folders ?? []).find((f) => pickedFolders.has(f.id));
    const note = notes.find((n) => pickedNotes.has(n.id));
    const target: ShareTarget =
      pickedCount === 1 && note
        ? { kind: 'note', noteId: note.id, title: note.title }
        : {
            kind: 'items',
            pick: { folderIds: [...pickedFolders], noteIds: [...pickedNotes] },
            title: pickedCount === 1 && folder ? folder.name : listWhat(pickedFolders.size, pickedNotes.size),
          };
    afterSheet(() => setSharing(target));
  }

  /** Picks a StudyMe, Markdown or text file and brings its notes in here. */
  async function importFromFile() {
    let picked: { name: string; text: string } | null;
    try {
      picked = await pickImportFile();
    } catch (error) {
      tell("Couldn't open the file", error instanceof Error ? error.message : 'Try again.');
      return;
    }
    if (!picked) return;
    let file: NotesFile;
    try {
      file = readImportFile(picked.name, picked.text);
    } catch (error) {
      tell("Can't import this file", error instanceof Error ? error.message : 'Try another file.');
      return;
    }
    setImporting(true);
    try {
      const result = await importIntoFolder(db, file, folderId);
      showTab(null);
      await refresh();
      // One note: open it. More: say what came in.
      if (result.noteIds.length === 1 && result.folderIds.length === 0 && result.skippedFiles === 0) {
        router.push({ pathname: '/note/[id]', params: { id: result.noteIds[0] } });
      } else {
        tell('Notes imported', importedMessage(file, result), 'done');
      }
    } catch (error) {
      tell("Couldn't import the notes", error instanceof Error ? error.message : 'Try again.');
      await refresh();
    } finally {
      setImporting(false);
    }
  }

  async function paste() {
    if (clip?.type !== 'notes') return;
    try {
      if (clip.mode === 'copy') await copyItems(db, clip, folderId);
      else {
        await moveFolders(db, clip.folderIds, folderId);
        await moveNotes(db, clip.noteIds, folderId);
      }
    } catch (error) {
      if (error instanceof FolderNameTakenError) return tell('Name already used', `${error.message} Rename one of them first.`);
      if (error instanceof FolderMoveError) return tell("Can't paste there", error.message);
      throw error;
    }
    setClip(null);
    await refresh();
  }

  async function handleSave(values: Record<string, string>) {
    if (form.mode === 'importLink') {
      const token = shareTokenFrom(values.link ?? '');
      // Keep the form open so the link can be fixed.
      if (!token) return tell("That isn't a link to a note", 'Paste the whole link someone shared with you from StudyMeAI.');
      setForm({ mode: 'closed' });
      router.push({ pathname: '/shared/[token]', params: folderId ? { token, folderId } : { token } });
      return;
    }
    try {
      if (form.mode === 'create') await createFolder(db, { parentId: folderId, name: values.name });
      else if (form.mode === 'group') {
        // Group together: a new folder here, with the selected folders and notes moved into it.
        const newId = await createFolder(db, { parentId: folderId, name: values.name });
        await moveFolders(db, [...pickedFolders], newId);
        await moveNotes(db, [...pickedNotes], newId);
        stopSelecting();
      } else if (form.mode === 'rename') {
        await renameFolder(db, form.folder.id, values.name);
        stopSelecting();
      } else if (form.mode === 'renameNote') {
        await renameNote(db, form.note.id, values.name);
        stopSelecting();
      }
    } catch (error) {
      // Keep the form open so the name can be changed.
      if (!(error instanceof FolderNameTakenError)) throw error;
      tell('Name already used', error.message);
      return;
    }
    setForm({ mode: 'closed' });
    await refresh();
  }

  async function toggleFavorite(folder: FolderWithCounts) {
    await setFolderFavorite(db, folder.id, folder.favoritedAt === null);
    await refresh();
  }

  async function toggleNoteFavorite(note: Note) {
    await setNoteFavorite(db, note.id, note.favoritedAt === null);
    await refresh();
  }

  /** Makes the folder's empty "Good to know" note and opens it; an AI app fills it in later. */
  async function openNewGoodToKnow() {
    const id = await createNote(db, folderId, { title: GOOD_TO_KNOW_TITLE, style: 'plain' });
    await refresh();
    router.push({ pathname: '/note/[id]', params: { id } });
  }

  function newNote() {
    router.push({ pathname: '/note-editor', params: folderId ? { folderId } : {} });
  }

  // The folder's "Good to know" note gets its own card at the end, not a row with the others.
  const goodToKnow = notes.find(isGoodToKnow) ?? null;
  const onlyStarred = shown === 'favorites';
  const shownNotes =
    shown === 'folders'
      ? []
      : sortNotes(
          notes.filter((note) => (onlyStarred ? note.favoritedAt !== null : !isGoodToKnow(note))),
          sort,
        );
  const shownFolders =
    shown === 'files' ? [] : sortFolders((folders ?? []).filter((f) => !onlyStarred || f.favoritedAt !== null), sort);
  const loading = folders === null;
  const empty = !loading && shownFolders.length === 0 && shownNotes.length === 0 && (shown !== null || notes.length === 0);
  const selectable = shownFolders.length + shownNotes.length; // Good to know stays with its folder
  const pickedCount = pickedFolders.size + pickedNotes.size;
  const allPicked = pickedCount > 0 && pickedCount === selectable;
  const pickedAreFavorites =
    pickedCount > 0 &&
    shownFolders.every((f) => !pickedFolders.has(f.id) || f.favoritedAt !== null) &&
    shownNotes.every((n) => !pickedNotes.has(n.id) || n.favoritedAt !== null);

  const pickedMarks = STUDY_MARKS.map((m) => m.key).filter(
    (key) => pickedNotes.size > 0 && shownNotes.every((n) => !pickedNotes.has(n.id) || n.studyMarks.includes(key)),
  );

  // Everything shows while selecting, so "Select all" never ticks something out of sight.
  const foldersShown = selecting || !collapsed.has('folders');
  const notesShown = selecting || !collapsed.has('notes');

  const folderItems = (foldersShown || !sections ? shownFolders : []).map((folder) => {
    const picked = pickedFolders.has(folder.id);
    // The menu button sits beside the row's button, not inside it: on the web
    // a button inside a button is invalid HTML.
    return (
      <View key={folder.id} style={cell}>
        <View
          className={`rounded-2xl border ${view === 'grid' ? '' : 'flex-row items-center'} ${
            picked ? 'border-primary bg-primary-soft' : view === 'grid' ? 'border-line bg-card' : 'border-transparent bg-surface'
          }`}
          style={view === 'grid' ? GRID_TILE : undefined}
        >
          <Pressable
            onPress={() =>
              selecting
                ? setPickedFolders((set) => toggled(set, folder.id))
                : router.push({ pathname: '/folder/[id]', params: { id: folder.id } })
            }
            onLongPress={selecting ? undefined : () => startSelecting({ folderId: folder.id })}
            accessibilityRole={selecting ? 'checkbox' : 'button'}
            accessibilityState={selecting ? { checked: picked } : undefined}
            accessibilityLabel={`${folder.name}, ${folderSummary(folder)}`}
            className={`flex-1 rounded-2xl ${
              view === 'grid'
                ? 'items-center gap-1 px-1 py-3'
                : `flex-row items-center gap-3 pl-4 ${view === 'compact' ? 'py-1 pr-1' : 'p-3'}`
            } ${picked ? '' : 'active:bg-line'}`}
          >
            <View>
              <FileIcon kind="folder" size={view === 'grid' ? 96 : view === 'compact' ? 32 : 48} />
              {view === 'grid' && selecting && folder.favoritedAt ? <CornerStar /> : null}
            </View>
            <View className={view === 'grid' ? 'items-center self-stretch' : 'flex-1'}>
              <View className="flex-row items-center justify-center gap-1.5 self-stretch" style={view === 'grid' ? undefined : { justifyContent: 'flex-start' }}>
                {folder.favoritedAt && view !== 'grid' && selecting ? <FavoriteStar /> : null}
                <Text
                  className={`flex-shrink text-base font-medium text-ink ${view === 'grid' ? 'text-center' : ''}`}
                  numberOfLines={view === 'grid' ? 2 : 1}
                >
                  {folder.name}
                </Text>
              </View>
              {view === 'compact' ? null : (
                <Text className="text-sm text-muted">
                  {view === 'grid' ? plural(folder.folderCount + folder.noteCount, 'item') : folderSummary(folder)}
                </Text>
              )}
            </View>
            {selecting && view !== 'grid' ? <Tick picked={picked} /> : null}
          </Pressable>
          {selecting && view === 'grid' ? (
            <View pointerEvents="none" className="absolute right-0 top-0">
              <Tick picked={picked} />
            </View>
          ) : null}
          {selecting ? null : (
            <Pressable
              onPress={() => toggleFavorite(folder)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={
                folder.favoritedAt ? `Remove ${folder.name} from favourites` : `Add ${folder.name} to favourites`
              }
              className={`h-11 w-11 items-center justify-center rounded-full active:bg-card ${
                view === 'grid' ? 'absolute right-0.5 top-0.5' : 'mr-3'
              }`}
            >
              <Icon
                name={folder.favoritedAt ? 'star' : 'star-outline'}
                size={24}
                color={folder.favoritedAt ? colors.warning : colors.muted}
              />
            </Pressable>
          )}
        </View>
      </View>
    );
  });

  const noteItems = (notesShown || !sections ? shownNotes : []).map((note) => (
    <View key={note.id} style={cell}>
      <NoteRow
        view={view}
        note={note}
        picked={selecting ? pickedNotes.has(note.id) : undefined}
        onPress={selecting ? () => setPickedNotes((set) => toggled(set, note.id)) : undefined}
        onLongPress={selecting ? undefined : () => startSelecting({ noteId: note.id })}
        onToggleFavorite={() => toggleNoteFavorite(note)}
      />
    </View>
  ));

  // Good to know ends the notes. It isn't counted or selected: it stays with its folder.
  const showTips = !selecting && (shown === null || shown === 'files') && (shownNotes.length > 0 || goodToKnow !== null);
  const tips =
    showTips && (notesShown || !sections) ? (
      <View style={cell}>
        <GoodToKnowTile
          note={goodToKnow}
          topics={notes.filter((note) => !isGoodToKnow(note)).length}
          view={view}
          onCreate={openNewGoodToKnow}
        />
      </View>
    ) : null;

  function selectAllOrNone() {
    setPickedFolders(new Set(allPicked ? [] : shownFolders.map((f) => f.id)));
    setPickedNotes(new Set(allPicked ? [] : shownNotes.map((n) => n.id)));
  }

  return (
    <View className="flex-1">
      <ScrollView
        ref={scrollRef}
        contentContainerClassName={`w-full ${pageWidth} self-center gap-3 px-5 pb-10 pt-4 ${empty && shown === null ? 'grow' : ''}`}
      >
        {header}

        {selecting ? (
          <View className="flex-row items-center gap-2 rounded-2xl bg-primary-soft px-2 py-1.5">
            <Pressable
              onPress={stopSelecting}
              accessibilityRole="button"
              accessibilityLabel="Stop selecting"
              className="h-11 w-11 items-center justify-center rounded-full active:bg-card"
            >
              <Icon name="close" size={24} color={colors.ink} />
            </Pressable>
            <Text className="flex-1 text-base font-bold text-ink">
              {pickedCount === 0 ? 'Tap to select' : `${pickedCount} selected`}
            </Text>
            <Pressable onPress={selectAllOrNone} accessibilityRole="button" className="rounded-full px-3 py-2 active:bg-card">
              <Text className="text-base font-semibold text-primary">{allPicked ? 'Select none' : 'Select all'}</Text>
            </Pressable>
          </View>
        ) : null}

        {importing ? (
          <View accessibilityLiveRegion="polite" className="flex-row items-center gap-3 rounded-2xl bg-primary-soft px-4 py-3">
            <ActivityIndicator color={colors.primary} />
            <Text className="flex-1 text-base font-semibold text-ink">Importing notes…</Text>
          </View>
        ) : null}

        {/* Handwritten notes being imported (or ready to check), above New: at the top level all of
            them, inside a folder the ones that will be saved in it. */}
        {!selecting ? <ImportsInProgress folderId={folderId} /> : null}

        {clip?.type === 'notes' && !selecting ? (
          <PasteBar
            what={plural(clip.folderIds.length + clip.noteIds.length, 'item')}
            mode={clip.mode}
            onPaste={paste}
            onCancel={() => setClip(null)}
          />
        ) : null}

        {!selecting ? (
          // One row: what to show (All / Folder / Files / Favourite), then Options and New.
          <View
            className="flex-row items-center gap-2"
            onLayout={(e) => setRowWide(e.nativeEvent.layout.width >= 540)}
          >
            <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-1">
              {/* One joined switch, like a segmented control; the chosen part is filled. */}
              <View className="flex-row rounded-full bg-surface p-0.5">
                {SHOW_CHIPS.map(({ tab, icon, activeIcon, label }) => {
                  const on = shown === tab;
                  // On a narrow phone only the chosen part shows its name, so the row fits.
                  const named = on || rowWide;
                  return (
                    <Pressable
                      key={label}
                      onPress={() => showTab(tab)}
                      hitSlop={{ top: 6, bottom: 6 }}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      accessibilityLabel={`Show ${label.toLowerCase()}`}
                      className={`h-8 flex-row items-center justify-center gap-1.5 rounded-full ${
                        named ? 'px-3' : 'w-9'
                      } ${on ? 'bg-primary' : 'active:bg-line'}`}
                    >
                      <Icon name={on ? activeIcon : icon} size={16} color={on ? colors.white : colors.muted} />
                      {named ? (
                        <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-muted'}`}>{label}</Text>
                      ) : null}
                    </Pressable>
                  );
                })}
                {/* Not a filter: opens the recycle bin, with deleted folders and notes. */}
                <Pressable
                  onPress={() => router.push('/bin')}
                  hitSlop={{ top: 6, bottom: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel="Open the recycle bin"
                  className={`h-8 flex-row items-center justify-center gap-1.5 rounded-full ${
                    rowWide ? 'px-3' : 'w-9'
                  } active:bg-line`}
                >
                  <Icon name="trash-outline" size={16} color={colors.muted} />
                  {rowWide ? <Text className="text-sm font-semibold text-muted">Bin</Text> : null}
                </Pressable>
              </View>
            </ScrollView>
            {selectable > 0 ? (
              // Select, sort and view, all in one sheet. Its icon is the view in use.
              <Pressable
                onPress={() => setOptionsOpen(true)}
                hitSlop={{ top: 6, bottom: 6 }}
                accessibilityRole="button"
                accessibilityLabel="List options"
                className="h-9 flex-row items-center gap-1 rounded-full bg-surface px-3 active:bg-line"
              >
                <Icon name={VIEW_ICONS[view]} size={18} color={colors.muted} />
                {rowWide ? <Text className="ml-0.5 text-sm font-semibold text-muted">Options</Text> : null}
                <Icon name="chevron-down" size={14} color={colors.muted} />
              </Pressable>
            ) : null}
            {/* An empty folder has its own Create button in the middle of the screen. */}
            {empty && shown === null ? null : (
              <Pressable
                onPress={() => setCreating(true)}
                accessibilityRole="button"
                accessibilityLabel="Create"
                className="h-9 flex-row items-center gap-1 rounded-full bg-cta pl-2.5 pr-3.5 active:bg-cta-dark"
              >
                <Icon name="add" size={20} color={colors.white} />
                <Text className="text-sm font-bold text-white">New</Text>
              </Pressable>
            )}
          </View>
        ) : null}

        {sections ? (
          <>
            {shownFolders.length > 0 ? (
              <View className="gap-2">
                <SectionTitle
                  title="Folders"
                  count={shownFolders.length}
                  open={foldersShown}
                  onToggle={selecting ? undefined : () => setCollapsed((set) => toggled(set, 'folders'))}
                />
                <View className={listClass}>{folderItems}</View>
              </View>
            ) : null}
            {shownNotes.length > 0 || showTips ? (
              <View className="gap-2">
                <SectionTitle
                  title="Notes"
                  count={shownNotes.length}
                  open={notesShown}
                  onToggle={selecting ? undefined : () => setCollapsed((set) => toggled(set, 'notes'))}
                />
                <View className={listClass}>
                  {noteItems}
                  {tips}
                </View>
              </View>
            ) : null}
          </>
        ) : selectable > 0 || showTips ? (
          // One list, folders first.
          <View className={listClass}>
            {folderItems}
            {noteItems}
            {tips}
          </View>
        ) : null}

        {empty ? (
          shown === null ? (
            // Nothing in the folder at all: the way to start sits in the middle of the screen.
            <View className="flex-1 justify-center">
              <EmptyState
                icon="folder-open-outline"
                title="Nothing here yet"
                text={emptyText}
                action={
                  <Button label="Create" icon="add" variant="cta"
                    accessibilityLabel="Create"
                    onPress={() => setCreating(true)}
                    className="min-w-[200px]"
                  />
                }
              />
            </View>
          ) : (
            <EmptyState {...EMPTY[shown]} />
          )
        ) : null}

      </ScrollView>

      {selecting ? (
        <View className={`w-full ${pageWidth} flex-row gap-2 self-center border-t border-line bg-page px-5 py-3`}>
          <SelectBarButton
            icon="folder-open-outline"
            label="Group"
            accessibilityLabel="Put selected items in a new folder"
            disabled={pickedCount === 0}
            onPress={() => setForm({ mode: 'group' })}
          />
          <SelectBarButton icon="copy-outline" label="Copy" disabled={pickedCount === 0} onPress={() => clipPicked('copy')} />
          <SelectBarButton icon="trash-outline" label="Delete" danger disabled={pickedCount === 0} onPress={deletePicked} />
          <SelectBarButton icon="ellipsis-horizontal" label="More" disabled={pickedCount === 0} onPress={() => setMoreOpen(true)} />
        </View>
      ) : null}

      <ActionSheet
        visible={creating}
        title="Create"
        subtitle={folderId ? 'It goes in this folder' : undefined}
        onClose={() => setCreating(false)}
        actions={[
          {
            icon: 'folder-open-outline',
            label: 'New folder',
            tint: 'calm',
            onPress: () => {
              // So the new folder can be seen.
              stopSelecting();
              showTab(null);
              setForm({ mode: 'create' });
            },
          },
          { icon: 'create-outline', label: 'New note', tint: 'cta', onPress: newNote },
          {
            icon: 'sparkles-outline',
            label: 'Make a note with AI',
            tint: 'primary',
            divider: true,
            onPress: () => router.push({ pathname: '/ai-note', params: folderId ? { folderId } : {} }),
          },
          {
            icon: 'camera-outline',
            label: 'Import handwritten notes',
            tint: 'calm',
            heading: 'Import notes',
            onPress: () => router.push({ pathname: '/handwriting-import', params: folderId ? { folderId } : {} }),
          },
          {
            icon: 'download-outline',
            label: 'Import a file',
            tint: 'calm',
            onPress: () => afterSheet(() => void importFromFile()),
          },
          {
            icon: 'link-outline',
            label: 'Open a shared link',
            tint: 'calm',
            onPress: () => afterSheet(() => setForm({ mode: 'importLink' })),
          },
        ]}
      />

      <ActionSheet
        visible={optionsOpen}
        title="List options"
        onClose={() => setOptionsOpen(false)}
        actions={[
          { icon: 'checkmark-circle-outline', label: 'Select', tint: 'primary', onPress: () => startSelecting() },
          ...SORT_OPTIONS.notes.map((order, i) => ({
            icon: SORT_ICONS[order],
            label: sortLabel('notes', order),
            heading: i === 0 ? 'Sort by' : undefined,
            selected: order === sort,
            onPress: () => setSort(order),
          })),
          {
            icon: 'albums-outline',
            label: 'Separate folders and notes',
            checked: sections,
            divider: true,
            onPress: () => setSections(!sections),
          },
          ...VIEW_LAYOUTS.map((layout, i) => ({
            icon: VIEW_ICONS[layout],
            label: `${layout[0].toUpperCase()}${layout.slice(1)} view`,
            heading: i === 0 ? 'View' : undefined,
            selected: layout === view,
            onPress: () => setView(layout),
          })),
        ]}
      />

      <ActionSheet
        visible={moreOpen}
        title={`${pickedCount} selected`}
        onClose={() => setMoreOpen(false)}
        actions={[
          { icon: 'cut-outline', label: 'Cut', onPress: () => clipPicked('cut') },
          { icon: 'arrow-redo-outline', label: 'Move', tint: 'primary', onPress: () => setMoving(true) },
          {
            icon: Platform.OS === 'ios' ? 'share-outline' : 'share-social-outline',
            label: pickedCount === 1 && pickedNotes.size === 1 ? 'Share or export' : 'Export',
            tint: 'calm',
            onPress: sharePicked,
          },
          {
            icon: pickedAreFavorites ? 'star' : 'star-outline',
            label: pickedAreFavorites ? 'Unfavourite' : 'Favourite',
            tint: 'warning',
            onPress: () => favoritePicked(!pickedAreFavorites),
          },
          // Only notes are marked, not folders.
          ...(pickedNotes.size > 0 && pickedFolders.size === 0
            ? [
                {
                  icon: 'color-palette-outline' as const,
                  label: 'Mark as…',
                  tint: 'cta' as const,
                  onPress: () => afterSheet(() => setMarking(true)),
                },
              ]
            : []),
          // Rename and Details are about one thing.
          ...(pickedCount === 1
            ? [
                { icon: 'pencil-outline' as const, label: 'Rename', divider: true, onPress: renamePicked },
                { icon: 'information-circle-outline' as const, label: 'Details', onPress: detailsOfPicked },
                {
                  icon: 'reader-outline' as const,
                  label: 'Summarize with AI',
                  tint: 'primary' as const,
                  divider: true,
                  onPress: () => aiOnPicked('summarize'),
                },
                { icon: 'help-circle-outline' as const, label: 'Make a quiz', tint: 'warning' as const, onPress: () => aiOnPicked('quiz') },
                { icon: 'chatbubbles-outline' as const, label: 'Ask the study assistant', tint: 'calm' as const, onPress: () => aiOnPicked('assistant') },
              ]
            : []),
          // Several notes (and no folders): one quiz on all of them.
          ...(pickedCount > 1 && pickedFolders.size === 0
            ? [{ icon: 'help-circle-outline' as const, label: 'Make a quiz from these', tint: 'warning' as const, divider: true, onPress: quizOnPicked }]
            : []),
        ]}
      />

      <StudyMarkSheet
        visible={marking}
        subtitle={plural(pickedNotes.size, 'note')}
        marks={pickedMarks}
        onToggle={(mark, on) => void markPicked(mark, on)}
        onClose={() => {
          setMarking(false);
          stopSelecting();
        }}
      />

      <FolderPicker
        visible={moving}
        title={`Move ${listWhat(pickedFolders.size, pickedNotes.size)} to`}
        currentFolderId={folderId}
        movingFolderIds={[...pickedFolders]}
        onPick={movePicked}
        onClose={() => setMoving(false)}
      />

      <FormModal
        visible={form.mode !== 'closed'}
        title={
          form.mode === 'renameNote'
            ? 'Rename note'
            : form.mode === 'rename'
            ? 'Rename folder'
            : form.mode === 'group'
              ? `New folder for ${listWhat(pickedFolders.size, pickedNotes.size)}`
              : form.mode === 'importLink'
                ? 'Open a shared link'
                : 'New folder'
        }
        fields={form.mode === 'renameNote' ? NOTE_FIELDS : form.mode === 'importLink' ? LINK_FIELDS : FOLDER_FIELDS}
        initialValues={
          form.mode === 'rename' ? { name: form.folder.name } : form.mode === 'renameNote' ? { name: form.note.title } : {}
        }
        onCancel={() => setForm({ mode: 'closed' })}
        onSave={handleSave}
        saveLabel={form.mode === 'importLink' ? 'Open' : 'Save'}
      />

      <DetailsSheet
        visible={detailsFor !== null}
        title={detailsFor ? ('folder' in detailsFor ? detailsFor.folder.name : detailsFor.note.title) : ''}
        details={
          !detailsFor
            ? []
            : 'folder' in detailsFor
              ? [{ label: 'Contains', value: folderSummary(detailsFor.folder) }, ...historyDetails(detailsFor.folder)]
              : historyDetails({ ...detailsFor.note, createdBy: detailsFor.note.createdBy ?? 'You' })
        }
        item={
          !detailsFor
            ? undefined
            : 'folder' in detailsFor
              ? { kind: 'folder', id: detailsFor.folder.id }
              : { kind: 'note', id: detailsFor.note.id }
        }
        onClose={() => setDetailsFor(null)}
      />

      {sharing ? <ShareSheet visible target={sharing} onClose={() => setSharing(null)} /> : null}
    </View>
  );
}

/** A section's heading: tap it to collapse or show what's under it. */
function SectionTitle({
  title,
  count,
  open,
  onToggle,
}: {
  title: string;
  count: number;
  open: boolean;
  /** Undefined while the section can't be collapsed (select mode). */
  onToggle?: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onToggle}
      disabled={!onToggle}
      accessibilityRole="button"
      accessibilityLabel={`${title} section, ${count}`}
      accessibilityHint={open ? `Collapse ${title.toLowerCase()}` : `Show ${title.toLowerCase()}`}
      accessibilityState={{ expanded: open }}
      className="mt-2 flex-row items-center gap-2 rounded-xl px-1 py-1 active:bg-surface"
    >
      <Text className="text-lg font-extrabold text-ink">{title}</Text>
      <View className="rounded-full bg-primary-soft px-2.5 py-0.5">
        <Text className="text-xs font-bold text-primary">{count}</Text>
      </View>
      <View className="flex-1" />
      {onToggle ? <Icon name={open ? 'chevron-down' : 'chevron-forward'} size={20} color={colors.muted} /> : null}
    </Pressable>
  );
}

/**
 * The folder's key-points page, as the last file among its notes. Before an AI app has made
 * it, the tile is dashed and says how to get one, so students know it's there.
 */
function GoodToKnowTile({
  note,
  topics,
  view,
  onCreate,
}: {
  note: Note | null;
  topics: number;
  view: ViewLayout;
  onCreate: () => void;
}) {
  const colors = useColors();
  const grid = view === 'grid';
  const compact = view === 'compact';
  const sections = note ? (note.body.match(/^## /gm) ?? []).length : 0;
  const preview = note
    ? sections > 0
      ? `Key points from ${plural(sections, 'note')} in one place`
      : notePreview(note) || 'Key points from this folder'
    : `Key points from ${topics === 1 ? 'this note' : `these ${topics} notes`} will collect here. ` +
      'Ask your AI app: "Add good to know for these notes".';
  return (
    <Pressable
      onPress={note ? () => router.push({ pathname: '/note/[id]', params: { id: note.id } }) : onCreate}
      accessibilityRole="button"
      accessibilityLabel={note ? 'Good to know: key points from this folder' : 'Good to know, not made yet'}
      style={grid ? GRID_TILE : undefined}
      className={`rounded-2xl border bg-card active:bg-surface ${note ? 'border-line' : 'border-dashed border-warning/60'} ${
        grid ? 'items-center gap-1 px-1 py-3' : `flex-row items-center gap-3 pl-4 pr-3 ${compact ? 'py-1.5' : 'py-3'}`
      }`}
    >
      <FileIcon kind="tips" size={grid ? 96 : compact ? 32 : 48} />
      <View className={grid ? 'items-center self-stretch' : 'flex-1'}>
        <Text className={`text-base font-medium text-ink ${grid ? 'text-center' : ''}`} numberOfLines={grid ? 2 : 1}>
          Good to know
        </Text>
        {grid ? (
          <Text className="text-center text-sm text-muted" numberOfLines={1}>
            {note ? plural(sections, 'topic') : 'Not made yet'}
          </Text>
        ) : view === 'list' ? (
          <Text className="text-sm text-muted" numberOfLines={note ? 2 : 3}>
            {preview}
          </Text>
        ) : null}
      </View>
      {grid ? null : <Icon name="chevron-forward" size={18} color={colors.muted} />}
    </Pressable>
  );
}

/**
 * A note in a list or grid: its picture and title (in list view, its first words too), with the colours of
 * what it is marked as (Read, Important…) down its left edge.
 */
export function NoteRow({
  note,
  subtitle,
  picked,
  onPress,
  onLongPress,
  onToggleFavorite,
  view = 'list',
}: {
  note: Note;
  view?: ViewLayout;
  subtitle?: string;
  /** In select mode, whether it's ticked (undefined = not selecting). */
  picked?: boolean;
  /** Used instead of opening the note. */
  onPress?: () => void;
  onLongPress?: () => void;
  /** Shows a star button on the note. */
  onToggleFavorite?: () => void;
}) {
  const colors = useColors();
  const preview = subtitle ?? notePreview(note);
  const selecting = picked !== undefined;
  const grid = view === 'grid';
  const compact = view === 'compact';
  const size = grid ? 96 : compact ? 32 : 48;
  const starButton = onToggleFavorite !== undefined && !selecting;
  const tile = (
    <Pressable
      style={grid ? GRID_TILE : undefined}
      onPress={onPress ?? (() => router.push({ pathname: '/note/[id]', params: { id: note.id } }))}
      onLongPress={onLongPress}
      accessibilityRole={selecting ? 'checkbox' : 'button'}
      accessibilityState={selecting ? { checked: picked } : undefined}
      className={`overflow-hidden rounded-2xl border ${
        grid ? 'items-center gap-1 px-1 py-3' : `flex-row items-center gap-3 pl-4 ${compact ? 'py-1.5' : 'py-3'} ${starButton ? 'pr-14' : 'pr-3'}`
      } ${picked ? 'border-primary bg-primary-soft' : 'border-line bg-card active:bg-surface'}`}
    >
      <StudyMarkEdge marks={note.studyMarks} named={view !== 'list'} />
      {/* The folder's key-points page has a bulb, so it is easy to tell apart. */}
      <View>
        <FileIcon kind={isGoodToKnow(note) ? 'tips' : 'note'} size={size} />
        {grid && note.favoritedAt && !starButton ? <CornerStar /> : null}
      </View>
      <View className={grid ? 'items-center self-stretch' : 'flex-1'}>
        <View className={`flex-row items-center gap-1.5 ${grid ? 'justify-center self-stretch' : ''}`}>
          {note.favoritedAt && !grid && !starButton ? <FavoriteStar /> : null}
          <Text className={`flex-shrink text-base font-medium text-ink ${grid ? 'text-center' : ''}`} numberOfLines={grid ? 2 : 1}>
            {note.title}
          </Text>
        </View>
        {preview && view === 'list' ? (
          <Text className="text-sm text-muted" numberOfLines={2}>
            {preview}
          </Text>
        ) : null}
        {view === 'list' ? <StudyMarkNames marks={note.studyMarks} /> : null}
      </View>
      {picked !== undefined ? (
        <View className={grid ? 'absolute right-0 top-0' : ''}>
          <Tick picked={picked} />
        </View>
      ) : grid || starButton ? null : (
        <Icon name="chevron-forward" size={18} color={colors.muted} />
      )}
    </Pressable>
  );
  if (!starButton) return tile;

  // The star sits over the tile, not inside it: on the web a button inside a button is invalid.
  const starred = note.favoritedAt !== null;
  return (
    <View style={grid ? GRID_TILE : undefined}>
      {tile}
      <View pointerEvents="box-none" className={`absolute ${grid ? 'right-0.5 top-0.5' : 'bottom-0 right-2 top-0 justify-center'}`}>
        <Pressable
          onPress={onToggleFavorite}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={starred ? `Remove ${note.title} from favourites` : `Add ${note.title} to favourites`}
          className="h-11 w-11 items-center justify-center rounded-full active:bg-surface"
        >
          <Icon name={starred ? 'star' : 'star-outline'} size={24} color={starred ? colors.warning : colors.muted} />
        </Pressable>
      </View>
    </View>
  );
}

/** "Class 10 › Physics › Chapter 1", for showing where a folder or note is. */
export function FolderPath({ path, prefix }: { path: { id: string; name: string }[]; prefix?: string }) {
  const colors = useColors();
  if (path.length === 0 && !prefix) return null;
  const names = path.map((p) => p.name);
  return (
    <View className="flex-row items-center gap-1.5">
      <Icon name="folder-outline" size={16} color={colors.muted} />
      <Text className="flex-1 text-sm text-muted" numberOfLines={1}>
        {[prefix, ...names].filter(Boolean).join(' › ')}
      </Text>
    </View>
  );
}

/** Dots shown for the folders left out of a way too long for one row ("… › …"): more than two say nothing new. */
const MAX_DOTS = 2;

/**
 * The way to where you are, "Home › Notes › History › Chapter 1": tap a name to go straight there.
 * `current` is the folder being shown, at the end and not tappable.
 *
 * Always one row: when the names don't fit, the folders in the middle are dots, "Home › Notes › … ›
 * Chapter 1". Tapping the dots shows every name, on as many rows as they need.
 */
export function FolderTrail({ path, current }: { path: { id: string; name: string }[]; current?: string }) {
  const colors = useColors();
  const { width, fontScale } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [measured, setMeasured] = useState<{ what: string; tooLong: boolean } | null>(null);
  // dismissTo goes back to the screen if it's already open, else shows it in place of this one
  // (folder screens are told apart by their id, see app/_layout.tsx).
  const crumbs: Crumb[] = [
    { key: 'home', name: 'Home', open: () => router.dismissTo('/') },
    { key: 'notes', name: 'Notes', open: () => router.dismissTo('/notes') },
    ...path.map((folder) => ({
      key: folder.id,
      name: folder.name,
      open: () => router.dismissTo({ pathname: '/folder/[id]', params: { id: folder.id } }),
    })),
  ];

  // Whether the names fit on one row, for these names on a screen this wide: they are drawn with only
  // the first row showing, and a last one that went to another row doesn't fit. Null until known.
  const what = JSON.stringify([width, fontScale, crumbs.map((c) => c.name), current]);
  const tooLong = measured?.what === what ? measured.tooLong : null;
  const measure = ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    const wrapped = layout.y > layout.height / 2;
    if (tooLong !== wrapped) setMeasured({ what, tooLong: wrapped });
  };

  if (tooLong && !open) {
    const last = current ? null : crumbs[crumbs.length - 1];
    const middle = crumbs.slice(2, current ? undefined : -1);
    return (
      <View className="flex-row items-center gap-x-0.5">
        <CrumbLink crumb={crumbs[0]} />
        <TrailArrow />
        <CrumbLink crumb={crumbs[1]} />
        {middle.length > 0 ? (
          <>
            <TrailArrow />
            <Pressable
              onPress={() => setOpen(true)}
              hitSlop={{ top: 8, bottom: 8 }}
              accessibilityRole="button"
              accessibilityLabel={`Show every folder: ${middle.map((c) => c.name).join(', ')}`}
              className="flex-row items-center gap-x-0.5 rounded-lg py-1 active:bg-surface"
            >
              {middle.slice(0, MAX_DOTS).map((crumb, index) => (
                <Fragment key={crumb.key}>
                  {index > 0 ? <TrailArrow /> : null}
                  <Text className="px-1.5 text-sm font-semibold text-primary">…</Text>
                </Fragment>
              ))}
            </Pressable>
          </>
        ) : null}
        <TrailArrow />
        {/* The last name gets the room that is left. */}
        <View className="min-w-0 flex-1 flex-row">
          {last ? (
            <CrumbLink crumb={last} />
          ) : (
            <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityHint="Shows every folder" className="flex-shrink rounded-lg px-1.5 py-1 active:bg-surface">
              <Text className="text-sm font-bold text-ink" numberOfLines={1}>
                {current}
              </Text>
            </Pressable>
          )}
        </View>
      </View>
    );
  }

  return (
    <View
      // Drawn anew for other names or another width, so it is measured again.
      key={what}
      className="flex-row flex-wrap items-center gap-x-0.5"
      style={tooLong === null ? { maxHeight: scaled(30) * fontScale, overflow: 'hidden' } : undefined}
    >
      {crumbs.map((crumb, index) => (
        <View
          key={crumb.key}
          testID={!current && index === crumbs.length - 1 ? 'trail-last' : undefined}
          onLayout={!current && index === crumbs.length - 1 ? measure : undefined}
          className="max-w-full flex-row items-center gap-x-0.5"
        >
          {index > 0 ? <TrailArrow /> : null}
          <CrumbLink crumb={crumb} />
        </View>
      ))}
      {current ? (
        <View testID="trail-last" onLayout={measure} className="max-w-full flex-row items-center gap-x-0.5">
          <TrailArrow />
          <Text className="flex-shrink px-1.5 py-1 text-sm font-bold text-ink" numberOfLines={1}>
            {current}
          </Text>
        </View>
      ) : null}
      {tooLong ? (
        <Pressable onPress={() => setOpen(false)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Show on one row" className="rounded-lg px-1.5 py-1 active:bg-surface">
          <Icon name="chevron-up" size={16} color={colors.primary} />
        </Pressable>
      ) : null}
    </View>
  );
}

type Crumb = { key: string; name: string; open: () => void };

function TrailArrow() {
  const colors = useColors();
  return <Icon name="chevron-forward" size={14} color={colors.muted} />;
}

function CrumbLink({ crumb }: { crumb: Crumb }) {
  return (
    <Pressable
      onPress={crumb.open}
      hitSlop={{ top: 4, bottom: 4 }}
      accessibilityRole="link"
      accessibilityLabel={`Go to ${crumb.name}`}
      className="flex-shrink rounded-lg px-1.5 py-1 active:bg-surface"
    >
      <Text className="text-sm font-semibold text-primary" numberOfLines={1}>
        {crumb.name}
      </Text>
    </Pressable>
  );
}

/** Marks a note an AI app wrote (through MCP), e.g. "AI · Claude". */
export function AiBadge({ by }: { by: string }) {
  const colors = useColors();
  return (
    <View
      className="flex-row items-center gap-1 rounded-full bg-cta/15 px-2 py-0.5"
      accessibilityLabel={`Written by ${by}`}
    >
      <Icon name="sparkles" size={13} color={colors.cta} />
      <Text className="text-xs font-bold text-cta-dark">AI · {by}</Text>
    </View>
  );
}

/** The star on the corner of a grid tile's picture. */
function CornerStar() {
  return (
    <View className="absolute right-0 top-0">
      <FavoriteStar />
    </View>
  );
}

/** The small star next to a favourite's name. */
export function FavoriteStar() {
  const colors = useColors();
  return (
    <View accessibilityLabel="Favourite">
      <Icon name="star" size={16} color={colors.warning} />
    </View>
  );
}

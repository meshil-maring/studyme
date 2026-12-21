import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextInputInstance,
  type TextStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AttachmentList, type AttachmentItem } from '@/components/cards/attachments';
import { AudioRecorderModal } from '@/components/cards/audio-recorder';
import { FolderPath } from '@/components/notes/folder-browser';
import { ADD_MENU_TOOLS, NoteKeyboardBar } from '@/components/notes/note-keyboard-bar';
import { InkCanvas, InkToolbar, useFullScreen, useInkEditor, useInkSheets } from '@/components/notes/handwriting';
import { useHideStudyPill } from '@/components/study/study-pill';
import { usePageScroll } from '@/components/notes/ink-zoom';
import { ActionSheet, type SheetAction } from '@/components/ui/action-sheet';
import { RichTextInput, RichTextPreview, useRichTextEditor } from '@/components/ui/rich-text-input';
import { VoiceButton } from '@/components/ui/voice-input';
import { TagPicker, type TagChoice } from '@/components/tags/tag-picker';
import { Icon, IconButton, type IconName, useColors } from '@/components/ui';
import { getFolderPath } from '@/data/folders';
import {
  addNoteAttachment,
  createNote,
  deleteNoteAttachment,
  getNote,
  listNoteAttachments,
  updateNote,
} from '@/data/notes';
import { createTag, findTagByName, listTags, listTagsForNotes, setNoteTags } from '@/data/tags';
import type { FolderCrumb, NoteStyle, Tag } from '@/data/types';
import {
  keepFile,
  pickAudioFile,
  pickImage,
  pickPdf,
  removeFile,
  type PickedFile,
} from '@/lib/attachment-files';
import { openDialog, tell } from '@/lib/dialogs';
import { appendSpoken } from '@/lib/dictation';
import { parseSheets, serializeSheets } from '@/lib/ink';
import { convertNote, GOOD_TO_KNOW_TITLE } from '@/lib/notes';
import { removeImageRefs } from '@/lib/rich-text';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

/** An attachment in the editor. `savedId` is set for ones already in the database. */
type Draft = AttachmentItem & { savedId?: string; remoteKey?: string | null };
/** A Cornell row being edited, with a key that stays the same while rows are added or removed. */
type RowDraft = { key: string; cue: string; notes: string };

let counter = 0;
const newKey = () => `draft-${(counter += 1)}`;
const emptyRow = (): RowDraft => ({ key: newKey(), cue: '', notes: '' });

/** On Android the note is a plain page (see AndroidNotePage below), saved on the way out. */
const ANDROID = Platform.OS === 'android';
const UNTITLED = 'Untitled';

/** "+" on Android: what each block tool is called in that list, with its icon. */
const ADD_TOOL_ICONS: Record<string, IconName> = {
  Table: 'grid-outline',
  'Advantages box': 'checkmark-circle-outline',
  'Limitations box': 'close-circle-outline',
  'Key points box': 'reader-outline',
  'Link to a note': 'link-outline',
  'Mark this place': 'bookmark-outline',
};

const STYLES: { style: NoteStyle; label: string; icon: IconName; hint: string }[] = [
  { style: 'plain', label: 'Plain', icon: 'document-text-outline', hint: 'One page of notes' },
  { style: 'cornell', label: 'Cornell', icon: 'grid-outline', hint: 'Cues, notes and a summary' },
  { style: 'handwritten', label: 'Handwritten', icon: 'brush-outline', hint: 'Write with your finger or a pen' },
];

/**
 * Write or edit a note. URL: /note-editor?folderId=… (new note in a folder; no folderId =
 * top level; title=… starts it with that title, as when a note link names a note not written yet)
 * or ?noteId=… (edit).
 */
export default function NoteEditorScreen() {
  const colors = useColors();
  const { folderId, noteId, title: startTitle } = useLocalSearchParams<{ folderId?: string; noteId?: string; title?: string }>();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const editing = Boolean(noteId);

  const [loading, setLoading] = useState(editing);
  const [title, setTitle] = useState(() => (noteId ? '' : (startTitle ?? '')));
  const [style, setStyle] = useState<NoteStyle>('plain');
  const [body, setBody] = useState('');
  const [rows, setRows] = useState<RowDraft[]>(() => [emptyRow()]);
  const [summary, setSummary] = useState('');
  const [path, setPath] = useState<FolderCrumb[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [removed, setRemoved] = useState<Draft[]>([]);
  const [recording, setRecording] = useState(false);
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [tags, setTags] = useState<TagChoice[]>([]);
  const [titleFocused, setTitleFocused] = useState(false);
  const [saving, setSaving] = useState(false);
  // The handwritten page. It is kept apart from the typed text, so switching style and back loses neither.
  const inkEditor = useInkEditor();
  const { ref: scrollRef, onScroll, pageScroll } = usePageScroll();
  const inkSheets = useInkSheets(inkEditor);
  const loadSheets = inkSheets.load;
  const fullScreen = useFullScreen();
  // Android's page: the text's toolbar sits on the keyboard, so the editor is kept here.
  const bodyEditor = useRichTextEditor({ value: body, onChangeText: setBody, label: 'Note', voice: 'note', marks: true, noteId: noteId ?? null });
  const bodyRef = useRef<TextInputInstance>(null);
  const [bodyPreview, setBodyPreview] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const everyTag = await listTags(db);
      if (!cancelled) setAllTags(everyTag);
      if (!noteId) {
        const p = await getFolderPath(db, folderId ?? null);
        if (!cancelled) setPath(p);
        return;
      }
      const [note, attachments, noteTags] = await Promise.all([
        getNote(db, noteId),
        listNoteAttachments(db, noteId),
        listTagsForNotes(db, [noteId]),
      ]);
      const p = await getFolderPath(db, note?.folderId ?? null);
      if (cancelled) return;
      if (note) {
        setTitle(note.title);
        setStyle(note.style);
        if (note.style === 'handwritten') loadSheets(parseSheets(note.body));
        else setBody(note.body);
        setRows(note.rows.length > 0 ? note.rows.map((r) => ({ ...r, key: newKey() })) : [emptyRow()]);
        setSummary(note.summary);
      }
      setPath(p);
      setTags((noteTags.get(noteId) ?? []).map((t) => ({ id: t.id, name: t.name, color: t.color })));
      setDrafts(attachments.map((a) => ({ ...a, key: a.id, savedId: a.id })));
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [db, noteId, folderId, loadSheets]);

  function switchStyle(to: NoteStyle) {
    if (to === style) return;
    // Typed text and handwriting are kept side by side; only plain ↔ Cornell rearranges the text.
    if (to === 'handwritten' || style === 'handwritten') {
      setStyle(to);
      return;
    }
    const converted = convertNote({ body, rows, summary }, to);
    setBody(converted.body);
    setRows(converted.rows.length > 0 ? converted.rows.map((r) => ({ ...r, key: newKey() })) : [emptyRow()]);
    setSummary(converted.summary);
    setStyle(to);
  }

  function updateRow(key: string, change: Partial<RowDraft>) {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...change } : r)));
  }

  function removeRow(key: string) {
    setRows((prev) => (prev.length > 1 ? prev.filter((r) => r.key !== key) : [emptyRow()]));
  }

  async function attach(pick: () => Promise<PickedFile | null>) {
    try {
      const file = await pick();
      if (file) setDrafts((prev) => [...prev, { ...file, key: newKey() }]);
    } catch {
      tell('Could not attach file', 'Please try again.');
    }
  }

  function removeAttachment(item: AttachmentItem) {
    const draft = drafts.find((d) => d.key === item.key);
    if (!draft) return;
    setDrafts((prev) => prev.filter((d) => d.key !== item.key));
    if (draft.savedId) setRemoved((prev) => [...prev, draft]);
  }

  const handwritten = style === 'handwritten';
  // Out of the way of the pen while writing by hand.
  useHideStudyPill(handwritten);
  const canSave = title.trim().length > 0 && !saving;
  // A "Good to know" note collects typed key points, so it can't be handwritten.
  const styleChoices = STYLES.filter(
    (s) => s.style !== 'handwritten' || style === 'handwritten' || title.trim().toLowerCase() !== GOOD_TO_KNOW_TITLE.toLowerCase(),
  );

  /** Saves, then opens the new note (or goes back: always on Android's way out, and after an edit). */
  async function save(then: 'open' | 'back' = editing ? 'back' : 'open') {
    // On Android a note with no title is saved as "Untitled", as the page shows.
    if (saving || (!ANDROID && !canSave)) return;
    const noteTitle = title.trim() ? title : UNTITLED;
    setSaving(true);
    try {
      // A removed image also leaves the text it was shown in (its ":::image" line, e.g. in a Cornell row).
      const gone = removed.flatMap((d) => [d.savedId!, d.remoteKey?.split('/').pop() ?? '']).filter(Boolean);
      const clean = (text: string) => removeImageRefs(text, gone);
      const input = handwritten
        ? { title: noteTitle, style, body: serializeSheets(inkSheets.all) }
        : {
            title: noteTitle,
            style,
            body: clean(body),
            rows: rows.map(({ cue, notes }) => ({ cue, notes: clean(notes) })),
            summary: clean(summary),
          };
      let id = noteId;
      if (id) await updateNote(db, id, input);
      else id = await createNote(db, folderId ?? null, input);

      // Make any new tags, then put the chosen tags on the note.
      const tagIds: string[] = [];
      for (const tag of tags) {
        if (tag.id) tagIds.push(tag.id);
        else tagIds.push((await findTagByName(db, tag.name))?.id ?? (await createTag(db, { name: tag.name, color: tag.color })));
      }
      await setNoteTags(db, id, tagIds);

      for (const draft of drafts.filter((d) => !d.savedId)) {
        const uri = await keepFile(draft);
        await addNoteAttachment(db, id, { kind: draft.kind, uri, name: draft.name, mimeType: draft.mimeType });
      }
      for (const draft of removed) {
        await deleteNoteAttachment(db, draft.savedId!);
        removeFile(draft.uri);
      }
      if (then === 'back') router.back();
      else router.replace({ pathname: '/note/[id]', params: { id } });
    } catch {
      setSaving(false);
      tell('Could not save the note', 'Please try again.');
    }
  }

  /** All that saving would keep, to tell whether anything changed since the page opened. */
  function snapshot() {
    return JSON.stringify([
      title.trim(),
      style,
      handwritten ? inkSheets.all.map((sheet) => [sheet.paper, sheet.strokes]) : [body, rows.map((r) => [r.cue, r.notes]), summary],
      tags.map((t) => t.name),
      drafts.map((d) => d.key),
      removed.length,
    ]);
  }
  const initial = useRef<string | null>(null);
  useEffect(() => {
    if (!loading && initial.current === null) initial.current = snapshot();
  });
  const changed = () => initial.current !== null && snapshot() !== initial.current;

  /** Android's back (the arrow, the back key or gesture): keeps what was written, like a paper notebook. */
  function leave() {
    if (saving) return;
    if (changed()) save('back');
    else router.back();
  }
  /** Android's tick: saves and opens the new note; with nothing changed, just goes back. */
  function done() {
    if (saving) return;
    if (changed()) save();
    else router.back();
  }
  async function discard() {
    if (
      changed() &&
      !(await openDialog({
        kind: 'danger',
        title: editing ? 'Discard changes?' : 'Discard this note?',
        message: editing ? 'The note goes back to how it was.' : 'What you wrote here is not kept.',
        okLabel: 'Discard',
        cancelLabel: 'Keep writing',
      }))
    ) {
      return;
    }
    router.back();
  }
  const leaveRef = useRef(leave);
  useEffect(() => {
    leaveRef.current = leave;
  });
  useEffect(() => {
    if (!ANDROID) return;
    // Added once, before full screen's own: that one (added later) is asked first and leaves full screen.
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      leaveRef.current();
      return true;
    });
    return () => sub.remove();
  }, []);

  // Cornell: a cue beside each part of the notes, and a summary.
  const cornellRows = (
    <View className="gap-3">
      <Text className="px-1 text-sm leading-5 text-muted">
        Put a <Text className="font-bold text-primary">cue</Text> (a keyword or question) next to each part of your{' '}
        <Text className="font-bold text-calm">notes</Text>. Cover the notes later and use the cues to test yourself.
      </Text>
      {rows.map((row, index) => (
        <View key={row.key} className="gap-2 rounded-3xl border border-line bg-card p-3">
          <View className="flex-row items-center gap-2">
            <View className="h-8 w-8 items-center justify-center rounded-full bg-primary-soft">
              <Text className="text-xs font-extrabold text-primary">{index + 1}</Text>
            </View>
            <TextInput
              value={row.cue}
              onChangeText={(cue) => updateRow(row.key, { cue })}
              placeholder="Cue, e.g. What is inertia?"
              placeholderTextColor={colors.faint}
              accessibilityLabel={`Cue ${index + 1}`}
              multiline
              style={NO_WEB_FOCUS_RING}
              className="flex-1 rounded-xl bg-primary-soft/60 px-3 py-2.5 text-base font-semibold text-ink"
            />
            <VoiceButton
              label={`Cue ${index + 1}`}
              field="line"
              small
              onText={(spoken) =>
                setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, cue: appendSpoken(r.cue, spoken, 'line') } : r)))
              }
            />
            <IconButton icon="close" label={`Remove row ${index + 1}`} onPress={() => removeRow(row.key)} />
          </View>
          <RichTextInput
            value={row.notes}
            onChangeText={(notes) => updateRow(row.key, { notes })}
            label={`Notes ${index + 1}`}
            accent={colors.calm}
            compact
            voice="note"
            marks
            noteId={noteId ?? null}
            placeholder="Notes for this cue"
          />
        </View>
      ))}
      <Pressable
        onPress={() => setRows((prev) => [...prev, emptyRow()])}
        accessibilityRole="button"
        className="flex-row items-center justify-center gap-2 rounded-2xl border border-dashed border-primary py-3 active:bg-primary-soft"
      >
        <Icon name="add" size={22} color={colors.primary} />
        <Text className="text-base font-semibold text-primary">Add row</Text>
      </Pressable>

      <View className="gap-2 rounded-3xl border border-line bg-calm-soft/40 p-3">
        <View className="flex-row items-center gap-1.5 px-1">
          <Icon name="list-outline" size={18} color={colors.calm} />
          <Text className="text-sm font-bold uppercase tracking-wider text-calm">Summary</Text>
        </View>
        <RichTextInput
          value={summary}
          onChangeText={setSummary}
          label="Summary"
          accent={colors.calm}
          compact
          voice="note"
          marks
          noteId={noteId ?? null}
          placeholder="Sum up the main ideas in your own words"
        />
      </View>
    </View>
  );

  // Full screen: only the handwriting tools and the page. Leaving it brings back the rest.
  if (fullScreen.on && handwritten && !loading) {
    return (
      <View className="flex-1 bg-page" style={{ paddingTop: insets.top }}>
        <Stack.Screen options={{ headerShown: false }} />
        <StatusBar hidden />
        <ScrollView
          ref={scrollRef}
          onScroll={onScroll}
          scrollEventThrottle={16}
          // Taps on buttons (the box being typed in, the toolbar) work while the keyboard is up.
          keyboardShouldPersistTaps="handled"
          className="flex-1"
          contentContainerClassName="w-full gap-2 px-2 pb-6"
          scrollEnabled={inkEditor.fingersScroll}
          stickyHeaderIndices={[0]}
        >
          <View className="bg-page py-1">
            <InkToolbar editor={inkEditor} sheets={inkSheets} fullScreen={fullScreen} />
          </View>
          <InkCanvas editor={inkEditor} pageScroll={pageScroll} />
        </ScrollView>
      </View>
    );
  }

  if (ANDROID) {
    const folderTrail = ['Notes', ...path.map((crumb) => crumb.name)].join(' › ');
    const canHandwrite = styleChoices.some((s) => s.style === 'handwritten');
    const addActions: SheetAction[] = [
      { icon: 'image-outline', label: 'Image', tint: 'primary', onPress: () => attach(pickImage) },
      { icon: 'document-text-outline', label: 'PDF', tint: 'primary', onPress: () => attach(pickPdf) },
      { icon: 'mic-outline', label: 'Record audio', tint: 'primary', onPress: () => setRecording(true) },
      { icon: 'musical-notes-outline', label: 'Audio file', tint: 'primary', onPress: () => attach(pickAudioFile) },
      // Blocks and links go into the text, so only a plain note (one text) has them here.
      ...(style === 'plain'
        ? bodyEditor.tools
            .filter((tool) => ADD_MENU_TOOLS.has(tool.label))
            .map(
              (tool, i): SheetAction => ({
                icon: ADD_TOOL_ICONS[tool.label] ?? 'add',
                label: tool.label,
                tint: 'calm',
                heading: i === 0 ? 'In the text' : undefined,
                onPress: () => {
                  setBodyPreview(false);
                  bodyEditor.applyTool(tool);
                },
              }),
            )
        : []),
    ];
    const menuActions: SheetAction[] = [
      ...styleChoices.map(
        (option, i): SheetAction => ({
          icon: option.icon,
          label: option.label,
          heading: i === 0 ? 'Kind of note' : undefined,
          selected: style === option.style,
          onPress: () => switchStyle(option.style),
        }),
      ),
      {
        icon: 'pricetags-outline',
        label: 'Tags',
        divider: true,
        badge: tags.length > 0 ? tags.length : undefined,
        onPress: () => setTagsOpen(true),
      },
      { icon: 'trash-outline', label: editing ? 'Discard changes' : 'Discard note', tone: 'danger', onPress: discard },
    ];

    return (
      // The page measures the keyboard itself: edge to edge, Android may not make room for it.
      <KeyboardAvoidingView behavior="padding" className="flex-1 bg-page" style={{ paddingTop: insets.top }}>
        <Stack.Screen options={{ headerShown: false }} />

        <View className="flex-row items-center px-1">
          <IconButton icon="arrow-back" label="Back (keeps the note)" onPress={leave} />
          <View className="flex-1" />
          <IconButton icon={saving ? 'hourglass-outline' : 'checkmark'} label="Done" onPress={done} />
          <IconButton icon="ellipsis-horizontal" label="More" onPress={() => setMenuOpen(true)} />
        </View>

        {loading ? null : (
          <ScrollView
            ref={scrollRef}
            onScroll={onScroll}
            scrollEventThrottle={16}
            className="flex-1"
            contentContainerClassName="gap-3 px-5 pb-10"
            keyboardShouldPersistTaps="handled"
            scrollEnabled={!handwritten || inkEditor.fingersScroll}
            // The handwriting tools stay at the top while scrolling down a long page.
            stickyHeaderIndices={handwritten ? [1] : undefined}
          >
            {/* Index 0: the title, its buttons, tags and attachments. */}
            <View className="gap-3 pt-3">
              <TextInput
                value={title}
                onChangeText={(text) => setTitle(text.replace(/\n/g, ' '))}
                placeholder={UNTITLED}
                placeholderTextColor={colors.faint}
                autoFocus={!editing}
                accessibilityLabel="Title"
                multiline
                submitBehavior="submit"
                returnKeyType="next"
                onSubmitEditing={() => bodyRef.current?.focus()}
                className="p-0 text-3xl font-bold text-ink"
              />

              <View className="flex-row flex-wrap gap-2">
                {(
                  [
                    { label: 'Upload PDF', icon: 'document-attach-outline', onPress: () => attach(pickPdf) },
                    { label: 'Record', icon: 'mic-outline', onPress: () => setRecording(true) },
                  ] as { label: string; icon: IconName; onPress: () => void }[]
                ).map((button) => (
                  <Pressable
                    key={button.label}
                    onPress={button.onPress}
                    accessibilityRole="button"
                    className="flex-row items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 active:bg-surface"
                  >
                    <Icon name={button.icon} size={18} color={colors.muted} />
                    <Text className="text-base text-muted">{button.label}</Text>
                  </Pressable>
                ))}
              </View>

              {tags.length > 0 ? (
                <Pressable
                  onPress={() => setTagsOpen(true)}
                  accessibilityRole="button"
                  accessibilityLabel={`Tags: ${tags.map((t) => t.name).join(', ')}`}
                  className="flex-row flex-wrap gap-1.5"
                >
                  {tags.map((tag) => (
                    <View key={tag.name} className="rounded-full bg-surface px-2.5 py-1">
                      <Text className="text-xs font-semibold text-muted">#{tag.name}</Text>
                    </View>
                  ))}
                </Pressable>
              ) : null}

              {drafts.length > 0 ? <AttachmentList items={drafts} onRemove={removeAttachment} /> : null}
            </View>

            {/* Index 1 (sticky while handwriting): the tools. */}
            {handwritten ? (
              <View className="bg-page py-1">
                <InkToolbar editor={inkEditor} sheets={inkSheets} fullScreen={fullScreen} />
              </View>
            ) : null}

            {handwritten ? (
              <InkCanvas editor={inkEditor} pageScroll={pageScroll} />
            ) : style === 'cornell' ? (
              cornellRows
            ) : bodyPreview ? (
              <Pressable onPress={() => setBodyPreview(false)} accessibilityLabel="Back to writing" style={{ minHeight: 320 }}>
                <RichTextPreview value={body} />
              </Pressable>
            ) : (
              <TextInput
                ref={bodyRef}
                {...bodyEditor.inputProps}
                placeholder="Start writing…"
                placeholderTextColor={colors.faint}
                multiline
                scrollEnabled={false}
                textAlignVertical="top"
                accessibilityLabel="Note"
                className="p-0 text-lg leading-7 text-ink"
                // Room to tap anywhere below the text and keep writing.
                style={{ minHeight: 320 }}
              />
            )}
          </ScrollView>
        )}

        {!loading && !handwritten ? (
          <NoteKeyboardBar
            editor={style === 'plain' ? bodyEditor : null}
            preview={bodyPreview}
            onTogglePreview={() => setBodyPreview((p) => !p)}
            onAdd={() => setAddOpen(true)}
            onImage={() => attach(pickImage)}
            onHandwrite={canHandwrite ? () => switchStyle('handwritten') : null}
            onShowKeyboard={
              style === 'plain'
                ? () => {
                    setBodyPreview(false);
                    setTimeout(() => bodyRef.current?.focus(), 0);
                  }
                : null
            }
          />
        ) : null}

        {bodyEditor.sheets}
        <ActionSheet visible={addOpen} title="Add to the note" actions={addActions} onClose={() => setAddOpen(false)} />
        <ActionSheet
          visible={menuOpen}
          title={title.trim() || UNTITLED}
          subtitle={`${editing ? 'In' : 'Adding to'} ${folderTrail}`}
          actions={menuActions}
          onClose={() => setMenuOpen(false)}
        />
        <Modal visible={tagsOpen} transparent animationType="slide" onRequestClose={() => setTagsOpen(false)}>
          <KeyboardAvoidingView behavior="padding" className="flex-1 justify-end">
            <Pressable className="flex-1 bg-black/50" onPress={() => setTagsOpen(false)} accessibilityLabel="Close tags" />
            <View className="gap-3 rounded-t-3xl border-t border-line bg-page px-4 pt-4" style={{ paddingBottom: insets.bottom + 12 }}>
              <TagPicker allTags={allTags} selected={tags} onChange={setTags} />
              <Pressable
                onPress={() => setTagsOpen(false)}
                accessibilityRole="button"
                className="items-center rounded-2xl bg-primary py-3.5 active:opacity-80"
              >
                <Text className="text-base font-semibold text-white">Done</Text>
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        </Modal>
        <AudioRecorderModal
          visible={recording}
          onCancel={() => setRecording(false)}
          onDone={(file) => {
            if (file) setDrafts((prev) => [...prev, { ...file, key: newKey() }]);
            setRecording(false);
          }}
        />
      </KeyboardAvoidingView>
    );
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-page">
      <Stack.Screen options={{ title: editing ? 'Edit note' : 'New note', headerShown: true }} />

      {loading ? null : (
        <>
          <ScrollView
            ref={scrollRef}
            onScroll={onScroll}
            scrollEventThrottle={16}
            className="flex-1"
            contentContainerClassName="w-full max-w-2xl self-center gap-4 px-4 pb-8 pt-1"
            keyboardShouldPersistTaps="handled"
            // While writing, touches on the page draw instead of scrolling (unless fingers scroll: the hand tool, or pen-only on the web).
            scrollEnabled={!handwritten || inkEditor.fingersScroll}
            // The handwriting tools stay at the top while scrolling down a long page.
            stickyHeaderIndices={handwritten ? [3] : undefined}
          >
            <View className="px-1">
              <FolderPath path={path} prefix={editing ? 'In Notes' : 'Adding to Notes'} />
            </View>

            <View className="flex-row items-center gap-1">
              <TextInput
                value={title}
                onChangeText={setTitle}
                placeholder="Title, e.g. Newton’s laws"
                placeholderTextColor={colors.faint}
                autoFocus={!editing}
                accessibilityLabel="Title"
                onFocus={() => setTitleFocused(true)}
                onBlur={() => setTitleFocused(false)}
                style={{ ...NO_WEB_FOCUS_RING, borderWidth: 1.5, borderColor: titleFocused ? colors.primary : colors.line }}
                className="flex-1 rounded-xl bg-card px-4 py-3 text-xl font-bold text-ink"
              />
              <VoiceButton label="Title" field="line" onText={(spoken) => setTitle((t) => appendSpoken(t, spoken, 'line'))} />
            </View>

            {/* Plain, Cornell or Handwritten */}
            <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup">
              {styleChoices.map((option) => {
                const selected = style === option.style;
                return (
                  <Pressable
                    key={option.style}
                    onPress={() => switchStyle(option.style)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={`${option.label} notes: ${option.hint}`}
                    style={{ minWidth: 150 }}
                    className={`flex-1 flex-row items-center gap-2.5 rounded-2xl border p-3 ${
                      selected ? 'border-primary bg-primary-soft' : 'border-line bg-card active:bg-surface'
                    }`}
                  >
                    <Icon name={option.icon} size={24} color={selected ? colors.primary : colors.muted} />
                    <View className="flex-1">
                      <Text className={`text-base font-bold ${selected ? 'text-primary' : 'text-ink'}`}>{option.label}</Text>
                      <Text className="text-xs text-muted">{option.hint}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>

            {/* Index 3 (sticky while handwriting): the tools. */}
            {handwritten ? (
              <View className="bg-page py-1">
                <InkToolbar editor={inkEditor} sheets={inkSheets} fullScreen={fullScreen} />
              </View>
            ) : null}

            {handwritten ? (
              <InkCanvas editor={inkEditor} pageScroll={pageScroll} />
            ) : style === 'plain' ? (
              <RichTextInput
                value={body}
                onChangeText={setBody}
                label="Note"
                voice="note"
                marks
                noteId={noteId ?? null}
                placeholder={'Write your notes. Tip: lines like "Speed: distance ÷ time" and headings become flashcards.'}
              />
            ) : (
              cornellRows
            )}

            <TagPicker allTags={allTags} selected={tags} onChange={setTags} />

            {/* Attachments */}
            <View className="gap-3 rounded-3xl border border-line bg-card p-4">
              <Text className="text-base font-bold text-ink">Attachments</Text>
              <View className="flex-row flex-wrap gap-2">
                {(
                  [
                    { label: 'Image', icon: 'image-outline', onPress: () => attach(pickImage) },
                    { label: 'PDF', icon: 'document-text-outline', onPress: () => attach(pickPdf) },
                    { label: 'Record', icon: 'mic-outline', onPress: () => setRecording(true) },
                    { label: 'Audio file', icon: 'musical-notes-outline', onPress: () => attach(pickAudioFile) },
                  ] as { label: string; icon: IconName; onPress: () => void }[]
                ).map((button) => (
                  <Pressable
                    key={button.label}
                    onPress={button.onPress}
                    accessibilityRole="button"
                    accessibilityLabel={`Add ${button.label.toLowerCase()}`}
                    className="flex-row items-center gap-1.5 rounded-full bg-primary-soft px-3.5 py-2 active:bg-primary/20"
                  >
                    <Icon name={button.icon} size={18} color={colors.primary} />
                    <Text className="text-sm font-semibold text-ink">{button.label}</Text>
                  </Pressable>
                ))}
              </View>
              <AttachmentList items={drafts} onRemove={removeAttachment} />
            </View>
          </ScrollView>

          <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
            <View className="w-full max-w-2xl self-center">
              {!title.trim() ? <Text className="mb-2 text-center text-xs text-muted">Add a title to save this note</Text> : null}
              <View className="flex-row gap-3">
                <Pressable
                  onPress={() => router.back()}
                  accessibilityRole="button"
                  className="flex-1 items-center justify-center rounded-2xl border border-line bg-card py-4 active:bg-surface"
                >
                  <Text className="text-base font-semibold text-ink">Cancel</Text>
                </Pressable>
                <Pressable
                  disabled={!canSave}
                  onPress={() => save()}
                  accessibilityRole="button"
                  accessibilityLabel="Save"
                  accessibilityState={{ disabled: !canSave }}
                  style={{ flex: 1.4 }}
                  className={`flex-row items-center justify-center gap-2 rounded-2xl py-4 ${
                    canSave ? 'bg-cta active:bg-cta-dark' : 'bg-cta/40'
                  }`}
                >
                  <Icon name={saving ? 'hourglass-outline' : 'checkmark'} size={24} color={colors.white} />
                  <Text className="text-base font-semibold text-white">{saving ? 'Saving…' : 'Save'}</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </>
      )}

      <AudioRecorderModal
        visible={recording}
        onCancel={() => setRecording(false)}
        onDone={(file) => {
          if (file) setDrafts((prev) => [...prev, { ...file, key: newKey() }]);
          setRecording(false);
        }}
      />
    </KeyboardAvoidingView>
  );
}

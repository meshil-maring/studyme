import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AttachmentList, type AttachmentItem } from '@/components/cards/attachments';
import { AudioRecorderModal } from '@/components/cards/audio-recorder';
import { FolderPath } from '@/components/notes/folder-browser';
import { InkCanvas, InkToolbar, useFullScreen, useInkEditor, useInkSheets } from '@/components/notes/handwriting';
import { useHideStudyPill } from '@/components/study/study-pill';
import { usePageScroll } from '@/components/notes/ink-zoom';
import { RichTextInput } from '@/components/ui/rich-text-input';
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
import { tell } from '@/lib/dialogs';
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

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      // A removed image also leaves the text it was shown in (its ":::image" line, e.g. in a Cornell row).
      const gone = removed.flatMap((d) => [d.savedId!, d.remoteKey?.split('/').pop() ?? '']).filter(Boolean);
      const clean = (text: string) => removeImageRefs(text, gone);
      const input = handwritten
        ? { title, style, body: serializeSheets(inkSheets.all) }
        : {
            title,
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
      if (editing) router.back();
      else router.replace({ pathname: '/note/[id]', params: { id } });
    } catch {
      setSaving(false);
      tell('Could not save the note', 'Please try again.');
    }
  }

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
                  onPress={save}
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

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps, ReactNode } from 'react';
import { useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, TextInput, View, type TextStyle } from 'react-native';

import { KEEPS_FOCUS } from '@/components/notes/editor/keep-focus';
import { useEditorLook } from '@/components/notes/editor/look';
import { dismissKeyboard, RichEditor, richEditorAvailable, type RichEditorHandle } from '@/components/notes/editor/rich-editor';

import { NoteLinkPicker, type PickedNote } from '@/components/ui/note-link-picker';
import { NoteLinksProvider } from '@/components/ui/note-links';
import { RichText } from '@/components/ui/rich-text';
import { canOfferVoice, VoiceSheet } from '@/components/ui/voice-input';
import { scaled, useColors } from '@/components/ui';
import { DEVICE_SCALE } from '@/lib/device-scale';
import { toast } from '@/lib/dialogs';
import { insertSpoken, type VoiceField } from '@/lib/dictation';
import type { EditorShortcut } from '@/lib/editor-commands';
import { emptyHistory, recordChange, redoStep, undoStep, type History, type Snapshot } from '@/lib/editor-history';
import { markAtCursor } from '@/lib/marks';
import { editNote, type InTable } from '@/lib/note-tables';
import {
  CHECK_PREFIX,
  insertBox,
  insertNoteLink,
  insertTable,
  toggleLinePrefix,
  toPlainText,
  withoutMarks,
  wrapSelection,
  type Edit,
  type Selection,
} from '@/lib/rich-text';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

type ToolIcon = ComponentProps<typeof MaterialCommunityIcons>['name'];
/** `inTable`: what it does with the cursor in a table's cell (see lib/note-tables.ts); without one, it can't be used there. */
type Tool = { icon: ToolIcon; label: string; apply: (text: string, sel: Selection) => Edit; inTable?: InTable };

const TOOLS: Tool[] = [
  { icon: 'format-header-1', label: 'Heading', apply: (t, s) => toggleLinePrefix(t, s, '# ') },
  { icon: 'format-header-2', label: 'Subheading', apply: (t, s) => toggleLinePrefix(t, s, '## ') },
  { icon: 'format-header-3', label: 'Heading 3', apply: (t, s) => toggleLinePrefix(t, s, '### ') },
  { icon: 'format-header-4', label: 'Heading 4', apply: (t, s) => toggleLinePrefix(t, s, '#### ') },
  { icon: 'format-bold', label: 'Bold', inTable: 'style', apply: (t, s) => wrapSelection(t, s, '**') },
  { icon: 'format-italic', label: 'Italic', inTable: 'style', apply: (t, s) => wrapSelection(t, s, '*') },
  { icon: 'format-underline', label: 'Underline', inTable: 'style', apply: (t, s) => wrapSelection(t, s, '__') },
  { icon: 'marker', label: 'Highlight', inTable: 'style', apply: (t, s) => wrapSelection(t, s, '==') },
  { icon: 'format-list-bulleted', label: 'Bullet list', apply: (t, s) => toggleLinePrefix(t, s, '- ') },
  { icon: 'format-list-numbered', label: 'Numbered list', apply: (t, s) => toggleLinePrefix(t, s, '1. ') },
  { icon: 'table', label: 'Table', inTable: 'below', apply: insertTable },
  { icon: 'check-circle-outline', label: 'Advantages box', inTable: 'below', apply: (t, s) => insertBox(t, s, 'good') },
  { icon: 'close-circle-outline', label: 'Limitations box', inTable: 'below', apply: (t, s) => insertBox(t, s, 'bad') },
  { icon: 'card-text-outline', label: 'Key points box', inTable: 'below', apply: (t, s) => insertBox(t, s, 'note') },
];

/** Opens a list of the student's notes; the one picked is linked to (see linkTo below). */
const LINK_TOOL: Tool = { icon: 'link-variant', label: 'Link to a note', apply: (text, selection) => ({ text, selection }) };

/** A checklist ("- [ ] to do"): its items are ticked by tapping their boxes where the note is read. */
const CHECKLIST_TOOL: Tool = { icon: 'checkbox-marked-outline', label: 'Checklist', apply: (t, s) => toggleLinePrefix(t, s, CHECK_PREFIX) };

/**
 * A note's text also gets places to come back to (lib/marks.ts) and links to other notes
 * ("[[1990 history]]", lib/rich-text.ts), after Highlight, and checklists after the lists.
 */
const NOTE_TOOLS: Tool[] = TOOLS.flatMap((tool) =>
  tool.label === 'Highlight'
    ? [tool, { icon: 'bookmark-outline', label: 'Mark this place', inTable: 'words', apply: markAtCursor }, LINK_TOOL]
    : tool.label === 'Numbered list'
      ? [tool, CHECKLIST_TOOL]
      : [tool],
);

// In the preview a link only shows where it goes: it opens when the note is read.
const PREVIEW_LINKS = { open: () => toast('Links open when you read the note') };

type Props = {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  /** Border colour while typing (defaults to the primary blue). */
  accent?: string;
  /** What screen readers call the text box. */
  label?: string;
  /** Smaller box, for several of them on one screen (Cornell note rows). */
  compact?: boolean;
  /**
   * Voice typing (the microphone in the toolbar): 'note' for a study note, which StudyMe AI can also
   * make into study notes; 'text' for other text; false for none.
   */
  voice?: Exclude<VoiceField, 'line'> | false;
  /**
   * A note's text: the toolbar can mark places in it, to come back to from the list of marks, and
   * link to other notes.
   */
  marks?: boolean;
  /** The note the text is in, left out of the notes to link to. */
  noteId?: string | null;
  /**
   * A note's text: shown formatted as it is typed, where there is a box for it (the web, and Android
   * builds with the native one), and then without a preview. Elsewhere it has its preview as before.
   */
  rendered?: boolean;
};

/** The text as it will look when the note is read. */
export function RichTextPreview({ value }: { value: string }) {
  return value.trim() ? (
    <NoteLinksProvider links={PREVIEW_LINKS}>
      <RichText text={value} />
    </NoteLinksProvider>
  ) : (
    <Text className="text-base text-muted">Nothing to preview yet</Text>
  );
}

type EditorOptions = Pick<Props, 'value' | 'onChangeText' | 'label' | 'voice' | 'marks' | 'noteId'> & {
  /** The voice typing sheet or the note picker closed (after adding to the text, or not). */
  onSheetClosed?: () => void;
};

/**
 * What a rich text box needs, apart from how it looks: the toolbar's tools, voice typing, links to
 * notes, and the props for its TextInput. RichTextInput uses it; so does the note page (Android, web),
 * whose toolbar sits on the keyboard instead of over the box.
 */
export function useRichTextEditor({
  value,
  onChangeText,
  label = 'Answer',
  voice = 'text',
  marks = false,
  noteId = null,
  onSheetClosed,
}: EditorOptions) {
  const selection = useRef<Selection>({ start: value.length, end: value.length });
  // Set only right after a toolbar edit, to put the cursor in the right place; then let the user move it.
  const [forcedSelection, setForcedSelection] = useState<Selection | undefined>(undefined);
  const [speaking, setSpeaking] = useState(false);
  // "Link to a note": the picker is open, for the words selected then (null: none).
  const [linking, setLinking] = useState<{ words: string | null } | null>(null);
  // Whether the cursor has been in the box. Until then its text may have loaded after `selection`
  // was set, so spoken words go at the end.
  const placed = useRef(false);
  // Undo and redo. The ref is the history now; the state shows whether there is anything to undo.
  const history = useRef<History>(emptyHistory());
  const [steps, setSteps] = useState({ undo: false, redo: false });

  function keepHistory(next: History) {
    history.current = next;
    const now = { undo: next.past.length > 0, redo: next.future.length > 0 };
    if (now.undo !== steps.undo || now.redo !== steps.redo) setSteps(now);
  }

  /** The text changed to `text`, by typing or by a command: kept in the history, then passed on. */
  function changeText(text: string, kind: 'type' | 'command') {
    keepHistory(recordChange(history.current, { text: value, selection: selection.current }, text, kind, Date.now()));
    onChangeText(text);
  }

  /** Shows an earlier (or undone) state, with its cursor. */
  function show(state: Snapshot) {
    selection.current = state.selection;
    onChangeText(state.text);
    setForcedSelection(state.selection);
  }

  function applyEdit(edit: Edit) {
    changeText(edit.text, 'command');
    selection.current = edit.selection;
    setForcedSelection(edit.selection);
  }

  /** A command's change of the text; null: it can't be used where the cursor is. */
  function runEdit(edit: Edit | null) {
    if (edit) {
      applyEdit(edit);
      return;
    }
    toast('That can’t be used inside a table');
    // The menu had the cursor: back to where it was.
    setForcedSelection({ ...selection.current });
  }

  /** "Link to a note": opens the note picker, for the words selected now (if any). */
  function startLink() {
    const { start, end } = selection.current;
    const picked = value.slice(Math.min(start, end), Math.max(start, end));
    dismissKeyboard();
    setLinking({ words: picked.trim() && !picked.includes('\n') ? toPlainText(withoutMarks(picked)).trim() || null : null });
  }

  function applyTool(tool: Tool) {
    if (tool === LINK_TOOL) {
      startLink();
      return;
    }
    runEdit(editNote(value, selection.current, tool.apply, tool.inTable));
  }

  function undo() {
    const step = undoStep(history.current, { text: value, selection: selection.current });
    if (!step) return;
    keepHistory(step.history);
    show(step.show);
  }

  function redo() {
    const step = redoStep(history.current, { text: value, selection: selection.current });
    if (!step) return;
    keepHistory(step.history);
    show(step.show);
  }

  /** A computer's keyboard shortcut in the text (Ctrl+B, Ctrl+Z…). */
  function shortcut(key: EditorShortcut): boolean {
    if (key === 'escape') return false;
    if (key === 'undo') undo();
    else if (key === 'redo') redo();
    else runEdit(editNote(value, selection.current, (t, s) => wrapSelection(t, s, key === 'bold' ? '**' : key === 'italic' ? '*' : '__'), 'style'));
    return true;
  }

  /** The note picked for a link: made of the selected words, or put at the cursor. */
  function linkTo(picked: PickedNote) {
    setLinking(null);
    runEdit(editNote(value, selection.current, (t, s) => insertNoteLink(t, s, picked.title, picked.section), 'words'));
    onSheetClosed?.();
  }

  /** Spoken words go where the cursor was (or at the end, if the box was never touched). */
  function addSpoken(spoken: string) {
    setSpeaking(false);
    if (placed.current) runEdit(editNote(value, selection.current, (t, s) => insertSpoken(t, s, spoken, voice || 'text'), 'words'));
    else applyEdit(insertSpoken(value, null, spoken, voice || 'text'));
    onSheetClosed?.();
  }

  const startVoice =
    voice && canOfferVoice()
      ? () => {
          dismissKeyboard();
          setSpeaking(true);
        }
      : null;

  return {
    tools: marks ? NOTE_TOOLS : TOOLS,
    applyTool,
    /** Changes the text and the cursor as a command does (one step to undo); null: the command can't be used there. */
    run: (edit: (text: string, selection: Selection) => Edit | null) => runEdit(edit(value, selection.current)),
    /** Puts in a change already made to the text, as a command does: the table editor's rows, columns and sizes. */
    applyEdit,
    startLink,
    /** Where the cursor (or selection) is now. */
    selection: () => selection.current,
    undo,
    redo,
    shortcut,
    canUndo: steps.undo,
    canRedo: steps.redo,
    /** Opens voice typing; null when it can't be offered here. */
    startVoice,
    /** For the TextInput: its text, and where the cursor is. */
    inputProps: {
      value,
      onChangeText: (text: string) => changeText(text, 'type'),
      selection: forcedSelection,
      onSelectionChange: (e: { nativeEvent: { selection: Selection } }) => {
        selection.current = e.nativeEvent.selection;
        if (forcedSelection) setForcedSelection(undefined);
      },
      onFocus: () => {
        placed.current = true;
      },
    },
    /** The voice typing sheet and the note picker, to render with the box. */
    sheets: (
      <>
        {voice ? (
          <VoiceSheet
            visible={speaking}
            label={label}
            field={voice}
            onClose={() => {
              setSpeaking(false);
              onSheetClosed?.();
            }}
            onAdd={addSpoken}
          />
        ) : null}
        {marks ? (
          <NoteLinkPicker
            visible={linking !== null}
            exclude={noteId}
            words={linking?.words ?? null}
            onClose={() => {
              setLinking(null);
              onSheetClosed?.();
            }}
            onPick={linkTo}
          />
        ) : null}
      </>
    ),
  };
}

export type RichTextEditor = ReturnType<typeof useRichTextEditor>;
export type { Tool as RichTextTool };

function FormattedBox({ onPress, className, children }: { onPress: () => void; className: string; children: ReactNode }) {
  if (Platform.OS === 'web') return <View className={className}>{children}</View>;
  return (
    <Pressable onPress={onPress} accessible={false} className={className}>
      {children}
    </Pressable>
  );
}

/**
 * A text box with a formatting toolbar (headings, bold, underline, highlight, lists, tables), voice
 * typing and a preview.
 */
export function RichTextInput({
  value,
  onChangeText,
  placeholder,
  accent,
  label = 'Answer',
  compact = false,
  voice = 'text',
  marks = false,
  noteId = null,
  rendered = false,
}: Props) {
  const colors = useColors();
  const minHeight = compact ? 'min-h-20' : 'min-h-32';
  const editor = useRichTextEditor({ value, onChangeText, label, voice, marks, noteId });
  const [focused, setFocused] = useState(false);
  const [preview, setPreview] = useState(false);
  // Formatted as it is typed: no preview needed.
  const native = rendered && richEditorAvailable;
  const nativeInput = useRef<RichEditorHandle>(null);
  const editorLook = useEditorLook();
  // The note's look in the app's colours: its words in ink, list markers in the box's accent.
  const look = useMemo(
    () => ({ ...editorLook, text: colors.ink, accent: accent ?? colors.primary, page: colors.card, secondary: colors.faint }),
    [editorLook, colors.ink, colors.primary, colors.card, colors.faint, accent],
  );

  return (
    <View
      className="overflow-hidden rounded-xl"
      style={{ borderWidth: 1.5, borderColor: focused ? (accent ?? colors.primary) : colors.line }}
    >
      <View {...KEEPS_FOCUS} className="flex-row items-center border-b border-line bg-surface">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="px-1" keyboardShouldPersistTaps="always">
          {editor.tools.map((tool) => (
            <Pressable
              key={tool.label}
              onPress={() => editor.applyTool(tool)}
              disabled={preview && !native}
              accessibilityRole="button"
              accessibilityLabel={tool.label}
              className={`h-11 w-10 items-center justify-center rounded-lg active:bg-line ${preview && !native ? 'opacity-40' : ''}`}
            >
              <MaterialCommunityIcons name={tool.icon} size={scaled(30)} color={colors.ink} />
            </Pressable>
          ))}
        </ScrollView>
        {editor.startVoice ? (
          <Pressable
            onPress={editor.startVoice}
            accessibilityRole="button"
            accessibilityLabel={`Voice typing: ${label}`}
            className="h-11 w-10 items-center justify-center rounded-lg active:bg-line"
          >
            <MaterialCommunityIcons name="microphone-outline" size={scaled(28)} color={colors.primary} />
          </Pressable>
        ) : null}
        {native ? null : (
          <Pressable
            onPress={() => setPreview((p) => !p)}
            accessibilityRole="switch"
            accessibilityLabel="Preview"
            accessibilityState={{ checked: preview }}
            className={`mx-1 flex-row items-center gap-1 rounded-full border px-2.5 py-1.5 ${preview ? 'border-primary bg-primary' : 'border-line bg-card'}`}
          >
            <MaterialCommunityIcons name={preview ? 'pencil-outline' : 'eye-outline'} size={scaled(24)} color={preview ? colors.white : colors.primary} />
            <Text className={`text-xs font-bold ${preview ? 'text-white' : 'text-primary'}`}>{preview ? 'Edit' : 'Preview'}</Text>
          </Pressable>
        )}
      </View>

      {native ? (
        // A tap anywhere in the box puts the cursor in it, also below the text. (On the web the box
        // itself is that tall, and Enter in it would press a button around it.)
        <FormattedBox onPress={() => void nativeInput.current?.focus()} className={`${minHeight} bg-card px-4 py-3`}>
          <RichEditor
            ref={nativeInput}
            value={value}
            selection={editor.inputProps.selection}
            onSelectionChange={editor.inputProps.onSelectionChange}
            onChangeText={editor.inputProps.onChangeText}
            onFocus={() => {
              editor.inputProps.onFocus();
              setFocused(true);
            }}
            onBlur={() => setFocused(false)}
            onShortcut={editor.shortcut}
            onEdit={editor.applyEdit}
            look={look}
            fontSize={12 * DEVICE_SCALE}
            minHeight={Platform.OS === 'web' ? (compact ? 40 : 64) : undefined}
            placeholder={placeholder}
            placeholderColor={colors.faint}
            accessibilityLabel={label}
          />
        </FormattedBox>
      ) : preview ? (
        <View className={`${minHeight} bg-card px-4 py-3`}>
          <RichTextPreview value={value} />
        </View>
      ) : (
        <TextInput
          {...editor.inputProps}
          placeholder={placeholder}
          placeholderTextColor={colors.faint}
          multiline
          textAlignVertical="top"
          onFocus={() => {
            editor.inputProps.onFocus();
            setFocused(true);
          }}
          onBlur={() => setFocused(false)}
          accessibilityLabel={label}
          style={NO_WEB_FOCUS_RING}
          className={`${minHeight} bg-card px-4 py-3 text-base text-ink`}
        />
      )}
      {editor.sheets}
    </View>
  );
}

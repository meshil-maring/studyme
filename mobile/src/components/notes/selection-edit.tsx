import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, Text, TextInput, View, type TextStyle } from 'react-native';

import { Button, IconButton, useColors } from '@/components/ui';
import type { Note } from '@/data/types';
import { replaceSelection, selectionSource, type ReaderSelection } from '@/lib/selection';

// The pop-up that opens from "Edit" on the reader's selection bar: the selected words, as they are
// written in the note (with their formatting marks), for the student to change in place.

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

export function SelectionEditSheet({
  note,
  selection,
  onClose,
  onChange,
}: {
  note: Note;
  /** The selected text; the pop-up shows while there is one. */
  selection: ReaderSelection | null;
  onClose: () => void;
  /** The note with the selected text replaced, to save. */
  onChange: (next: Note) => void;
}) {
  return (
    <Modal visible={selection !== null} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        className="flex-1 items-center justify-center bg-black/50 px-4 py-8"
      >
        <Pressable className="absolute inset-0" onPress={onClose} accessibilityLabel="Close" />
        {/* Mounted only while open, so each selection starts fresh. */}
        {selection ? <SelectionEdit note={note} selection={selection} onClose={onClose} onChange={onChange} /> : null}
      </KeyboardAvoidingView>
    </Modal>
  );
}

function SelectionEdit({
  note,
  selection,
  onClose,
  onChange,
}: {
  note: Note;
  selection: ReaderSelection;
  onClose: () => void;
  onChange: (next: Note) => void;
}) {
  const colors = useColors();
  const [source] = useState(() => selectionSource(note, selection));
  const [text, setText] = useState(source ?? selection.text);

  function save() {
    if (text.trim() === (source ?? '').trim()) {
      onClose();
      return;
    }
    const next = replaceSelection(note, selection, text);
    if (next) onChange(next);
    onClose();
  }

  return (
    <View className="max-h-full w-full max-w-lg gap-3 rounded-3xl bg-card p-4 shadow-xl" testID="selection-edit">
      <View className="flex-row items-center gap-3">
        <Text className="flex-1 text-lg font-extrabold text-ink">Edit text</Text>
        <IconButton icon="close" label="Close" onPress={onClose} />
      </View>
      {source === null ? (
        <>
          <Text className="text-sm leading-5 text-ink">
            Couldn&apos;t find the selected text in the note. Try selecting a little less, or edit the whole note instead.
          </Text>
          <Button label="Close" variant="secondary" onPress={onClose} />
        </>
      ) : (
        <>
          <TextInput
            value={text}
            onChangeText={setText}
            accessibilityLabel="Selected text"
            placeholderTextColor={colors.faint}
            multiline
            autoFocus
            textAlignVertical="top"
            style={NO_WEB_FOCUS_RING}
            className="max-h-96 min-h-28 rounded-2xl border border-line bg-page px-3 py-2.5 text-base leading-6 text-ink"
          />
          <View className="flex-row gap-2">
            <Button label="Cancel" variant="secondary" className="flex-1" onPress={onClose} />
            <Button
              label="Save"
              icon="checkmark"
              variant="cta"
              className="flex-1"
              disabled={!text.trim()}
              onPress={save}
            />
          </View>
        </>
      )}
    </View>
  );
}

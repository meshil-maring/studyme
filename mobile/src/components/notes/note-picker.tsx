import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, IconButton, useColors } from '@/components/ui';
import { SearchBox } from '@/components/ui/search-box';
import { listNotesInside } from '@/data/notes';
import type { Note } from '@/data/types';

/** Pick one note: the most recent first, or search by title. */
export function NotePicker({
  visible,
  title,
  onClose: close,
  onPick,
  only,
  empty = 'No notes yet.',
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  onPick: (note: Note) => void;
  /** Lists only the notes this keeps (e.g. only handwritten ones). */
  only?: (note: Note) => boolean;
  /** What to say when there is no note to pick at all. */
  empty?: string;
}) {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const [notes, setNotes] = useState<Note[]>([]);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (visible) void listNotesInside(db, null).then(setNotes);
  }, [db, visible]);

  // Each time it opens, the search starts empty.
  const onClose = () => {
    setQuery('');
    close();
  };

  const listed = only ? notes.filter(only) : notes;
  const q = query.trim().toLowerCase();
  const shown = (q ? listed.filter((n) => n.title.toLowerCase().includes(q)) : listed).slice(0, 50);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable className="flex-1 bg-black/40" onPress={onClose} accessibilityLabel="Close" />
      <View className="max-h-[75%] gap-3 rounded-t-3xl bg-card p-4" style={{ paddingBottom: insets.bottom + 16 }}>
        <View className="flex-row items-center">
          <Text className="flex-1 text-lg font-extrabold text-ink">{title}</Text>
          <IconButton icon="close" label="Close" onPress={onClose} />
        </View>
        <SearchBox value={query} onChangeText={setQuery} placeholder="Search note titles" compact />
        <ScrollView keyboardShouldPersistTaps="handled">
          {shown.length === 0 ? (
            <Text className="px-2 py-6 text-center text-sm text-muted">{q ? 'No notes found.' : empty}</Text>
          ) : null}
          {shown.map((note) => (
            <Pressable
              key={note.id}
              onPress={() => {
                setQuery('');
                onPick(note);
              }}
              accessibilityRole="button"
              className="flex-row items-center gap-3 rounded-xl px-2 py-3 active:bg-surface"
            >
              <Icon
                name={note.style === 'handwritten' ? 'brush-outline' : note.style === 'cornell' ? 'reader-outline' : 'document-text-outline'}
                size={20}
                color={colors.primary}
              />
              <Text className="flex-1 text-base text-ink" numberOfLines={1}>
                {note.title || 'Untitled'}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

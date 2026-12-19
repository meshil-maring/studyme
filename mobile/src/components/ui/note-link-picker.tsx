import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, IconButton, useColors } from '@/components/ui';
import { SearchBox } from '@/components/ui/search-box';
import { listAllFolders, pathFromFolders } from '@/data/folders';
import { getNote, listNoteTitles, type NoteTitle } from '@/data/notes';
import type { Note } from '@/data/types';
import { bodyWithoutTitle, noteSections } from '@/lib/notes';

/** What a link goes to: a note, by its title, and maybe a section in it. */
export type PickedNote = { title: string; section: string | null };

type Choice = NoteTitle & { path: string };

/** The sections a link can go to in a note: a plain note's headings (the top two levels). */
function linkSections(note: Note): string[] {
  if (note.style !== 'plain') return [];
  return noteSections(bodyWithoutTitle(note.body, note.title)).flatMap((s) => (s.heading ? [s.heading] : []));
}

/**
 * Picks one of the student's notes for a link to it (searchable, most recently changed first), or
 * a section of one (the button at the end of its row). Slides up from the bottom.
 */
export function NoteLinkPicker({
  visible,
  exclude = null,
  words = null,
  onClose,
  onPick,
}: {
  visible: boolean;
  /** The note the link goes in: not offered. */
  exclude?: string | null;
  /** The selected words the link is made of, if any. */
  words?: string | null;
  onClose: () => void;
  onPick: (picked: PickedNote) => void;
}) {
  const db = useSQLiteContext();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [query, setQuery] = useState('');
  // The note whose sections are listed (null while they load).
  const [inside, setInside] = useState<{ note: Choice; sections: string[] | null } | null>(null);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    Promise.all([listNoteTitles(db), listAllFolders(db)])
      .then(([notes, folders]) => {
        if (cancelled) return;
        const byId = new Map(folders.map((f) => [f.id, f]));
        setChoices(
          notes
            .filter((n) => n.id !== exclude)
            .map((n) => ({
              ...n,
              path: pathFromFolders(byId, n.folderId)
                .map((c) => c.name)
                .join(' › '),
            })),
        );
      })
      .catch(() => {
        if (!cancelled) setChoices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [db, visible, exclude]);

  // Each time it opens, it starts from the list of notes.
  const reset = () => {
    setQuery('');
    setInside(null);
  };
  const close = () => {
    reset();
    onClose();
  };
  const pick = (picked: PickedNote) => {
    reset();
    onPick(picked);
  };
  const openSections = (note: Choice) => {
    setInside({ note, sections: null });
    getNote(db, note.id)
      .then((full) => setInside((was) => (was?.note.id === note.id ? { note, sections: full ? linkSections(full) : [] } : was)))
      .catch(() => setInside((was) => (was?.note.id === note.id ? { note, sections: [] } : was)));
  };

  const q = query.trim().toLowerCase();
  const shown = (choices ?? []).filter((c) => !q || c.title.toLowerCase().includes(q) || c.path.toLowerCase().includes(q)).slice(0, 100);
  const lead = words ? `"${words.length > 40 ? `${words.slice(0, 39)}…` : words}" will open the note you pick.` : null;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <Pressable className="flex-1 bg-black/40" onPress={close} accessibilityLabel="Close" />
      <View className="max-h-[80%] gap-3 rounded-t-3xl bg-card p-4" style={{ paddingBottom: insets.bottom + 16 }}>
        <View className="flex-row items-center">
          {inside ? <IconButton icon="arrow-back" label="Back to the notes" onPress={() => setInside(null)} /> : null}
          <Text className="flex-1 text-lg font-extrabold text-ink" numberOfLines={1}>
            {inside ? inside.note.title || 'Untitled' : 'Link to a note'}
          </Text>
          <IconButton icon="close" label="Close" onPress={close} />
        </View>

        {inside ? (
          <ScrollView>
            <Row icon="document-text-outline" title="The whole note" onPress={() => pick({ title: inside.note.title, section: null })} />
            {inside.sections === null ? <Text className="py-6 text-center text-sm text-muted">Loading…</Text> : null}
            {inside.sections?.length === 0 ? (
              <Text className="py-4 text-center text-sm text-muted">This note has no sections (headings) to link to.</Text>
            ) : null}
            {(inside.sections ?? []).map((section, i) => (
              <Row key={`${i}-${section}`} icon="return-down-forward-outline" title={section} onPress={() => pick({ title: inside.note.title, section })} />
            ))}
          </ScrollView>
        ) : (
          <>
            {lead ? <Text className="text-sm text-muted">{lead}</Text> : null}
            <SearchBox value={query} onChangeText={setQuery} placeholder="Search your notes" compact />
            <ScrollView keyboardShouldPersistTaps="handled">
              {choices === null ? <Text className="py-6 text-center text-sm text-muted">Loading…</Text> : null}
              {choices !== null && shown.length === 0 ? (
                <Text className="py-6 text-center text-sm text-muted">{q ? 'No note found.' : 'You have no other notes yet.'}</Text>
              ) : null}
              {shown.map((c) => (
                <View key={c.id} className="flex-row items-center">
                  <View className="flex-1">
                    <Row
                      icon="document-text-outline"
                      title={c.title || 'Untitled'}
                      detail={c.path}
                      disabled={!c.title.trim()}
                      onPress={() => pick({ title: c.title, section: null })}
                    />
                  </View>
                  {c.title.trim() ? (
                    <Pressable
                      onPress={() => openSections(c)}
                      accessibilityRole="button"
                      accessibilityLabel={`Link to a section of ${c.title}`}
                      hitSlop={4}
                      className="h-11 w-11 items-center justify-center rounded-xl active:bg-surface"
                    >
                      <Icon name="list-outline" size={20} color={colors.muted} />
                    </Pressable>
                  ) : null}
                </View>
              ))}
            </ScrollView>
          </>
        )}
      </View>
    </Modal>
  );
}

function Row({
  icon,
  title,
  detail,
  disabled = false,
  onPress,
}: {
  icon: 'document-text-outline' | 'return-down-forward-outline';
  title: string;
  detail?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      className={`flex-row items-center gap-3 rounded-xl px-2 py-3 active:bg-surface ${disabled ? 'opacity-40' : ''}`}
    >
      <Icon name={icon} size={20} color={colors.primary} />
      <View className="flex-1">
        <Text className="text-base text-ink" numberOfLines={1}>
          {title}
        </Text>
        {detail ? (
          <Text className="text-xs text-muted" numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

import { useQuery } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';
import { ActivityIndicator, Alert, Platform, ScrollView, Text, View } from 'react-native';

import { AiBadge } from '@/components/notes/folder-browser';
import { FolderPicker } from '@/components/notes/folder-picker';
import { Button, EmptyState, Icon, plural, useColors, type IconName } from '@/components/ui';
import { parseQuestions } from '@/lib/note-tabs';
import { bodyWithoutTitle, toPlainText } from '@/lib/rich-text';
import type { FileNote, FileTab } from '@/lib/studyme-file';
import { parseTabQuiz } from '@/lib/tab-quiz';
import { importedMessage, importIntoFolder } from '@/services/note-import';
import { fetchSharedNote } from '@/services/shares-api';

// A note someone shared by link (studyme://shared/<code>, or <web app>/shared/<code>): what it
// holds, and saving a copy in the student's notes. The copy is the student's own: it doesn't
// change when the shared note does.

const TAB_ICONS: Record<FileTab['kind'], IconName> = {
  key_points: 'list-outline',
  qa: 'help-circle-outline',
  quiz: 'checkmark-done-outline',
  custom: 'albums-outline',
};

/** "12 questions" for a Q&A or Quiz tab, else nothing. */
function tabCount(tab: FileTab): string | null {
  if (tab.kind === 'qa') return plural(parseQuestions(tab.body).length, 'question');
  if (tab.kind === 'quiz') return plural(parseTabQuiz(tab.body).questions.length, 'question');
  return null;
}

/** The start of the note's text, to recognise it by. */
function excerpt(note: FileNote): string {
  if (note.style === 'handwritten') return 'A handwritten note.';
  const text = note.style === 'cornell' ? [...note.rows.map((r) => `${r.cue}\n${r.notes}`), note.summary].join('\n') : bodyWithoutTitle(note.body, note.title);
  return toPlainText(text).replace(/\n{3,}/g, '\n\n').trim().slice(0, 600);
}

function tell(title: string, message: string) {
  if (Platform.OS === 'web') window.alert(`${title}\n\n${message}`);
  else Alert.alert(title, message);
}

export default function SharedNoteScreen() {
  const { token, folderId } = useLocalSearchParams<{ token: string; folderId?: string }>();
  const db = useSQLiteContext();
  const colors = useColors();
  const shared = useQuery({ queryKey: ['shared-note', token], queryFn: () => fetchSharedNote(token), retry: 1 });
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save(target: string | null) {
    setPicking(false);
    setSaving(true);
    setProblem(null);
    try {
      // Fetched again: the links to its pictures only work for a short while.
      const file = await fetchSharedNote(token);
      const result = await importIntoFolder(db, file, target);
      if (result.noteIds.length === 0) throw new Error('There was nothing to save.');
      router.replace({ pathname: '/note/[id]', params: { id: result.noteIds[0] } });
      if (result.skippedFiles > 0) tell('Note saved', importedMessage(file, result));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Couldn't save the note. Try again.");
      setSaving(false);
    }
  }

  const note = shared.data?.notes[0] ?? null;

  return (
    <>
      <Stack.Screen options={{ title: 'Shared note' }} />
      {shared.isLoading ? (
        <View className="flex-1 items-center justify-center gap-3 bg-page">
          <ActivityIndicator color={colors.primary} size="large" />
          <Text className="text-base text-muted">Opening the shared note…</Text>
        </View>
      ) : !note ? (
        <View className="flex-1 bg-page">
          <EmptyState
            icon="link-outline"
            title="Can't open this link"
            text={shared.error instanceof Error ? shared.error.message : 'There is no note at this link.'}
            action={
              <View className="w-full max-w-xs gap-2">
                <Button label="Try again" icon="refresh" onPress={() => void shared.refetch()} />
                <Button label="Go to my notes" variant="secondary" onPress={() => router.replace('/notes')} />
              </View>
            }
          />
        </View>
      ) : (
        <ScrollView className="flex-1 bg-page" contentContainerClassName="w-full max-w-2xl self-center gap-4 px-5 pb-10 pt-4">
          <View className="gap-3 rounded-3xl border border-line bg-card p-5">
            <Text className="text-xs font-bold uppercase tracking-wide text-muted">Shared with you</Text>
            <Text className="text-2xl font-extrabold text-ink">{note.title}</Text>
            {note.createdBy ? (
              <View className="flex-row">
                <AiBadge by={note.createdBy} />
              </View>
            ) : null}
            {excerpt(note) ? (
              <Text className="text-base leading-6 text-muted" numberOfLines={8}>
                {excerpt(note)}
              </Text>
            ) : null}
          </View>

          <View className="gap-1.5">
            <Text className="px-1 text-xs font-bold uppercase tracking-wide text-muted">{"What's in it"}</Text>
            <View className="overflow-hidden rounded-2xl bg-surface">
              {[
                { key: 'note', icon: 'document-text-outline' as const, label: note.style === 'handwritten' ? 'The handwritten note' : 'The note' },
                ...note.tabs.map((tab, i) => ({ key: `tab-${i}`, icon: TAB_ICONS[tab.kind], label: tab.title || 'Tab', detail: tabCount(tab) })),
                ...(note.files.length > 0 ? [{ key: 'files', icon: 'images-outline' as const, label: plural(note.files.length, 'picture') }] : []),
                ...(note.pages.length > 0 ? [{ key: 'pages', icon: 'brush-outline' as const, label: 'Handwriting' }] : []),
              ].map(({ key, ...part }, i) => (
                <View key={key}>
                  {i > 0 ? <View className="ml-11 h-px bg-line" /> : null}
                  <Part {...part} />
                </View>
              ))}
            </View>
          </View>

          {problem ? (
            <View accessibilityLiveRegion="polite" className="flex-row items-start gap-2 rounded-2xl bg-alert/10 px-3 py-2.5">
              <Icon name="alert-circle-outline" size={20} color={colors.alert} />
              <Text className="flex-1 text-sm font-medium text-alert">{problem}</Text>
            </View>
          ) : null}

          <Button
            label={saving ? 'Saving…' : 'Save to my notes'}
            icon="download-outline"
            variant="cta"
            disabled={saving}
            onPress={() => (folderId ? void save(folderId) : setPicking(true))}
          />
          <Text className="px-1 text-center text-sm text-muted">
            The copy is yours to change. It stays as it is when the person who shared it changes theirs.
          </Text>
        </ScrollView>
      )}

      <FolderPicker
        visible={picking}
        title="Save the note in…"
        verb="Save in"
        currentFolderId=""
        movingFolderIds={[]}
        onClose={() => setPicking(false)}
        onPick={(target) => void save(target)}
      />
    </>
  );
}

function Part({ icon, label, detail }: { icon: IconName; label: string; detail?: string | null }) {
  const colors = useColors();
  return (
    <View className="flex-row items-center gap-3 px-3 py-2.5">
      <Icon name={icon} size={20} color={colors.primary} />
      <Text className="flex-1 text-base font-medium text-ink" numberOfLines={1}>
        {label}
      </Text>
      {detail ? <Text className="text-sm text-muted">{detail}</Text> : null}
    </View>
  );
}

import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { Button, EmptyState, useColors } from '@/components/ui';
import { findLinkedNote, getNote } from '@/data/notes';
import { readNoteLink } from '@/lib/rich-text';

// A note link that was tapped ("[[1990 history]]", lib/rich-text.ts): finds the note it names and
// opens it in place of this screen, at the section it names. When there is no such note (it was
// renamed or deleted, or not written yet), says so and offers to make it, in the folder of the note
// the link is in.

/** URL: /note-link?to=<title, maybe "#" and a section>&from=<the note the link is in>. */
export default function NoteLinkScreen() {
  const { to = '', from } = useLocalSearchParams<{ to?: string; from?: string }>();
  const db = useSQLiteContext();
  const colors = useColors();
  const [missing, setMissing] = useState<{ title: string; folderId: string | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const found = await findLinkedNote(db, to, from ?? null);
      if (cancelled) return;
      if (found) {
        router.replace({ pathname: '/note/[id]', params: { id: found.note.id, ...(found.section ? { section: found.section } : {}) } });
        return;
      }
      const fromNote = from ? await getNote(db, from) : null;
      if (!cancelled) setMissing({ title: readNoteLink(to).link.note || to.trim(), folderId: fromNote?.folderId ?? null });
    })();
    return () => {
      cancelled = true;
    };
  }, [db, to, from]);

  if (!missing) {
    return (
      <View className="flex-1 items-center justify-center bg-page">
        <Stack.Screen options={{ title: '' }} />
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  return (
    <View className="flex-1 justify-center bg-page">
      <Stack.Screen options={{ title: 'Note link' }} />
      <EmptyState
        icon="document-text-outline"
        title={missing.title ? `No note called "${missing.title}"` : 'No note to open'}
        text="The link names a note you don't have: it may have been renamed or deleted, or not written yet."
        action={
          <View className="w-full max-w-xs gap-3">
            {missing.title ? (
              <Button
                label="Write this note"
                icon="create-outline"
                onPress={() =>
                  router.replace({
                    pathname: '/note-editor',
                    params: { title: missing.title, ...(missing.folderId ? { folderId: missing.folderId } : {}) },
                  })
                }
              />
            ) : null}
            <Button label="Go back" variant="secondary" onPress={() => router.back()} />
          </View>
        }
      />
    </View>
  );
}

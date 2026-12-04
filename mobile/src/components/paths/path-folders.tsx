import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';

import { FolderPicker } from '@/components/notes/folder-picker';
import { FolderTrail } from '@/components/notes/folder-trail';
import { getFolder, getFolderPath } from '@/data/folders';
import { getNote, moveNotes } from '@/data/notes';
import { createPathFolder, movePathFolder, PATHS_FOLDER } from '@/data/path-lessons';
import type { FolderCrumb } from '@/data/types';
import type { LearningPath } from '@/lib/paths';

const problem = (e: unknown) => (e instanceof Error ? e.message : 'Could not move it. Please try again.');

/**
 * Where a path's lessons are kept in Notes, like a folder on a computer, with a way to move the
 * whole folder (every lesson in it) into another folder.
 */
export function PathFolder({ path, onMoved }: { path: LearningPath; onMoved?: () => void }) {
  const db = useSQLiteContext();
  const [crumbs, setCrumbs] = useState<FolderCrumb[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const folder = path.folderId ? await getFolder(db, path.folderId) : null;
    return folder ? getFolderPath(db, folder.id) : [];
  }, [db, path.folderId]);
  useEffect(() => {
    let live = true;
    void load().then((c) => live && setCrumbs(c));
    return () => {
      live = false;
    };
  }, [load]);

  if (crumbs === null) return null;
  const made = crumbs.length > 0;

  async function move(parentId: string | null) {
    setPicking(false);
    setError(null);
    try {
      if (made) await movePathFolder(db, path.id, parentId);
      else await createPathFolder(db, path.id, parentId);
      onMoved?.();
      setCrumbs(await load());
    } catch (e) {
      setError(problem(e));
    }
  }

  return (
    <View className="gap-2">
      <FolderTrail
        label="Lessons folder"
        crumbs={crumbs}
        extra={made ? undefined : `${PATHS_FOLDER} › ${path.title}`}
        onMove={() => setPicking(true)}
        moveLabel={made ? 'Move folder' : 'Choose folder'}
      />
      <Text className="px-1 text-xs text-muted">
        {made
          ? 'Each stage has its own folder with its lessons inside. Move it anywhere in Notes; the path keeps finding it.'
          : 'Made when the first lesson is written. Choose where it goes, or leave it in Learning paths.'}
      </Text>
      {error ? <Text className="px-1 text-sm text-alert">{error}</Text> : null}
      <FolderPicker
        visible={picking}
        title={made ? 'Move the lessons folder into…' : 'Keep the lessons in…'}
        verb={made ? 'Move into' : 'Keep in'}
        currentFolderId={made ? (crumbs.at(-2)?.id ?? null) : ''}
        movingFolderIds={made ? [crumbs.at(-1)!.id] : []}
        onClose={() => setPicking(false)}
        onPick={(id) => void move(id)}
      />
    </View>
  );
}

/** Where one lesson note is saved, with a way to move just that note into another folder. */
export function LessonLocation({ noteId }: { noteId: string }) {
  const db = useSQLiteContext();
  const [place, setPlace] = useState<{ folderId: string | null; crumbs: FolderCrumb[] } | null>(null);
  const [picking, setPicking] = useState(false);

  const load = useCallback(async () => {
    const note = await getNote(db, noteId);
    return note ? { folderId: note.folderId, crumbs: await getFolderPath(db, note.folderId) } : null;
  }, [db, noteId]);
  useEffect(() => {
    let live = true;
    void load().then((p) => live && setPlace(p));
    return () => {
      live = false;
    };
  }, [load]);

  if (!place) return null;
  return (
    <>
      <FolderTrail label="Lesson saved in" crumbs={place.crumbs} onMove={() => setPicking(true)} />
      <FolderPicker
        visible={picking}
        title="Move this lesson into…"
        verb="Move into"
        currentFolderId={place.folderId}
        movingFolderIds={[]}
        onClose={() => setPicking(false)}
        onPick={(folderId) => {
          setPicking(false);
          void moveNotes(db, [noteId], folderId)
            .then(load)
            .then(setPlace);
        }}
      />
    </>
  );
}

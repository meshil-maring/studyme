import type { SQLiteDatabase } from 'expo-sqlite';

import { AI_AUTHOR } from '@/lib/ai';
import { gradeRun, runnableLanguage } from '@/lib/code-runner';
import type { GeneratedExercise, Runner } from '@/lib/path-practice';
import type { PathExercise } from '@/lib/paths';

import { createFolder, getFolder } from './folders';
import { createNoteTab, listNoteTabs, updateNoteTab } from './note-tabs';
import { createNote, getNote, updateNote } from './notes';
import { addExercises, deleteExercise, getNode, getPath, setExerciseSpec, setNodeState, updateNode, updatePath } from './paths';

// A learning path's lessons are ordinary notes, so they open in the reader with its tabs,
// highlights and the study assistant, and stay when the path is deleted. They live in a folder
// "Learning paths" → <path title>, made the first time a lesson is saved.

export const PATHS_FOLDER = 'Learning paths';

/** The path's folder for its lessons, made if it isn't there (or was deleted). */
export async function pathFolder(db: SQLiteDatabase, pathId: string): Promise<string> {
  const path = await getPath(db, pathId);
  if (!path) throw new Error('That learning path no longer exists.');
  if (path.folderId && (await getFolder(db, path.folderId))) return path.folderId;
  const parent = await db.getFirstAsync<{ id: string }>(
    'SELECT id FROM folders WHERE parent_id IS NULL AND name = ? AND deleted_at IS NULL ORDER BY created_at LIMIT 1',
    PATHS_FOLDER,
  );
  const parentId = parent?.id ?? (await createFolder(db, { parentId: null, name: PATHS_FOLDER }));
  const folderId = await createFolder(db, { parentId, name: path.title });
  await updatePath(db, pathId, { folderId });
  return folderId;
}

/**
 * Saves a topic's lesson as its note (a new one, or the topic's note rewritten, e.g. "explain it
 * more simply"), with its key points as the note's Key points tab. Opening a lesson starts the
 * topic; it never completes it, let alone masters it.
 */
export async function saveLesson(db: SQLiteDatabase, nodeId: string, lesson: { body: string; keyPoints: string[] }): Promise<string> {
  const node = await getNode(db, nodeId);
  if (!node) throw new Error('That topic no longer exists.');
  const keyPoints = lesson.keyPoints.map((k) => `- ${k}`).join('\n');

  let noteId = node.noteId && (await getNote(db, node.noteId)) ? node.noteId : null;
  if (noteId) {
    await updateNote(db, noteId, { title: node.title, style: 'plain', body: lesson.body });
    const tab = (await listNoteTabs(db, noteId)).find((t) => t.kind === 'key_points');
    if (tab) await updateNoteTab(db, tab.id, { body: keyPoints });
    else if (keyPoints) await createNoteTab(db, noteId, { kind: 'key_points', title: 'Key points', body: keyPoints, createdBy: AI_AUTHOR });
  } else {
    const folderId = await pathFolder(db, node.pathId);
    noteId = await createNote(db, folderId, { title: node.title, style: 'plain', body: lesson.body, createdBy: AI_AUTHOR });
    if (keyPoints) await createNoteTab(db, noteId, { kind: 'key_points', title: 'Key points', body: keyPoints, createdBy: AI_AUTHOR });
    await updateNode(db, nodeId, { noteId });
  }
  if (node.state === 'not_started') await setNodeState(db, nodeId, 'in_progress');
  return noteId;
}

/** Saves checked exercises for a topic (see lib/path-practice.ts verifyExercises). */
export async function saveGeneratedExercises(db: SQLiteDatabase, nodeId: string, exercises: GeneratedExercise[]): Promise<string[]> {
  const node = await getNode(db, nodeId);
  if (!node) throw new Error('That topic no longer exists.');
  return addExercises(
    db,
    node.pathId,
    nodeId,
    exercises.map((e) => ({ kind: e.kind, title: e.title, prompt: e.prompt, language: e.language, spec: e.spec, difficulty: e.difficulty })),
  );
}

/** A coding exercise saved without being run: by an AI app (ChatGPT, Claude) through the connector. */
export const needsCheck = (x: PathExercise) => x.kind === 'coding' && x.spec.verified === undefined;

/**
 * Coding exercises an AI app saved through StudyMeAI's connector arrive unchecked: the server can't
 * run code. Before the student sees them, each solution is run against its tests here, as the app
 * does for its own (lib/path-practice.ts verifyExercises): one that passes is marked checked, one
 * that fails is removed, and a language the app can't run is marked "AI review only". If the code
 * sandbox isn't working (e.g. offline), they are left to check next time rather than removed.
 */
export async function checkSavedExercises(db: SQLiteDatabase, exercises: PathExercise[], runner: Runner): Promise<{ kept: number; removed: number; pending: number }> {
  const done = { kept: 0, removed: 0, pending: 0 };
  for (const x of exercises.filter(needsCheck)) {
    const language = runnableLanguage(x.language);
    const tests = x.spec.tests ?? [];
    if (!language) {
      await setExerciseSpec(db, x.id, { ...x.spec, verified: false });
      done.kept++;
      continue;
    }
    if (!x.spec.solution || tests.length === 0) {
      await deleteExercise(db, x.id);
      done.removed++;
      continue;
    }
    try {
      const outcome = await runner.run({ language, code: x.spec.solution, inputs: tests.map((t) => t.input) });
      if (!outcome.ok && !(await runner.run({ language, code: '', inputs: ['1 + 1'] })).ok) {
        done.pending++; // the sandbox itself isn't running
        continue;
      }
      if (outcome.ok && gradeRun(tests, outcome).passed) {
        await setExerciseSpec(db, x.id, { ...x.spec, verified: true });
        done.kept++;
      } else {
        await deleteExercise(db, x.id);
        done.removed++;
      }
    } catch {
      done.pending++;
    }
  }
  return done;
}

import type { SQLiteDatabase } from 'expo-sqlite';

import { AI_AUTHOR } from '@/lib/ai';
import { gradeRun, runnableLanguage } from '@/lib/code-runner';
import type { GeneratedExercise, Runner } from '@/lib/path-practice';
import type { PathExercise, PathNode } from '@/lib/paths';

import { createFolder, findFolderByName, getFolder, moveFolders } from './folders';
import { createNoteTab, listNoteTabs, updateNoteTab } from './note-tabs';
import { createNote, getNote, updateNote } from './notes';
import { addExercises, deleteExercise, getNode, getPath, listExercises, listNodes, setExerciseSpec, setNodeState, updateNode, updatePath } from './paths';

// A learning path's lessons are ordinary notes, so they open in the reader with its tabs,
// highlights and the study assistant, and stay when the path is deleted. They live in folders,
// like files: <where the student chose, or "Learning paths"> → <path title> → "1. <stage>" → the
// lesson notes. The path's folder can be moved anywhere in Notes; the path follows it by id.

export const PATHS_FOLDER = 'Learning paths';

/** A folder name free in `parentId`: the name, or "name (2)", "name (3)"… */
async function freeName(db: SQLiteDatabase, parentId: string | null, name: string): Promise<string> {
  const base = name.trim().slice(0, 80) || 'Learning path';
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base} (${n})`;
    if (!(await findFolderByName(db, parentId, candidate))) return candidate;
  }
}

/**
 * Makes the path's folder in `parentId` (null = the top of Notes), named after the path. Used when
 * the student chose where its lessons go; otherwise it is made in "Learning paths" when needed.
 */
export async function createPathFolder(db: SQLiteDatabase, pathId: string, parentId: string | null): Promise<string> {
  const path = await getPath(db, pathId);
  if (!path) throw new Error('That learning path no longer exists.');
  const folderId = await createFolder(db, { parentId, name: await freeName(db, parentId, path.title) });
  await updatePath(db, pathId, { folderId });
  return folderId;
}

/** The path's folder for its lessons, made if it isn't there (or was deleted). */
export async function pathFolder(db: SQLiteDatabase, pathId: string): Promise<string> {
  const path = await getPath(db, pathId);
  if (!path) throw new Error('That learning path no longer exists.');
  if (path.folderId && (await getFolder(db, path.folderId))) return path.folderId;
  const parentId = (await findFolderByName(db, null, PATHS_FOLDER))?.id ?? (await createFolder(db, { parentId: null, name: PATHS_FOLDER }));
  return createPathFolder(db, pathId, parentId);
}

/** The folder for a topic's lesson: its stage's folder ("1. Basics") inside the path's folder. */
export async function lessonFolder(db: SQLiteDatabase, node: PathNode): Promise<string> {
  const folderId = await pathFolder(db, node.pathId);
  const nodes = await listNodes(db, node.pathId);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let stage: PathNode | undefined = node;
  while (stage && stage.kind !== 'stage') stage = stage.parentId ? byId.get(stage.parentId) : undefined;
  if (!stage) return folderId;
  const stages = nodes.filter((n) => n.kind === 'stage');
  const name = `${stages.indexOf(stage) + 1}. ${stage.title.trim().slice(0, 70) || 'Stage'}`;
  return (await findFolderByName(db, folderId, name))?.id ?? (await createFolder(db, { parentId: folderId, name }));
}

/**
 * Moves the path's folder (with every lesson in it) into another folder (null = the top of Notes).
 * Throws FolderNameTakenError when a folder there already has its name.
 */
export async function movePathFolder(db: SQLiteDatabase, pathId: string, parentId: string | null): Promise<void> {
  await moveFolders(db, [await pathFolder(db, pathId)], parentId);
}

/**
 * Saves a topic's lesson as its note (a new one, or the topic's note rewritten, e.g. "explain it
 * more simply"), with its key points as the note's Key points tab. Opening a lesson starts the
 * topic; it never completes it, let alone masters it. `createdBy`: who wrote it, when that isn't
 * StudyMe AI (an answer pasted from another AI).
 */
export async function saveLesson(
  db: SQLiteDatabase,
  nodeId: string,
  lesson: { body: string; keyPoints: string[] },
  createdBy: string = AI_AUTHOR,
): Promise<string> {
  const node = await getNode(db, nodeId);
  if (!node) throw new Error('That topic no longer exists.');
  const keyPoints = lesson.keyPoints.map((k) => `- ${k}`).join('\n');

  let noteId = node.noteId && (await getNote(db, node.noteId)) ? node.noteId : null;
  if (noteId) {
    await updateNote(db, noteId, { title: node.title, style: 'plain', body: lesson.body });
    const tab = (await listNoteTabs(db, noteId)).find((t) => t.kind === 'key_points');
    // A lesson without key points (another AI left them out) keeps the ones there are.
    if (tab && keyPoints) await updateNoteTab(db, tab.id, { body: keyPoints });
    else if (keyPoints) await createNoteTab(db, noteId, { kind: 'key_points', title: 'Key points', body: keyPoints, createdBy });
  } else {
    const folderId = await lessonFolder(db, node);
    noteId = await createNote(db, folderId, { title: node.title, style: 'plain', body: lesson.body, createdBy });
    if (keyPoints) await createNoteTab(db, noteId, { kind: 'key_points', title: 'Key points', body: keyPoints, createdBy });
    await updateNode(db, nodeId, { noteId });
  }
  if (node.state === 'not_started') await setNodeState(db, nodeId, 'in_progress');
  return noteId;
}

/**
 * Saves checked exercises for a topic (see lib/path-practice.ts verifyExercises). Ones it has already
 * are left out: asking again for exercises still being written gets the same ones twice.
 */
export async function saveGeneratedExercises(db: SQLiteDatabase, nodeId: string, exercises: GeneratedExercise[]): Promise<string[]> {
  const node = await getNode(db, nodeId);
  if (!node) throw new Error('That topic no longer exists.');
  const same = (e: { title: string; prompt: string }) => JSON.stringify([e.title.trim(), e.prompt.trim()]);
  const has = new Set((await listExercises(db, { nodeId })).map(same));
  return addExercises(
    db,
    node.pathId,
    nodeId,
    exercises.filter((e) => !has.has(same(e))).map((e) => ({ kind: e.kind, title: e.title, prompt: e.prompt, language: e.language, spec: e.spec, difficulty: e.difficulty })),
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

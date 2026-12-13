// Undo and redo for what AI changed in a note or one of its tabs: a passage rewritten, the whole note
// replaced, a tab's points or questions, handwriting typed out. The buttons are in
// components/notes/note-ai-bar.tsx. Kept in memory only: closing the app keeps the changes as they are.
//
// It starts with a change by AI. After that the student's own changes in the reader (a highlight, an
// edited passage) are steps too, so undoing the AI's change never takes theirs along unseen. Text
// changed anywhere else (the note editor, another device) ends it: a step is only taken when the
// text is still what this left it as, so nothing written since is ever overwritten.
import type { SQLiteDatabase } from 'expo-sqlite';
import { useSyncExternalStore } from 'react';

import { getNoteTab, updateNoteTab } from '@/data/note-tabs';
import { deleteNoteImage, getNote, textWithoutImage, updateNote, type NoteText } from '@/data/notes';
import type { NoteAttachment } from '@/data/types';

/** The text being changed: a note's own, or one of its tabs'. */
export type EditTarget = { noteId: string; tabId: string | null };

/** Each version is the text as saved: a tab's body, or a note's NoteText as JSON. The title isn't part of it. */
type History = {
  target: EditTarget;
  /** Earlier versions, the latest last. */
  past: string[];
  /** The text as the last change or step left it. */
  now: string;
  /** Versions undone, the next to redo last. */
  future: string[];
};

/** How many steps are kept for a note. */
const MAX_STEPS = 20;

let histories: Record<string, History> = {};
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const keyOf = ({ noteId, tabId }: EditTarget) => (tabId ? `${noteId}/${tabId}` : noteId);

function set(target: EditTarget, history: Omit<History, 'target'> | null) {
  const next = { ...histories };
  if (history) next[keyOf(target)] = { target, ...history };
  else delete next[keyOf(target)];
  histories = next;
  for (const l of listeners) l();
}

/** One thing at a time: each reads the text the one before it left. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = last.then(work);
  last = next.catch(() => {});
  return next;
}

/** The text as it is saved now; null when the note or tab is gone. */
async function read(db: SQLiteDatabase, { noteId, tabId }: EditTarget): Promise<string | null> {
  if (tabId) return (await getNoteTab(db, tabId))?.body ?? null;
  const note = await getNote(db, noteId);
  if (!note) return null;
  const text: NoteText = { style: note.style, body: note.body, rows: note.rows, summary: note.summary };
  return JSON.stringify(text);
}

async function write(db: SQLiteDatabase, { noteId, tabId }: EditTarget, version: string): Promise<void> {
  if (tabId) return updateNoteTab(db, tabId, { body: version });
  const note = await getNote(db, noteId);
  if (note) await updateNote(db, noteId, { title: note.title, ...(JSON.parse(version) as NoteText) });
}

/**
 * Makes a change with `save`, and keeps the text from before it to go back to. The student's own
 * changes are only kept once there is a change by AI to undo.
 */
export function changeWithUndo<T>(db: SQLiteDatabase, target: EditTarget, by: 'ai' | 'student', save: () => Promise<T>): Promise<T> {
  if (by === 'student' && !histories[keyOf(target)]) return save();
  return inTurn(async () => {
    const before = await read(db, target);
    const result = await save();
    const after = await read(db, target);
    if (before === null || after === null || before === after) return result;
    const history = histories[keyOf(target)];
    // Changed somewhere else in between: what was kept no longer leads here.
    const follows = history?.now === before;
    if (by === 'student' && !follows) set(target, null);
    else set(target, { past: [...(follows ? history.past : []), before].slice(-MAX_STEPS), now: after, future: [] });
    return result;
  });
}

/** `changed`: the text was changed somewhere else since, so nothing was done and the steps are gone. */
export type StepResult = 'done' | 'nothing' | 'changed';

/** Undoes the last change, or redoes the last one undone. */
export function stepEdit(db: SQLiteDatabase, target: EditTarget, way: 'undo' | 'redo'): Promise<StepResult> {
  return inTurn(async () => {
    const history = histories[keyOf(target)];
    const to = (way === 'undo' ? history?.past : history?.future)?.at(-1);
    if (!history || to === undefined) return 'nothing';
    if ((await read(db, target)) !== history.now) {
      set(target, null);
      return 'changed';
    }
    await write(db, target, to);
    const now = (await read(db, target)) ?? to;
    set(
      target,
      way === 'undo'
        ? { past: history.past.slice(0, -1), now, future: [...history.future, history.now] }
        : { past: [...history.past, history.now], now, future: history.future.slice(0, -1) },
    );
    return 'done';
  });
}

/** Keeps the text as it is: nothing more to undo or redo. */
export function forgetEdits(target: EditTarget) {
  if (histories[keyOf(target)]) set(target, null);
}

/** Forgets the steps of a note's texts that were changed somewhere else, e.g. in the note editor or by a sync. */
export async function checkEdits(db: SQLiteDatabase, noteId: string): Promise<void> {
  if (!Object.values(histories).some((h) => h.target.noteId === noteId)) return;
  await inTurn(async () => {
    for (const { target, now } of Object.values(histories)) {
      if (target.noteId === noteId && (await read(db, target)) !== now) set(target, null);
    }
  });
}

/**
 * Takes an image off the note. It leaves the versions kept for undo too, so going back to one never
 * brings back the line of a picture that is gone.
 */
export function deleteImageFromNote(db: SQLiteDatabase, noteId: string, image: Pick<NoteAttachment, 'id' | 'remoteKey'>): Promise<void> {
  return inTurn(async () => {
    const target: EditTarget = { noteId, tabId: null };
    const history = histories[noteId];
    const current = history ? (await read(db, target)) === history.now : false;
    await deleteNoteImage(db, noteId, image);
    if (!history) return;
    const now = current ? await read(db, target) : null;
    const without = (version: string) => JSON.stringify(textWithoutImage(JSON.parse(version) as NoteText, image));
    set(target, now === null ? null : { past: history.past.map(without), now, future: history.future.map(without) });
  });
}

/** Whether there is something to undo and redo; null when AI changed nothing here. */
export function useEdits(target: EditTarget): { canUndo: boolean; canRedo: boolean } | null {
  const get = () => histories[keyOf(target)] ?? null;
  const history = useSyncExternalStore(subscribe, get, get);
  return history ? { canUndo: history.past.length > 0, canRedo: history.future.length > 0 } : null;
}

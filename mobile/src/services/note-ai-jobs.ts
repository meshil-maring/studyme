// AI working on a note in the background: what the student asked about selected text in the reader
// (components/ai/selection-ai.tsx), and what the note's AI assistant writes (app/note-ai.tsx). The
// request lives here, outside any screen, so the pop-up can be closed, or the screen left, while it
// runs: the note shows it as being worked on, then ready (components/notes/note-ai-bar.tsx). Kept in
// memory only (closing the app drops it), and the note changes only when the student says so.
//
// More questions for a Q&A tab have their own (services/question-writer.ts), shown in that tab.
import { useMemo, useSyncExternalStore } from 'react';

import type { ReaderSelection } from '@/lib/selection';
import { AiRequestError, runAi, type AiUsage, type EnhanceMode, type SelectionAnswer } from '@/services/ai-api';

type Common = {
  id: number;
  noteId: string;
  /** The tab it was asked from; null = the note itself. */
  tabId: string | null;
  status: 'working' | 'ready' | 'failed';
  error: string | null;
};

/** Something asked about selected text. */
export type AskJob = Common & {
  kind: 'ask';
  selection: ReaderSelection;
  /** In the student's words: "make it short". */
  request: string;
  answer: SelectionAnswer | null;
};

export type WriteTask = { kind: 'enhance'; mode: EnhanceMode } | { kind: 'key_points' } | { kind: 'questions' };

/** A new version of the note, or a tab made from it. */
export type WriteJob = Common & {
  kind: 'write';
  task: WriteTask;
  /** What the student asked for besides, and how many, to show again on the screen. */
  instructions: string;
  count: number;
  /** The note's text as the AI was given it, to tell when the note has changed since. */
  source: string;
  body: string | null;
};

export type NoteAiJob = AskJob | WriteJob;
type OnUsage = (usage: AiUsage | undefined) => void;

let jobs: NoteAiJob[] = [];
let lastId = 0;
const listeners = new Set<() => void>();

function set(next: NoteAiJob[]) {
  jobs = next;
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getJobs = () => jobs;

/** Waits for the answer; one that comes after the job was cleared is dropped. */
async function finish(id: number, work: Promise<{ usage: AiUsage; done: Partial<AskJob> | Partial<WriteJob> }>, onUsage?: OnUsage) {
  const settle = (patch: Partial<AskJob> | Partial<WriteJob>) => {
    if (jobs.some((j) => j.id === id)) set(jobs.map((j) => (j.id === id ? ({ ...j, ...patch } as NoteAiJob) : j)));
  };
  try {
    const { usage, done } = await work;
    onUsage?.(usage);
    settle({ ...done, status: 'ready' });
  } catch (e) {
    if (e instanceof AiRequestError) onUsage?.(e.usage);
    settle({ status: 'failed', error: e instanceof Error ? e.message : 'Something went wrong. Please try again.' });
  }
}

/** Asks about selected text; returns the job's id. The answer lands in the job whatever is open. */
export function startAsking(
  { noteId, tabId, selection, request, title, body }: Pick<AskJob, 'noteId' | 'tabId' | 'selection' | 'request'> & { title: string; body?: string },
  onUsage?: OnUsage,
): number {
  const id = ++lastId;
  set([...jobs, { kind: 'ask', id, noteId, tabId, selection, request, status: 'working', answer: null, error: null }]);
  const work = runAi('ask_selection', { title, body, passage: selection.text, request }).then(({ usage, cached: _cached, ...answer }) => ({
    usage,
    done: { answer: answer as SelectionAnswer },
  }));
  void finish(id, work, onUsage);
  return id;
}

/**
 * Starts writing a new version of the note, or a tab from it. One at a time for a note: starting
 * again takes the place of the one before.
 */
export function startWriting(
  {
    noteId,
    tabId,
    task,
    instructions,
    count,
    request,
  }: Pick<WriteJob, 'noteId' | 'tabId' | 'task' | 'instructions' | 'count'> & { request: { title: string; body: string; instructions?: string } },
  onUsage?: OnUsage,
): number {
  const id = ++lastId;
  const others = jobs.filter((j) => j.kind !== 'write' || j.noteId !== noteId);
  set([...others, { kind: 'write', id, noteId, tabId, task, instructions, count, source: request.body, status: 'working', body: null, error: null }]);
  const answer =
    task.kind === 'enhance'
      ? runAi('enhance_note', { ...request, mode: task.mode })
      : task.kind === 'key_points'
        ? runAi('key_points', request)
        : runAi('questions', { ...request, count });
  void finish(id, Promise.resolve(answer).then(({ usage, body }) => ({ usage, done: { body } })), onUsage);
  return id;
}

/** Done with it: used, seen, or thrown away. */
export function clearNoteAiJob(id: number) {
  if (jobs.some((j) => j.id === id)) set(jobs.filter((j) => j.id !== id));
}

/** The note's new version or tab being written, or written and not saved yet. */
export function getWriteJob(noteId: string): WriteJob | null {
  return jobs.find((j): j is WriteJob => j.kind === 'write' && j.noteId === noteId) ?? null;
}

/** Everything AI is doing, or has done, for the note; kept up to date. Oldest first. */
export function useNoteAiJobs(noteId: string): NoteAiJob[] {
  const all = useSyncExternalStore(subscribe, getJobs, getJobs);
  return useMemo(() => all.filter((j) => j.noteId === noteId), [all, noteId]);
}

export function useWriteJob(noteId: string | null): WriteJob | null {
  const get = () => (noteId ? getWriteJob(noteId) : null);
  return useSyncExternalStore(subscribe, get, get);
}

export function useAskJob(id: number | null): AskJob | null {
  const get = () => jobs.find((j): j is AskJob => j.kind === 'ask' && j.id === id) ?? null;
  return useSyncExternalStore(subscribe, get, get);
}

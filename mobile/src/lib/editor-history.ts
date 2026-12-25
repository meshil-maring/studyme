// Undo and redo for a text box: what the text was (and where the cursor was) before each change.
//
// Typing is kept in steps, as in a word processor: letters typed close together are one step, and
// a new line or a pause starts the next. A formatting command is always a step of its own.

import type { Selection } from '@/lib/rich-text';

/** The text and where the cursor (or selection) was in it. */
export type Snapshot = { text: string; selection: Selection };

export type History = {
  /** Earlier states, oldest first. */
  past: Snapshot[];
  /** States undone, the next to redo last. */
  future: Snapshot[];
  /** When the typing step now being added to was last typed in; null when the next change starts a new step. */
  typedAt: number | null;
};

/** How many steps back can be undone. */
export const HISTORY_LIMIT = 200;
/** A pause in typing this long (ms) starts a new step. */
export const TYPING_PAUSE_MS = 1000;

export const emptyHistory = (): History => ({ past: [], future: [], typedAt: null });

const lineBreaks = (text: string) => text.split('\n').length;

/**
 * The history after the text changed from `before` to `after`: by typing (joined to the step being
 * typed, unless it paused or started a new line) or by a command (a step of its own).
 */
export function recordChange(history: History, before: Snapshot, after: string, kind: 'type' | 'command', now: number): History {
  if (before.text === after) return history;
  const typing = kind === 'type';
  const joins =
    typing && history.typedAt !== null && now - history.typedAt < TYPING_PAUSE_MS && lineBreaks(after) <= lineBreaks(before.text);
  if (joins) return { past: history.past, future: [], typedAt: now };
  const past = [...history.past, before];
  return { past: past.length > HISTORY_LIMIT ? past.slice(past.length - HISTORY_LIMIT) : past, future: [], typedAt: typing ? now : null };
}

/** One step back from `current`: the state to show and the history after it; null when there is nothing to undo. */
export function undoStep(history: History, current: Snapshot): { history: History; show: Snapshot } | null {
  const show = history.past.at(-1);
  if (!show) return null;
  return { history: { past: history.past.slice(0, -1), future: [...history.future, current], typedAt: null }, show };
}

/** One step forward again; null when nothing was undone. */
export function redoStep(history: History, current: Snapshot): { history: History; show: Snapshot } | null {
  const show = history.future.at(-1);
  if (!show) return null;
  return { history: { past: [...history.past, current], future: history.future.slice(0, -1), typedAt: null }, show };
}

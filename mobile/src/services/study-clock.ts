import { useSyncExternalStore } from 'react';

// The learning-path session under way, if any. While it runs, study on the same path anywhere in
// the app (its topic screen, the lesson note, its quiz, exercises, its flashcards) adds to it, so
// the session's time is everything done for the path, counted once (see data/study-time.ts).

type Active = {
  sessionId: string;
  pathId: string;
  /** Seconds saved to it since it started counting here. */
  seconds: number;
  /** Screens counting time for it right now, and since when (not saved yet). */
  running: Map<string, number>;
};

let active: Active | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const l of listeners) l();
};

/** Starts counting for a session (or keeps counting, if it is the one already running). */
export function startPathSession(session: { id: string; pathId: string }) {
  if (active?.sessionId === session.id) return;
  active = { sessionId: session.id, pathId: session.pathId, seconds: 0, running: new Map() };
  changed();
}

/**
 * Stops counting (the session was finished). Returns the seconds saved to it; time screens
 * were still counting is saved after this as study outside the session, so nothing counts twice.
 */
export function endPathSession(sessionId: string): number {
  if (active?.sessionId !== sessionId) return 0;
  const seconds = Math.floor(active.seconds);
  active = null;
  changed();
  return seconds;
}

/** The session id the time was added to, when study on `pathId` belongs to the running session. */
export function creditPathSession(pathId: string, seconds: number): string | null {
  if (!active || active.pathId !== pathId || seconds <= 0) return null;
  active.seconds += seconds;
  changed();
  return active.sessionId;
}

/** A screen studying `pathId` started (since = now) or stopped (null) counting time not saved yet. */
export function setRunning(tracker: string, pathId: string | null, since: number | null) {
  if (!active) return;
  if (since === null || pathId !== active.pathId) active.running.delete(tracker);
  else active.running.set(tracker, since);
}

/** The running session's time, including what screens are counting right now. */
export function liveSeconds(now: number = Date.now()): number {
  if (!active) return 0;
  let seconds = active.seconds;
  for (const since of active.running.values()) seconds += Math.max(0, (now - since) / 1000);
  return Math.floor(seconds);
}

export function activePathSession(): { sessionId: string; pathId: string } | null {
  return active ? { sessionId: active.sessionId, pathId: active.pathId } : null;
}

/** The id of the session under way, re-rendering when it changes. */
export function useActivePathSession(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => active?.sessionId ?? null,
    () => active?.sessionId ?? null,
  );
}

/** For tests. */
export function resetStudyClock() {
  active = null;
  changed();
}

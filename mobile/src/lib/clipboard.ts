// What was copied or cut, until it is pasted. Kept in memory: it is for moving around the
// app, not something to bring back after a restart.
import { useSyncExternalStore } from 'react';

export type ClipMode = 'copy' | 'cut';

export type Clip =
  | { type: 'notes'; mode: ClipMode; folderIds: string[]; noteIds: string[] }
  | { type: 'cards'; mode: ClipMode; cardIds: string[] };

let clip: Clip | null = null;
const listeners = new Set<() => void>();

export function setClip(next: Clip | null): void {
  clip = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => clip;

export function useClip(): Clip | null {
  return useSyncExternalStore(subscribe, read, read);
}

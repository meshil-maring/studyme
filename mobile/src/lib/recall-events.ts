// Tells whoever listens that a card's "Recall me" time was set or taken away on this device, so the
// in-app reminder (components/notifications/recall-keeper.tsx) can plan its next one straight away.

const listeners = new Set<() => void>();

export function recallsChanged(): void {
  for (const listener of listeners) listener();
}

/** Calls `listener` on each change; returns the way to stop. */
export function onRecallsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

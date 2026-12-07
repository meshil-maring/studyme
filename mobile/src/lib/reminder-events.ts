// Tells whoever listens that a Calendar reminder was added, changed, ticked off, snoozed or deleted
// on this device, so the in-app reminder (components/notifications/reminder-keeper.tsx) can plan
// its next one straight away. Like lib/recall-events.ts for "Recall me".

const listeners = new Set<() => void>();

export function remindersChanged(): void {
  for (const listener of listeners) listener();
}

/** Calls `listener` on each change; returns the way to stop. */
export function onRemindersChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

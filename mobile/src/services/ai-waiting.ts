// AI requests the server is still answering, sent again by services/ai-api.ts (runAi) until their
// answer comes. Kept here, outside any screen, so the screen that shows the request as being worked
// on (AiWorking in components/ai/ai-parts.tsx) can say so.
import { useSyncExternalStore } from 'react';

import type { AiAction } from '@/services/ai-api';

type Waiting = { action: AiAction; message: string };

let waiting: Waiting[] = [];
const listeners = new Set<() => void>();

function set(next: Waiting[]) {
  waiting = next;
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Says a request of this action is still being answered, in the server's words, until the function it returns is called. */
export function startWaiting(action: AiAction, message: string): () => void {
  const entry: Waiting = { action, message };
  set([...waiting, entry]);
  return () => set(waiting.filter((w) => w !== entry));
}

/** The server's message while a request of this action is still being answered; null the rest of the time. */
export function useStillAnswering(action: AiAction): string | null {
  const get = () => waiting.find((w) => w.action === action)?.message ?? null;
  return useSyncExternalStore(subscribe, get, get);
}

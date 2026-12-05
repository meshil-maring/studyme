// Writing more practice questions for a Q&A tab in the background. The AI request lives here,
// outside any screen, so the student can go back to the tab while it runs: the tab shows the
// questions as being written, then ready to check. One job per tab; kept in memory only (closing
// the app drops it, and nothing is saved until the student adds the questions to the tab).
import { useSyncExternalStore } from 'react';

import { AiRequestError, runAi, type AiUsage } from '@/services/ai-api';

export type QuestionJob = {
  tabId: string;
  status: 'writing' | 'ready' | 'failed';
  /** How many were asked for. */
  count: number;
  /** What the student asked for besides, to show again on the screen. */
  instructions: string;
  /** The new questions, in the tab's "Q: … / A: …" form, once written. */
  body: string | null;
  error: string | null;
};

let jobs: Record<string, QuestionJob> = {};
const runs = new Map<string, number>();
let runId = 0;
const listeners = new Set<() => void>();

function set(tabId: string, job: QuestionJob | null) {
  const next = { ...jobs };
  if (job) next[tabId] = job;
  else delete next[tabId];
  jobs = next;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function getQuestionJob(tabId: string): QuestionJob | null {
  return jobs[tabId] ?? null;
}

/** The tab's job, kept up to date as it runs. */
export function useQuestionJob(tabId: string | null | undefined): QuestionJob | null {
  return useSyncExternalStore(
    subscribe,
    () => (tabId ? (jobs[tabId] ?? null) : null),
    () => (tabId ? (jobs[tabId] ?? null) : null),
  );
}

/** Starts writing (or writing again); the result lands in the job whichever screen is open. */
export function startWritingQuestions(
  tabId: string,
  request: { title: string; body: string; count: number; instructions?: string },
  { shownInstructions, onUsage }: { shownInstructions: string; onUsage?: (usage: AiUsage | undefined) => void },
) {
  const id = ++runId;
  // Asking again for the same: new questions, not the saved answer.
  const fresh = jobs[tabId] !== undefined;
  runs.set(tabId, id);
  set(tabId, { tabId, status: 'writing', count: request.count, instructions: shownInstructions, body: null, error: null });
  void (async () => {
    try {
      const result = await runAi('questions', request, { fresh });
      onUsage?.(result.usage);
      const job = jobs[tabId];
      if (runs.get(tabId) === id && job) set(tabId, { ...job, status: 'ready', body: result.body });
    } catch (e) {
      if (e instanceof AiRequestError) onUsage?.(e.usage);
      const job = jobs[tabId];
      if (runs.get(tabId) === id && job) {
        set(tabId, { ...job, status: 'failed', error: e instanceof Error ? e.message : 'Something went wrong. Please try again.' });
      }
    }
  })();
}

/** Done with it: the questions were added, or the student threw them away. */
export function clearQuestionJob(tabId: string) {
  runs.delete(tabId);
  set(tabId, null);
}

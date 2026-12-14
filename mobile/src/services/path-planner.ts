// Planning a new learning path's roadmap in the background. The AI request lives here, outside any
// screen, so the student can leave "New learning path" while it runs: the Learning paths screen
// shows it as planning, then ready to review. One plan at a time; kept in memory only (closing the
// app drops it, and nothing is saved until the student starts the path).
import { useSyncExternalStore } from 'react';

import type { Note } from '@/data/types';
import type { PathPlan, PlanRequest } from '@/lib/path-plan';
import type { Availability, Level, TargetLevel } from '@/lib/paths';
import { AiRequestError, runAi, type AiUsage } from '@/services/ai-api';

/** Everything the student filled in, to put back when they return to the screen. */
export type PlanDraft = {
  goal: string;
  subject: string;
  level: Level;
  target: TargetLevel;
  availability: Availability;
  weeks: number;
  styleTags: string[];
  styleExtra: string;
  practiceShare: number;
  notify: boolean;
  /** Steps of its topics can be skipped (lib/path-skip.ts). */
  allowSkip: boolean;
  sources: Note[];
  changes: string;
  /** Active paths whose study times this one shares and that give that time to it (the student chose). */
  takeTimeFrom?: string[];
  /** Where the path's lessons folder goes in Notes: undefined = "Learning paths", null = the top. */
  lessonsParentId?: string | null;
};

export type PlanJob = {
  /** Each planning run has its own, so "ready" is news once per run (lib/inbox.ts). */
  id: number;
  draft: PlanDraft;
  status: 'planning' | 'ready' | 'failed';
  label: string;
  /** The latest roadmap; kept when planning again fails. */
  plan: PathPlan | null;
  error: string | null;
};

let job: PlanJob | null = null;
let runId = 0;
const listeners = new Set<() => void>();

function set(next: PlanJob | null) {
  job = next;
  for (const l of listeners) l();
}

export function getPlanJob(): PlanJob | null {
  return job;
}

/** Calls `listener` on every change to the job; returns the way to stop. */
export function subscribePlanJob(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePlanJob(): PlanJob | null {
  return useSyncExternalStore(subscribePlanJob, getPlanJob, getPlanJob);
}

/** Starts planning (or planning again); the result lands in the job whichever screen is open. */
export function startPlanning(
  draft: PlanDraft,
  request: PlanRequest,
  { fresh, onUsage }: { fresh: boolean; onUsage?: (usage: AiUsage | undefined) => void },
) {
  const id = ++runId;
  const plan = job?.plan ?? null;
  set({ id, draft, status: 'planning', label: fresh && plan ? 'Planning it again…' : 'Planning your roadmap…', plan, error: null });
  void (async () => {
    try {
      const result = await runAi('path_plan', request, { fresh });
      onUsage?.(result.usage);
      if (id === runId && job) set({ ...job, status: 'ready', plan: result.plan });
    } catch (e) {
      if (e instanceof AiRequestError) onUsage?.(e.usage);
      if (id === runId && job) set({ ...job, status: 'failed', error: e instanceof Error ? e.message : 'Something went wrong. Please try again.' });
    }
  })();
}

/** Keeps the student's trims of the roadmap (removed topics) and edits to the form. */
export function updatePlanJob(patch: Partial<Pick<PlanJob, 'plan' | 'draft' | 'error'>>) {
  if (job) set({ ...job, ...patch });
}

/** Done with it: the path was started, or the student threw the plan away. */
export function clearPlanJob() {
  runId += 1;
  set(null);
}

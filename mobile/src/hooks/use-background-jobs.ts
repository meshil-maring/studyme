import { useMemo, useSyncExternalStore } from 'react';

import type { BackgroundJobs } from '@/data/notifications';
import { usePlanJob } from '@/services/path-planner';
import { getQuestionJobs, subscribeQuestionJobs } from '@/services/question-writer';

/** AI work running in the background, kept up to date: a roadmap being planned, questions being written. */
export function useBackgroundJobs(): BackgroundJobs {
  const plan = usePlanJob();
  const questions = useSyncExternalStore(subscribeQuestionJobs, getQuestionJobs, getQuestionJobs);
  return useMemo(() => ({ plan, questions }), [plan, questions]);
}

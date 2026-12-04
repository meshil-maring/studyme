import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';

import { useUpdateAiUsage } from '@/components/ai/ai-parts';
import { pathProgress, type PathProgress } from '@/data/path-adapt';
import { getPath, listExerciseAttempts, listExercises, listNodes, listSessions } from '@/data/paths';
import { pathTimeOutsideSessions } from '@/data/study-time';
import type { ExerciseAttempt, LearningPath, PathExercise, PathNode, PathSession } from '@/lib/paths';
import { AiRequestError } from '@/services/ai-api';

export type PathData = {
  path: LearningPath;
  nodes: PathNode[];
  sessions: PathSession[];
  attempts: ExerciseAttempt[];
  exercises: PathExercise[];
  progress: PathProgress;
  /** Study on the path outside its sessions (lesson, quiz, exercises, cards), by day and topic. */
  outside: { day: string; nodeId: string | null; seconds: number }[];
};

/**
 * A learning path with its roadmap, calendar, attempts and progress, read again whenever the
 * screen comes back into view (other screens change them). null = gone; undefined = loading.
 */
export function usePath(pathId: string | undefined) {
  const db = useSQLiteContext();
  const [data, setData] = useState<PathData | null | undefined>(undefined);

  const reload = useCallback(async () => {
    if (!pathId) return setData(null);
    const path = await getPath(db, pathId);
    if (!path) return setData(null);
    const [nodes, sessions, attempts, exercises, progress, outside] = await Promise.all([
      listNodes(db, pathId),
      listSessions(db, pathId),
      listExerciseAttempts(db, { pathId }),
      listExercises(db, { pathId }),
      pathProgress(db, pathId),
      pathTimeOutsideSessions(db, pathId),
    ]);
    setData({ path, nodes, sessions, attempts, exercises, progress, outside });
  }, [db, pathId]);

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  return { data, reload };
}

/**
 * Runs one AI step on a screen: `working` while it runs, the message when it fails, and the
 * daily-requests count kept up to date either way.
 */
export function useAiTask() {
  const updateUsage = useUpdateAiUsage();
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async <T,>(label: string, task: () => Promise<T>): Promise<T | null> => {
      setWorking(label);
      setError(null);
      try {
        const result = await task();
        const usage = (result as { usage?: Parameters<typeof updateUsage>[0] } | null)?.usage;
        if (usage) updateUsage(usage);
        return result;
      } catch (e) {
        if (e instanceof AiRequestError) updateUsage(e.usage);
        setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
        return null;
      } finally {
        setWorking(null);
      }
    },
    [updateUsage],
  );

  return { run, working, error, setError };
}

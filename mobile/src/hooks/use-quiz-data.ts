import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';

import { loadQuizData } from '@/data/quizzes';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import type { QuizData } from '@/lib/quiz-stats';

/** Every quiz and attempt, read again when the screen comes back into view or a sync brings something. Null while loading. */
export function useQuizData(): QuizData | null {
  const db = useSQLiteContext();
  const [data, setData] = useState<QuizData | null>(null);
  const reload = useCallback(() => {
    loadQuizData(db).then(setData, (error: unknown) => {
      console.error('Could not load quizzes:', error);
      setData({ quizzes: [], attempts: [] });
    });
  }, [db]);
  useFocusEffect(reload);
  useReloadAfterSync(reload);
  return data;
}

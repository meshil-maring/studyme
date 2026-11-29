import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';

import { loadStudyData, type StudyData } from '@/data/analytics';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';

/**
 * The study history for a statistics screen, read again when the screen comes back into view
 * or a sync brings something. `data` is null while loading.
 */
export function useStudyData() {
  const db = useSQLiteContext();
  const [data, setData] = useState<StudyData | null>(null);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(() => {
    loadStudyData(db).then(
      (loaded) => {
        setData(loaded);
        setFailed(false);
      },
      (error: unknown) => {
        console.error('Could not load study statistics:', error);
        setFailed(true);
      },
    );
  }, [db]);
  useFocusEffect(reload);
  useReloadAfterSync(reload);

  return { db, data, failed, reload };
}

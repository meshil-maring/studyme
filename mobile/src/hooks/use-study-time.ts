import { useFocusEffect } from 'expo-router';
import type { SQLiteDatabase } from 'expo-sqlite';
import { useCallback } from 'react';
import { AppState } from 'react-native';

import { newEventId } from '@/data/events';
import { recordTime, studyTags, type StudyAbout, type StudyTags } from '@/data/study-time';
import { setRunning } from '@/services/study-clock';

/** The most one visit can count, so a screen left open isn't hours of study. */
export const MAX_VISIT_SECONDS = 30 * 60;
const SAVE_EVERY_MS = 15_000;
/** A visit shorter than this is a glance, not study: it doesn't count (or keep a streak going). */
export const MIN_VISIT_SECONDS = 30;

/**
 * Records the time a screen is studied: while it is on screen and the app is open. A visit
 * shorter than `minSeconds` is a glance and isn't recorded. Keeps no state, so the screen isn't
 * drawn again as time passes. `about` null = nothing to record (e.g. still loading).
 */
export function useStudyTime(db: SQLiteDatabase, about: StudyAbout | null, { minSeconds = MIN_VISIT_SECONDS }: { minSeconds?: number } = {}) {
  // Rebuilt only when what is studied changes, not on every render.
  const key = about ? JSON.stringify(about) : null;
  useFocusEffect(
    useCallback(() => {
      if (!key) return;
      const what = JSON.parse(key) as StudyAbout;
      const visit = newEventId();
      let tags: StudyTags | null = null;
      const tagged = studyTags(db, what).then(
        (t) => (tags = t),
        () => (tags = { pathId: null, nodeId: null }),
      );
      let since: number | null = AppState.currentState === 'background' ? null : Date.now();
      let unsaved = 0; // seconds not written yet
      let counted = 0; // seconds of this visit, up to the cap

      const showRunning = () => setRunning(visit, tags?.pathId ?? null, since);
      void tagged.then(showRunning);

      const collect = () => {
        if (since === null) return;
        const now = Date.now();
        const seconds = Math.max(0, Math.min((now - since) / 1000, MAX_VISIT_SECONDS - counted));
        since = counted + seconds >= MAX_VISIT_SECONDS ? null : now;
        unsaved += seconds;
        counted += seconds;
      };
      const save = () => {
        collect();
        showRunning();
        if (counted < minSeconds || unsaved < 1) return;
        const seconds = Math.floor(unsaved);
        unsaved -= seconds;
        void tagged.then(() => recordTime(db, visit, what, tags!, seconds));
      };

      const timer = setInterval(save, SAVE_EVERY_MS);
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          if (counted < MAX_VISIT_SECONDS) since ??= Date.now();
          showRunning();
        } else {
          save();
          since = null;
          showRunning();
        }
      });
      return () => {
        clearInterval(timer);
        sub.remove();
        save();
        since = null;
        setRunning(visit, null, null);
      };
    }, [db, key, minSeconds]),
  );
}

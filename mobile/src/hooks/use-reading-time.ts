import { useFocusEffect } from 'expo-router';
import type { SQLiteDatabase } from 'expo-sqlite';
import { useCallback } from 'react';
import { AppState } from 'react-native';

import { recordStudyTime } from '@/data/activity';
import { addReadingTime, newEventId } from '@/data/events';

/** A visit shorter than this is a glance, not study: it isn't recorded. */
export const MIN_READING_SECONDS = 30;
/** The most one visit can count, so a note left open isn't hours of study. */
export const MAX_READING_SECONDS = 30 * 60;
const SAVE_EVERY_MS = 15_000;

/**
 * Records the time a note is on screen with the app open. It keeps no state, so the note
 * isn't drawn again while you read.
 */
export function useReadingTime(db: SQLiteDatabase, noteId: string | null) {
  useFocusEffect(
    useCallback(() => {
      if (!noteId) return;
      const visit = newEventId();
      let since: number | null = AppState.currentState === 'background' ? null : Date.now();
      let unsaved = 0; // seconds not written yet
      let counted = 0; // seconds of this visit, up to the cap

      const collect = () => {
        if (since === null) return;
        const now = Date.now();
        const seconds = Math.min((now - since) / 1000, MAX_READING_SECONDS - counted);
        since = now;
        unsaved += seconds;
        counted += seconds;
      };
      const save = () => {
        collect();
        if (counted < MIN_READING_SECONDS || unsaved < 1) return;
        const seconds = Math.floor(unsaved);
        unsaved -= seconds;
        void recordStudyTime(db, seconds);
        void addReadingTime(db, visit, noteId, seconds);
      };

      const timer = setInterval(save, SAVE_EVERY_MS);
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') since ??= Date.now();
        else {
          save();
          since = null;
        }
      });
      return () => {
        clearInterval(timer);
        sub.remove();
        save();
      };
    }, [db, noteId]),
  );
}

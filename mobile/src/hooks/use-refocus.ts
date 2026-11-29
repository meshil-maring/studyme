import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

/**
 * Runs `run` when the screen comes back into view, but not when it first opens or when
 * `run` changes (e.g. on each key press of a search that waits for a pause in typing).
 */
export function useRefocus(run: () => unknown) {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  }, [run]);
  const opened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (opened.current) void latest.current();
      opened.current = true;
    }, []),
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { addHeard, NOTHING_HEARD, readSpeechError, type Heard, type VoiceProblem } from '@/lib/dictation';
import { loadSpeech, speechSupport, type SpeechModule } from '@/services/speech';

/** idle → starting (getting the microphone) → listening → stopping (finishing the last words) → idle. */
export type DictationStatus = 'idle' | 'starting' | 'listening' | 'stopping';

type Session = { id: number; rec: SpeechModule; subscriptions: { remove: () => void }[] };

/** How long Stop waits for the recognizer's last words before letting it go. */
const STOP_WAIT_MS = 5000;

/** Stops the recognizer at once; it may already have stopped by itself. */
function abortQuietly(rec: SpeechModule) {
  try {
    rec.abort();
  } catch {
    // Nothing to stop.
  }
}

/**
 * Voice typing in `lang` (e.g. "hi-IN"). start() listens, filling `heard` as the words come in: the
 * parts the recognizer has finished with and the part it's still working out. stop() finishes the
 * last words; cancel() stops at once, keeping what was heard; clear() forgets it. What went wrong is a
 * `problem` (it can't go on) or a `hint` (try again). Listening stops when the screen closes.
 */
export function useDictation(lang: string) {
  const [status, setStatus] = useState<DictationStatus>('idle');
  const [heard, setHeard] = useState<Heard>(NOTHING_HEARD);
  const [problem, setProblem] = useState<VoiceProblem | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const session = useRef<Session | null>(null);
  // Each start gets a number, so a start that was cancelled while it waited goes no further.
  const runs = useRef(0);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Stops hearing a session's events, once it's over (or given up on). */
  const finish = useCallback((id: number) => {
    const current = session.current;
    if (!current || current.id !== id) return;
    current.subscriptions.forEach((s) => s.remove());
    session.current = null;
    if (stopTimer.current) clearTimeout(stopTimer.current);
    stopTimer.current = null;
    setStatus('idle');
  }, []);

  const start = useCallback(async () => {
    if (session.current) return;
    const support = speechSupport();
    if (support !== 'ok') {
      setProblem(support);
      return;
    }
    const id = ++runs.current;
    setProblem(null);
    setHint(null);
    setStatus('starting');
    try {
      const rec = await loadSpeech();
      if (!rec.isRecognitionAvailable()) {
        setProblem('unavailable');
        setStatus('idle');
        return;
      }
      // Browsers ask for the microphone themselves when listening starts.
      if (Platform.OS !== 'web') {
        const allowed = await rec.requestPermissionsAsync();
        if (runs.current !== id) return;
        if (!allowed.granted) {
          setProblem(allowed.canAskAgain ? 'denied' : 'blocked');
          setStatus('idle');
          return;
        }
      }
      if (runs.current !== id) return;

      const mine = () => session.current?.id === id;
      const hearing = () => setStatus((s) => (s === 'starting' ? 'listening' : s));
      session.current = {
        id,
        rec,
        subscriptions: [
          rec.addListener('start', () => {
            if (mine()) hearing();
          }),
          rec.addListener('result', (event) => {
            if (!mine()) return;
            hearing();
            setHeard((h) => addHeard(h, event.results[0]?.transcript ?? '', event.isFinal));
          }),
          rec.addListener('error', (event) => {
            if (!mine()) return;
            const read = readSpeechError(event.error);
            if (!read) return;
            if ('problem' in read) setProblem(read.problem);
            else setHint(read.hint);
            finish(id);
          }),
          rec.addListener('end', () => finish(id)),
        ],
      };
      rec.start({
        lang,
        interimResults: true,
        // Keeps listening through pauses until Stop (Android 13+, iPhones, browsers; older Android waits long).
        continuous: true,
        maxAlternatives: 1,
        addsPunctuation: true,
        iosTaskHint: 'dictation',
      });
    } catch {
      if (runs.current !== id) return;
      const current = session.current;
      if (current?.id === id) finish(id);
      setProblem('failed');
      setStatus('idle');
    }
  }, [lang, finish]);

  const stop = useCallback(() => {
    const current = session.current;
    if (!current) return;
    setStatus('stopping');
    try {
      current.rec.stop();
    } catch {
      finish(current.id);
      return;
    }
    // Some recognizers never say they've finished: let go after a while.
    stopTimer.current = setTimeout(() => {
      if (session.current?.id !== current.id) return;
      abortQuietly(current.rec);
      finish(current.id);
    }, STOP_WAIT_MS);
  }, [finish]);

  const cancel = useCallback(() => {
    runs.current += 1;
    const current = session.current;
    if (current) {
      finish(current.id);
      abortQuietly(current.rec);
    }
    setStatus('idle');
  }, [finish]);

  const clear = useCallback(() => {
    setHeard(NOTHING_HEARD);
    setHint(null);
  }, []);

  // Closing the screen stops the microphone.
  useEffect(() => cancel, [cancel]);

  return { status, heard, problem, hint, start, stop, cancel, clear };
}

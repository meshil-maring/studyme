import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { useSQLiteContext } from 'expo-sqlite';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { getSetting, setSetting, SETTINGS } from '@/data/settings';
import { DEFAULT_FOCUS_VOLUME, FOCUS_SOUNDS, findFocusSound, parseFocusPrefs, soundFeature, type FocusSound } from '@/lib/focus-sounds';
import { downloadedSoundIds, downloadSound, removeSoundDownload, soundSource } from '@/lib/sound-downloads';
import { isLocked, lockedText } from '@/services/feature-locks';

type FocusSoundState = {
  /** The sound picked (playing or not); the last one used is remembered. */
  sound: FocusSound;
  playing: boolean;
  volume: number;
  /** Plays a sound; picking the one already playing keeps it going. */
  play: (soundId: string) => void;
  stop: () => void;
  /** Play the picked sound, or stop it. */
  toggle: () => void;
  setVolume: (volume: number) => void;
  /** Sounds saved on this phone, which play without internet. The rest stream. */
  downloaded: Set<string>;
  /** Sounds being downloaded now. */
  downloading: Set<string>;
  download: (soundId: string) => Promise<void>;
  removeDownload: (soundId: string) => void;
  /** Why the last sound or download failed (usually no internet), until the next try. */
  error: string | null;
};

const OFFLINE_PLAY = "Couldn't play this sound. Check your internet, or download sounds to play them offline.";
const OFFLINE_DOWNLOAD = "Couldn't download. Check your internet and try again.";

const FocusSoundContext = createContext<FocusSoundState | null>(null);

/**
 * Background sound while studying (rain, noise or calm music), from the music button on the
 * study and note screens. One player for the whole app, so the sound carries on from one
 * screen to the next until you stop it. It never starts by itself when the app opens.
 * Music needs a plan with study music, the rest one with background sounds (Starter and up:
 * lib/focus-sounds.ts soundFeature): a sound the plan doesn't have neither plays nor downloads.
 * One already playing when the plan changes plays on until it's stopped.
 */
export function FocusSoundProvider({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();
  const [soundId, setSoundId] = useState(FOCUS_SOUNDS[0].id);
  const [volume, setVolumeState] = useState(DEFAULT_FOCUS_VOLUME);
  const [playing, setPlaying] = useState(false);
  const player = useRef<AudioPlayer | null>(null);
  const loadedId = useRef<string | null>(null);
  const [downloaded, setDownloaded] = useState<Set<string>>(() => downloadedSoundIds());
  const [downloading, setDownloading] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getSetting(db, SETTINGS.focusSound)
      .then((raw) => {
        // A sound picked before the saved choice was read wins.
        if (cancelled || player.current) return;
        const prefs = parseFocusPrefs(raw);
        setSoundId(prefs.soundId);
        setVolumeState(prefs.volume);
      })
      .catch(() => {}); // keep the defaults if settings can't be read
    return () => {
      cancelled = true;
    };
  }, [db]);

  // Quiet while the app is in the background (the phone's other sounds come first), and back
  // where it was when you return.
  useEffect(() => {
    if (!playing) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') player.current?.play();
      else if (state === 'background') player.current?.pause();
    });
    return () => sub.remove();
  }, [playing]);

  // Let the player go when the app closes.
  useEffect(
    () => () => {
      player.current?.remove();
      player.current = null;
    },
    [],
  );

  const save = useCallback(
    (next: { soundId: string; volume: number }) => {
      setSetting(db, SETTINGS.focusSound, JSON.stringify(next)).catch(() => {});
    },
    [db],
  );

  const play = useCallback(
    (id: string) => {
      const sound = findFocusSound(id);
      if (!sound) return;
      if (isLocked(soundFeature(sound))) {
        setError(lockedText(soundFeature(sound)));
        return;
      }
      setError(null);
      // The saved copy when there is one, else streamed from the website.
      const source = soundSource(sound, downloaded.has(sound.id));
      if (!player.current) {
        player.current = createAudioPlayer(source);
        // A streamed sound fails without internet: say so, and show it stopped.
        player.current.addListener('playbackStatusUpdate', (status) => {
          if (status.error) {
            setError(OFFLINE_PLAY);
            setPlaying(false);
          }
        });
        loadedId.current = source;
      } else if (loadedId.current !== source) {
        player.current.replace(source);
        loadedId.current = source;
      }
      player.current.loop = true;
      player.current.volume = volume;
      player.current.play();
      setSoundId(sound.id);
      setPlaying(true);
      save({ soundId: sound.id, volume });
    },
    [volume, save, downloaded],
  );

  const stop = useCallback(() => {
    player.current?.pause();
    setPlaying(false);
  }, []);

  const toggle = useCallback(() => {
    if (playing) stop();
    else play(soundId);
  }, [playing, play, stop, soundId]);

  const setVolume = useCallback(
    (next: number) => {
      setVolumeState(next);
      if (player.current) player.current.volume = next;
      save({ soundId, volume: next });
    },
    [soundId, save],
  );

  const download = useCallback(async (id: string) => {
    const sound = findFocusSound(id);
    if (!sound) return;
    if (isLocked(soundFeature(sound))) {
      setError(lockedText(soundFeature(sound)));
      return;
    }
    setError(null);
    setDownloading((prev) => new Set(prev).add(id));
    try {
      await downloadSound(sound);
      setDownloaded((prev) => new Set(prev).add(id));
    } catch {
      setError(OFFLINE_DOWNLOAD);
    } finally {
      setDownloading((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }, []);

  const removeDownload = useCallback((id: string) => {
    const sound = findFocusSound(id);
    if (!sound) return;
    // The sound playing keeps its file open on some phones: switch it to streaming first.
    if (player.current && loadedId.current === soundSource(sound, true)) {
      const online = soundSource(sound, false);
      player.current.replace(online);
      loadedId.current = online;
      if (playing) player.current.play();
    }
    removeSoundDownload(sound);
    setDownloaded((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, [playing]);

  const sound = findFocusSound(soundId) ?? FOCUS_SOUNDS[0];
  return (
    <FocusSoundContext.Provider
      value={{
        sound,
        playing,
        volume,
        play,
        stop,
        toggle,
        setVolume,
        downloaded,
        downloading,
        download,
        removeDownload,
        error,
      }}
    >
      {children}
    </FocusSoundContext.Provider>
  );
}

export function useFocusSound(): FocusSoundState {
  const value = useContext(FocusSoundContext);
  if (!value) throw new Error('useFocusSound must be used inside FocusSoundProvider');
  return value;
}

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { createAudioPlayer } from 'expo-audio';
import { router } from 'expo-router';
import { Pressable, Text } from 'react-native';

import { FocusSoundButton } from '@/components/study/focus-sound';
import { getSetting, setSetting } from '@/data/settings';
import { parseFocusPrefs } from '@/lib/focus-sounds';
import { downloadSound, removeSoundDownload } from '@/lib/sound-downloads';
import { FocusSoundProvider, useFocusSound } from '@/providers/focus-sound';
import { PomodoroProvider } from '@/providers/pomodoro';
import { setKnownFeatures } from '@/services/feature-locks';
import type { Plan } from '@/services/plans-api';

const mockDb = {};
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/data/settings', () => ({
  SETTINGS: { focusSound: 'focus_sound', pomodoro: 'pomodoro' },
  getSetting: jest.fn(async () => null),
  setSetting: jest.fn(async () => {}),
}));

// Downloads use the phone's storage: here a saved sound is just a local file name.
jest.mock('@/lib/sound-downloads', () => ({
  CAN_DOWNLOAD_SOUNDS: true,
  downloadedSoundIds: () => new Set(),
  soundSource: (sound: { file: string }, downloaded: boolean) =>
    downloaded ? `file:///sounds/${sound.file}` : `https://studymeai.com/sounds/${sound.file}`,
  downloadSound: jest.fn(async () => {}),
  removeSoundDownload: jest.fn(),
}));

const mockedCreate = jest.mocked(createAudioPlayer);

function lastPlayer() {
  return mockedCreate.mock.results.at(-1)!.value as {
    play: jest.Mock;
    pause: jest.Mock;
    replace: jest.Mock;
    addListener: jest.Mock;
    loop: boolean;
    volume: number;
  };
}

async function openSheet() {
  await render(
    <FocusSoundProvider>
      <PomodoroProvider>
        <FocusSoundButton />
      </PomodoroProvider>
    </FocusSoundProvider>,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Study sounds and timer' }));
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getSetting).mockImplementation(async () => null);
});

describe('parseFocusPrefs', () => {
  it('reads the saved sound and volume', () => {
    expect(parseFocusPrefs('{"soundId":"rain","volume":0.5}')).toEqual({ soundId: 'rain', volume: 0.5 });
  });

  it('falls back to the defaults for missing or bad values', () => {
    const defaults = { soundId: 'calm-pads', volume: 0.3 };
    expect(parseFocusPrefs(null)).toEqual(defaults);
    expect(parseFocusPrefs('not json')).toEqual(defaults);
    expect(parseFocusPrefs('{"soundId":"gone","volume":7}')).toEqual(defaults);
  });
});

describe('Study sounds', () => {
  it('does not play until a sound is picked', async () => {
    await openSheet();
    expect(mockedCreate).not.toHaveBeenCalled();
    expect(screen.getByText('Calm pads')).toBeOnTheScreen();
    expect(screen.getByText('Rain')).toBeOnTheScreen();
  });

  it('plays a sound on a loop, switches sound, and stops', async () => {
    await openSheet();

    await fireEvent.press(screen.getByRole('button', { name: /^Rain/ }));
    const player = lastPlayer();
    expect(player.play).toHaveBeenCalled();
    expect(player.loop).toBe(true);
    expect(player.volume).toBe(0.3);
    expect(screen.getByRole('button', { name: 'Rain, Steady rainfall, playing' })).toBeOnTheScreen();
    expect(setSetting).toHaveBeenLastCalledWith({}, 'focus_sound', '{"soundId":"rain","volume":0.3}');

    // One player for the app: another sound replaces what it plays.
    await fireEvent.press(screen.getByRole('button', { name: /^Brown noise/ }));
    expect(mockedCreate).toHaveBeenCalledTimes(1);
    expect(player.replace).toHaveBeenCalled();

    await fireEvent.press(screen.getByText('Stop'));
    expect(player.pause).toHaveBeenCalled();
    expect(screen.getByText('Play Brown noise')).toBeOnTheScreen();
  });

  it('changes the volume of the sound playing and remembers it', async () => {
    await openSheet();
    await fireEvent.press(screen.getByText('Play Calm pads'));
    await fireEvent.press(screen.getByRole('button', { name: 'Volume 75%' }));
    expect(lastPlayer().volume).toBe(0.75);
    expect(setSetting).toHaveBeenLastCalledWith({}, 'focus_sound', '{"soundId":"calm-pads","volume":0.75}');
  });

  it('starts with the sound and volume used last time', async () => {
    jest.mocked(getSetting).mockImplementation(async (_db, key) =>
      key === 'focus_sound' ? '{"soundId":"soft-keys","volume":0.5}' : null,
    );
    await openSheet();
    await fireEvent.press(await screen.findByText('Play Soft keys'));
    expect(lastPlayer().volume).toBe(0.5);
  });

  it('streams a sound from the website until it is downloaded', async () => {
    await openSheet();
    await fireEvent.press(screen.getByRole('button', { name: /^Rain/ }));
    expect(mockedCreate).toHaveBeenLastCalledWith('https://studymeai.com/sounds/rain.wav');
  });

  it('downloads a sound, plays the saved copy, and removes it', async () => {
    await openSheet();
    await fireEvent.press(screen.getByRole('button', { name: 'Download Rain for offline' }));
    expect(downloadSound).toHaveBeenCalledWith(expect.objectContaining({ id: 'rain' }));

    await fireEvent.press(await screen.findByRole('button', { name: /^Rain/ }));
    expect(mockedCreate).toHaveBeenLastCalledWith('file:///sounds/rain.wav');

    // Removing the copy of the sound playing switches it back to streaming.
    await fireEvent.press(screen.getByRole('button', { name: 'Remove Rain download' }));
    expect(removeSoundDownload).toHaveBeenCalledWith(expect.objectContaining({ id: 'rain' }));
    expect(lastPlayer().replace).toHaveBeenLastCalledWith('https://studymeai.com/sounds/rain.wav');
    expect(screen.getByRole('button', { name: 'Download Rain for offline' })).toBeOnTheScreen();
  });

  it('says so when a download fails', async () => {
    jest.mocked(downloadSound).mockRejectedValueOnce(new Error('offline'));
    await openSheet();
    await fireEvent.press(screen.getByRole('button', { name: 'Download Rain for offline' }));
    expect(await screen.findByText(/Couldn't download/)).toBeOnTheScreen();
  });

  it('says so and stops when a streamed sound cannot play (no internet)', async () => {
    await openSheet();
    await fireEvent.press(screen.getByRole('button', { name: /^Rain/ }));
    const onStatus = lastPlayer().addListener.mock.calls[0][1] as (status: { error: string | null }) => void;
    await act(async () => onStatus({ error: 'network' }));
    expect(screen.getByText(/Couldn't play this sound/)).toBeOnTheScreen();
    expect(screen.getByText('Play Rain')).toBeOnTheScreen();
  });
});

describe('Study sounds by plan (Starter and up)', () => {
  const SOUNDS = ['themes', 'study_music', 'background_sounds'];
  const plan = (id: string, name: string, features: string[]) => ({ id, name, features }) as unknown as Plan;
  /** The plans, cheapest first, as the server lists them: study music and background sounds from Starter up. */
  const PLANS = [plan('free', 'Free', []), plan('starter', 'Starter', SOUNDS), plan('plus', 'Plus', ['learning_paths', ...SOUNDS])];
  const onPlan = (features: string[], plans: Plan[] = PLANS) => act(() => setKnownFeatures({ features, plans }));

  // While the screen is still there, so the change is wrapped like any other.
  afterEach(() => act(() => setKnownFeatures(null)));

  it('shows them locked on Free, with what they need and the way to the plans; the timer still works', async () => {
    await onPlan([]);
    await openSheet();

    expect(screen.getByText('Study music and background sounds need Starter or higher.')).toBeOnTheScreen();
    const rain = screen.getByRole('button', { name: 'Rain, Steady rainfall, locked' });
    expect(rain).toBeDisabled();
    // A locked tile doesn't answer a tap at all (the player would refuse it anyway, and say so).
    await fireEvent.press(rain);
    expect(mockedCreate).not.toHaveBeenCalled();
    expect(screen.queryByText('Background sounds need Starter or higher.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Calm pads, Slow, warm chords, locked' })).toBeDisabled();
    // Nothing to play or download.
    expect(screen.queryByText('Play Calm pads')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Download Rain for offline' })).toBeNull();
    expect(screen.queryByText('Download all')).toBeNull();
    expect(screen.getByText('Pomodoro timer')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'See plans' }));
    expect(router.push).toHaveBeenCalledWith('/plans');
  });

  it('plays them on Starter as before', async () => {
    await onPlan(SOUNDS);
    await openSheet();
    expect(screen.queryByText(/need Starter/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: /^Rain/ }));
    expect(mockedCreate).toHaveBeenLastCalledWith('https://studymeai.com/sounds/rain.wav');
    expect(screen.getByRole('button', { name: 'Download Calm pads for offline' })).toBeOnTheScreen();
  });

  it('locks only what the plan lacks, each with what it needs', async () => {
    const split = [
      plan('free', 'Free', ['background_sounds']),
      plan('starter', 'Starter', ['background_sounds']),
      plan('plus', 'Plus', ['study_music', 'background_sounds']),
      plan('pro_max', 'Pro Max', ['study_music', 'background_sounds']),
    ];
    await onPlan(['background_sounds'], split);
    await openSheet();
    expect(screen.getByText('Study music needs Plus or higher.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Calm pads, Slow, warm chords, locked' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: /^Rain/ }));
    expect(mockedCreate).toHaveBeenLastCalledWith('https://studymeai.com/sounds/rain.wav');
    // "Download all" is for the sounds the plan has.
    expect(screen.getByRole('button', { name: 'Download all the sounds you can play' })).toBeOnTheScreen();
  });

  it("lets a sound that is playing when the plan changes play on until it's stopped, then not again", async () => {
    await onPlan(SOUNDS);
    await openSheet();
    await fireEvent.press(screen.getByRole('button', { name: /^Rain/ }));
    const player = lastPlayer();

    // The free trial ends.
    await onPlan([]);
    expect(player.pause).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Rain, Steady rainfall, locked, playing' })).toBeOnTheScreen();
    await fireEvent.press(screen.getByText('Stop'));
    expect(player.pause).toHaveBeenCalled();
    expect(screen.queryByText('Play Rain')).toBeNull();
  });

  it("doesn't play or download a sound the plan doesn't have, whoever asks", async () => {
    function Asker() {
      const { play, download, error } = useFocusSound();
      return (
        <>
          <Pressable accessibilityRole="button" accessibilityLabel="Play rain" onPress={() => play('rain')} />
          <Pressable accessibilityRole="button" accessibilityLabel="Download calm pads" onPress={() => void download('calm-pads')} />
          <Text>{error ?? ''}</Text>
        </>
      );
    }
    await onPlan([]);
    await render(
      <FocusSoundProvider>
        <Asker />
      </FocusSoundProvider>,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Play rain' }));
    expect(mockedCreate).not.toHaveBeenCalled();
    expect(screen.getByText('Background sounds need Starter or higher.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Download calm pads' }));
    expect(downloadSound).not.toHaveBeenCalled();
    expect(screen.getByText('Study music needs Starter or higher.')).toBeOnTheScreen();
  });
});

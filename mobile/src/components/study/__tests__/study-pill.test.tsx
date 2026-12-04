import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { FocusSoundButton } from '@/components/study/focus-sound';
import { StudyPill, useHideStudyPill } from '@/components/study/study-pill';
import { getSetting, setSetting } from '@/data/settings';
import { DEFAULT_PILL_POSITION, parsePillPosition, pillTop, snapPill } from '@/lib/study-pill';
import { FocusSoundProvider } from '@/providers/focus-sound';
import { PomodoroProvider } from '@/providers/pomodoro';

const mockDb = {};
jest.mock('expo-sqlite', () => ({ useSQLiteContext: () => mockDb }));
jest.mock('expo-router', () => jest.requireActual('@/test-utils/mock-router').mockRouter);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/data/settings', () => ({
  SETTINGS: { focusSound: 'focus_sound', pomodoro: 'pomodoro', studyPill: 'study_pill' },
  getSetting: jest.fn(async () => null),
  setSetting: jest.fn(async () => {}),
}));
jest.mock('@/lib/sound-downloads', () => ({
  CAN_DOWNLOAD_SOUNDS: false,
  downloadedSoundIds: () => new Set(),
  soundSource: (sound: { file: string }) => `https://studymeai.com/sounds/${sound.file}`,
  downloadSound: jest.fn(async () => {}),
  removeSoundDownload: jest.fn(),
}));

function HidingScreen() {
  useHideStudyPill();
  return <Text>Pen screen</Text>;
}

async function renderApp(extra?: React.ReactNode) {
  await render(
    <FocusSoundProvider>
      <PomodoroProvider>
        {/* The header button, to start things the way a student would. */}
        <FocusSoundButton />
        {extra}
        <StudyPill />
      </PomodoroProvider>
    </FocusSoundProvider>,
  );
}

async function startTimerFromSheet() {
  await fireEvent.press(screen.getByRole('button', { name: 'Study sounds and timer' }));
  await fireEvent.press(screen.getByText(/^Start \d+ min focus$/));
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.mocked(getSetting).mockImplementation(async () => null);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('StudyPill', () => {
  it('shows nothing while the timer and sound are both off', async () => {
    await renderApp();
    expect(screen.queryByTestId('study-pill')).toBeNull();
  });

  it('floats with the time left once the timer starts, and pauses and resumes it', async () => {
    await renderApp();
    await startTimerFromSheet();
    expect(screen.getByTestId('study-pill')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Study timer and sounds: Focus .* left$/ })).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Pause timer' }));
    expect(screen.getByRole('button', { name: /^Study timer and sounds: .* left, paused$/})).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Resume timer' }));
    expect(screen.getByRole('button', { name: 'Pause timer' })).toBeTruthy();
  });

  it('shows a playing sound with a stop button, and goes away once it stops', async () => {
    await renderApp();
    await fireEvent.press(screen.getByRole('button', { name: 'Study sounds and timer' }));
    await fireEvent.press(screen.getByText(/^Play /));
    const stop = screen.getByRole('button', { name: /^Stop .+/ });
    expect(screen.getByTestId('study-pill')).toBeTruthy();
    await fireEvent.press(stop);
    expect(screen.queryByTestId('study-pill')).toBeNull();
  });

  it('steps aside on a screen that asks it to', async () => {
    await renderApp(<HidingScreen />);
    await startTimerFromSheet();
    expect(screen.queryByTestId('study-pill')).toBeNull();
  });

  it('reads where it was last dragged, and saves nothing until it moves', async () => {
    await renderApp();
    await startTimerFromSheet();
    await act(async () => {});
    // The drag maths are covered by snapPill below.
    expect(getSetting).toHaveBeenCalledWith(mockDb, 'study_pill');
    expect(setSetting).not.toHaveBeenCalledWith(mockDb, 'study_pill', expect.anything());
  });
});

describe('pill position', () => {
  const bounds = { width: 400, top: 50, bottom: 750 };

  it('reads a saved spot, falling back to the default for anything odd', () => {
    expect(parsePillPosition(null)).toEqual(DEFAULT_PILL_POSITION);
    expect(parsePillPosition('not json')).toEqual(DEFAULT_PILL_POSITION);
    expect(parsePillPosition('{"side":"up","y":"x"}')).toEqual(DEFAULT_PILL_POSITION);
    expect(parsePillPosition('{"side":"left","y":3}')).toEqual({ side: 'left', y: 1 });
  });

  it('snaps to the nearer side and keeps the height', () => {
    expect(snapPill(100, 400, bounds)).toEqual({ side: 'left', y: 0.5 });
    expect(snapPill(300, 50, bounds)).toEqual({ side: 'right', y: 0 });
    // Dragged past the bottom: held at the lowest spot.
    expect(snapPill(300, 2000, bounds)).toEqual({ side: 'right', y: 1 });
  });

  it('turns a saved spot back into a height on screen', () => {
    expect(pillTop({ side: 'left', y: 0.5 }, bounds)).toBe(400);
    expect(pillTop({ side: 'left', y: 0 }, bounds)).toBe(50);
  });
});

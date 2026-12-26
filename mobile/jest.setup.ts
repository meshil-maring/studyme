// expo-crypto needs the native app; in tests use Node's built-in UUID generator.
jest.mock('expo-crypto', () => ({
  randomUUID: () => jest.requireActual<typeof import('node:crypto')>('node:crypto').randomUUID(),
}));

// Native media modules: tests don't play, record or pick real files.
jest.mock('expo-audio', () => ({
  useAudioPlayer: () => ({ play: jest.fn(), pause: jest.fn(), seekTo: jest.fn() }),
  useAudioPlayerStatus: () => ({ playing: false, currentTime: 0, duration: 0, didJustFinish: false }),
  // A fresh player object each call, so tests can check what was played, its loop and volume.
  createAudioPlayer: jest.fn(() => ({
    play: jest.fn(),
    pause: jest.fn(),
    seekTo: jest.fn(),
    replace: jest.fn(),
    remove: jest.fn(),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
    loop: false,
    volume: 1,
  })),
  useAudioRecorder: () => ({ prepareToRecordAsync: jest.fn(), record: jest.fn(), stop: jest.fn(), uri: null }),
  useAudioRecorderState: () => ({ isRecording: false, durationMillis: 0 }),
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
  setAudioModeAsync: jest.fn(),
  RecordingPresets: { HIGH_QUALITY: {} },
}));
jest.mock('expo-image', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Image: View };
});
jest.mock('expo-file-system', () => ({ File: jest.fn(), Directory: jest.fn(), Paths: {} }));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
// Uniwind (Tailwind classes and light/dark themes) ships untranspiled; tests use the light theme.
jest.mock('uniwind', () => ({
  useUniwind: () => ({ theme: 'light', hasAdaptiveThemes: true }),
  Uniwind: {
    setTheme: jest.fn(),
    currentTheme: 'light',
    themes: ['light', 'dark'],
    getCSSVariable: jest.fn((names: string[]) => names.map(() => 12)),
    updateCSSVariables: jest.fn(),
  },
  ScopedVariables: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('expo-network',() => ({ addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })) }));

// Animations (flip cards, the image viewer's zoom): Reanimated's own mock needs its native
// runtime, so stand-ins for the few parts the app uses; values change at once, no animation.
jest.mock('react-native-reanimated', () => {
  const { View, Text, ScrollView } = jest.requireActual<typeof import('react-native')>('react-native');
  const now = <T,>(value: T) => value;
  return {
    __esModule: true,
    default: { View, Text, ScrollView, createAnimatedComponent: now },
    useSharedValue: <T,>(value: T) => {
      const shared = { value, get: () => shared.value, set: (next: T) => void (shared.value = next) };
      return shared;
    },
    useAnimatedStyle: (style: () => object) => style(),
    withTiming: now,
    withSpring: now,
    withDelay: (_delay: number, value: unknown) => value,
    withSequence: (...values: unknown[]) => values[values.length - 1],
    useReducedMotion: () => false,
    Easing: { out: now, in: now, inOut: now, ease: 0, linear: 0, cubic: 0 },
  };
});

// Worklets (the colour panel's gestures hand colours back to JavaScript): no UI thread in tests,
// so what is scheduled runs at once.
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
  scheduleOnUI: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));

// Gestures (the image viewer's pinch, pan and double-tap): can't be performed in tests, so the
// detectors just show their children and the gestures do nothing. The buttons still work. As in
// the app, a detector outside a GestureHandlerRootView throws: the app has no root of its own.
jest.mock('react-native-gesture-handler', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const gesture = () => ({});
  const Root = React.createContext(false);
  return {
    GestureHandlerRootView: (props: React.ComponentProps<typeof View>) => React.createElement(Root, { value: true }, React.createElement(View, props)),
    GestureDetector: function GestureDetector({ children }: { children: React.ReactNode }) {
      if (!React.useContext(Root)) throw new Error('GestureDetector must be used as a descendant of GestureHandlerRootView.');
      return children;
    },
    usePinchGesture: gesture,
    usePanGesture: gesture,
    useTapGesture: gesture,
    useSimultaneousGestures: gesture,
  };
});

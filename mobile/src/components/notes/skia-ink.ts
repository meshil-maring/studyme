import { Platform, TurboModuleRegistry } from 'react-native';

// Whether handwriting is drawn with Skia (components/notes/skia-ink-canvas.android.tsx): on Android,
// in builds made since @shopify/react-native-skia was added. Older installed builds get the same
// JavaScript through an EAS update without Skia's native part, and loading Skia there would crash
// the app, so they keep the page drawn as a picture (InkCanvas in handwriting.tsx) until they are
// updated from the store.

/** Android, with Skia in this build. */
export const SKIA_INK = Platform.OS === 'android' && TurboModuleRegistry.get('RNSkiaModule') != null;

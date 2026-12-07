// The phone's or browser's speech recognizer, for voice typing (components/ui/voice-input.tsx), through
// expo-speech-recognition: Android's SpeechRecognizer (usually Google's), Apple's on iPhones, and the
// Web Speech API in Chrome, Edge and Safari. They turn speech into text themselves, often online;
// nothing is sent to StudyMeAI unless the student asks StudyMe AI to tidy it up or translate it.
//
// It is a native module that came with voice typing. An app installed before it can get this code
// in an over-the-air update without it, so it is looked for first and only then loaded, and the
// student is asked to update the app instead of it crashing. One place, so tests can stand in for it.
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

/** ok; 'update' = a phone app built before voice typing; 'browser' = a browser without speech recognition. */
export type SpeechSupport = 'ok' | 'update' | 'browser';

export function speechSupport(): SpeechSupport {
  if (Platform.OS === 'web') {
    const page = globalThis as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
    return page.SpeechRecognition || page.webkitSpeechRecognition ? 'ok' : 'browser';
  }
  return requireOptionalNativeModule('ExpoSpeechRecognition') ? 'ok' : 'update';
}

/** The recognizer. Only call it once speechSupport() says 'ok'. */
export async function loadSpeech() {
  return (await import('expo-speech-recognition')).ExpoSpeechRecognitionModule;
}

export type SpeechModule = Awaited<ReturnType<typeof loadSpeech>>;

/** The phone's or browser's language, e.g. "en-IN", to start voice typing in until another is picked. */
export function deviceLanguage(): string | undefined {
  try {
    if (Platform.OS === 'web') return globalThis.navigator?.language;
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

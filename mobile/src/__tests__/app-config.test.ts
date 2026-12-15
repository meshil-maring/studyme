import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// app.json's native settings. Changing them needs a new build (README "Android builds and updates").
const expo = JSON.parse(readFileSync(join(__dirname, '../../app.json'), 'utf8')).expo as {
  android: { permissions: string[] };
  plugins: (string | [string, Record<string, unknown>])[];
};

describe('app.json', () => {
  // Focus sounds pause when the app goes to the background (src/providers/focus-sound.tsx), and nothing
  // else plays then, so the app asks for no background audio: expo-audio would otherwise add a media
  // playback service and its foreground-service permissions on Android, and background audio on iPhone.
  it('turns off background audio playback', () => {
    const audio = expo.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-audio');
    expect(audio).toEqual(['expo-audio', expect.objectContaining({ enableBackgroundPlayback: false })]);
    expect(expo.plugins.some((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-audio' && plugin[1].enableBackgroundRecording)).toBe(false);
    expect(expo.android.permissions.filter((p) => p.includes('FOREGROUND_SERVICE'))).toEqual([]);
  });

  it('lists each Android permission once', () => {
    expect(new Set(expo.android.permissions).size).toBe(expo.android.permissions.length);
  });
});

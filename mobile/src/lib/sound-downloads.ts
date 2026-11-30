// Study sounds kept on the phone, so they play without internet. Sounds stream from the website
// by default (see focus-sounds.ts); you only download the ones you want. The web app has no
// downloads: the browser caches what it plays.
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { FOCUS_SOUNDS, soundUrl, type FocusSound } from '@/lib/focus-sounds';

export const CAN_DOWNLOAD_SOUNDS = Platform.OS !== 'web';

function folder(): Directory {
  return new Directory(Paths.document, 'sounds');
}

function localFile(sound: FocusSound): File {
  return new File(folder(), sound.file);
}

/** The ids of the sounds saved on this phone. */
export function downloadedSoundIds(): Set<string> {
  if (!CAN_DOWNLOAD_SOUNDS) return new Set();
  try {
    return new Set(FOCUS_SOUNDS.filter((s) => localFile(s).exists).map((s) => s.id));
  } catch {
    return new Set();
  }
}

/** What to play: the saved copy when there is one, else the sound online. */
export function soundSource(sound: FocusSound, downloaded: boolean): string {
  return downloaded ? localFile(sound).uri : soundUrl(sound);
}

/** Saves a sound on the phone. Throws when it can't be fetched (e.g. no internet). */
export async function downloadSound(sound: FocusSound): Promise<void> {
  folder().create({ idempotent: true, intermediates: true });
  // Download beside the real name, then move it in, so a cut-off download never looks saved.
  const partial = new File(folder(), `${sound.file}.part`);
  if (partial.exists) partial.delete();
  const file = await File.downloadFileAsync(soundUrl(sound), partial, { idempotent: true });
  const target = localFile(sound);
  if (target.exists) target.delete();
  file.move(target);
}

/** Deletes a saved sound; it streams again after. */
export function removeSoundDownload(sound: FocusSound): void {
  try {
    const file = localFile(sound);
    if (file.exists) file.delete();
  } catch {
    // Already gone.
  }
}

/** Total size of the saved sounds, in bytes. */
export function downloadedSoundsSize(): number {
  if (!CAN_DOWNLOAD_SOUNDS) return 0;
  let total = 0;
  for (const s of FOCUS_SOUNDS) {
    try {
      const file = localFile(s);
      if (file.exists) total += file.size;
    } catch {
      // Unreadable: leave it out.
    }
  }
  return total;
}

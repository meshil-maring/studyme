import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { deserializeDatabaseAsync } from 'expo-sqlite';
import { Platform } from 'react-native';

import type { KeepMedia } from '@/data/anki-import';
import { readAnkiCard, type ReadCard } from '@/lib/anki-cards';
import { AnkiFileError, MAX_ANKI_BYTES, placeDecks, readAnkiPackage, type AnkiPackage, type OpenAnkiDatabase } from '@/lib/anki-package';
import { attachmentKindOf, keepBytes, mimeTypeFor, removeFile } from '@/lib/attachment-files';

// Bringing in cards from AnkiDroid (or Anki): the student exports a deck or some cards there, and
// picks that file here. It is read on the device; nothing is sent anywhere until the cards sync.

/** Opens the file's own database from memory, apart from the app's. */
const openDatabase: OpenAnkiDatabase = async (bytes) => {
  const db = await deserializeDatabaseAsync(bytes, { useNewConnection: true });
  return { all: <T>(sql: string) => db.getAllAsync<T>(sql), close: () => db.closeAsync() };
};

/** A deck of the file, ready to pick from: where it goes here, and what its cards say. */
export type PickableDeck = { id: string; deck: string; group: string | null; cards: (ReadCard & { id: string })[] };

export type PickedAnkiFile = {
  name: string;
  decks: PickableDeck[];
  /** Cards that can't be brought in: with an empty front, or a picture with parts hidden. */
  skipped: number;
  media: AnkiPackage['media'];
};

/** Lets the app draw and answer taps between two pieces of long work. */
const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

async function readCards({ decks, media }: AnkiPackage, name: string): Promise<PickedAnkiFile> {
  const places = placeDecks(decks);
  const picked: PickedAnkiFile = { name, decks: [], skipped: 0, media };
  let read = 0;
  for (const { id, cards } of decks) {
    const ready: PickableDeck['cards'] = [];
    for (const card of cards) {
      const sides = readAnkiCard(card);
      if (sides) ready.push({ id: card.id, ...sides });
      else picked.skipped++;
      if (++read % 200 === 0) await breathe();
    }
    if (ready.length > 0) picked.decks.push({ id, ...places.get(id)!, cards: ready });
  }
  return picked;
}

/** Asks for the exported file and reads it; null when cancelled. `onPicked` is called once it is chosen. */
export async function pickAnkiFile(onPicked: () => void): Promise<PickedAnkiFile | null> {
  const result = await DocumentPicker.getDocumentAsync({
    // Android has no type for these files, so any file is offered there.
    type: Platform.OS === 'web' ? ['.apkg', '.colpkg'] : '*/*',
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];
  onPicked();
  try {
    if ((asset.size ?? 0) > MAX_ANKI_BYTES) {
      throw new AnkiFileError('This file is too big to open here (over 200 MB). Export one deck at a time from AnkiDroid.');
    }
    const bytes =
      Platform.OS === 'web'
        ? new Uint8Array(asset.file ? await asset.file.arrayBuffer() : await (await fetch(asset.uri)).arrayBuffer())
        : await new File(asset.uri).bytes();
    await breathe(); // show that it is being read before the work starts
    return await readCards(await readAnkiPackage(bytes, openDatabase), asset.name);
  } finally {
    removeFile(asset.uri); // the copy made for reading it
  }
}

/** Keeps the file's pictures and sounds as attachments. Each card gets its own copy, as removing one deletes it. */
export function mediaKeeper(file: Pick<AnkiPackage, 'media'>): KeepMedia {
  return async (name) => {
    const kind = attachmentKindOf({ name, mimeType: null });
    const bytes = kind && file.media(name);
    if (!kind || !bytes) return null;
    const mimeType = mimeTypeFor({ uri: '', name, kind, mimeType: null });
    return { kind, name, mimeType, uri: await keepBytes({ name, mimeType, bytes }) };
  };
}

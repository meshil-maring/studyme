// Reading what AnkiDroid and Anki export: a deck or some cards (.apkg), or everything (.colpkg).
// Both are a zip with an SQLite database in it, and the pictures and sounds the cards use:
//
//   collection.anki21b   the newest format: the database, packed with zstd. Its note types and decks
//                        are tables, whose settings are protobuf. The media are packed with zstd too.
//   collection.anki21    "Support older Anki versions": the database, with note types and decks as JSON
//   collection.anki2     the oldest; in newer files only a note saying to update Anki
//   media                which file (0, 1, 2…) is which picture or sound: JSON, or protobuf when new
//
// Opening the database is passed in (services/anki-import.ts gives the device's own), so this
// works the same everywhere and in tests. What a card says is worked out in lib/anki-cards.ts.
import { inflateSync } from 'fflate';
import { decompress as unzstd } from 'fzstd';

import type { AnkiCard, AnkiNoteType } from '@/lib/anki-cards';

/** The biggest file taken: it is held in memory while its cards are picked. */
export const MAX_ANKI_BYTES = 200 * 1024 * 1024;
/** The biggest its database may be once unpacked. */
const MAX_DATABASE_BYTES = 300 * 1024 * 1024;
/** Pictures and sounds bigger than this are left out. */
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

/** The file can't be brought in; the message says why, for the student. */
export class AnkiFileError extends Error {}

/** The part of a database this needs. */
export type AnkiDatabase = { all<T>(sql: string): Promise<T[]>; close(): Promise<void> };
export type OpenAnkiDatabase = (bytes: Uint8Array) => Promise<AnkiDatabase>;

/** A deck of the file with its cards. `path` is its name with the decks it is in: ["Biology", "Cells"]. */
export type AnkiDeck = { id: string; path: string[]; cards: AnkiCard[] };

export type AnkiPackage = {
  /** The decks that have cards, in the order of their names. */
  decks: AnkiDeck[];
  /** A picture or sound by its name; null when the file doesn't have it (or it is too big). */
  media(name: string): Uint8Array | null;
};

// --- The zip -------------------------------------------------------------------------------------

type ZipEntry = { offset: number; packed: number; size: number; method: number };

const NOT_ANKI = 'This isn’t an AnkiDroid file. Choose the .apkg or .colpkg file that AnkiDroid exported.';
const DAMAGED = 'This file is damaged or incomplete. Export it from AnkiDroid again.';

/** The files in a zip, from the list at its end. Nothing is unpacked yet. */
function readZip(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 22 || view.getUint32(0, true) !== 0x04034b50) throw new AnkiFileError(NOT_ANKI);
  // The end record is the last thing in the file, before a comment of up to 65,535 bytes.
  let end = bytes.length - 22;
  const first = Math.max(0, end - 0xffff);
  while (end >= first && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < first) throw new AnkiFileError(DAMAGED);

  const entries = new Map<string, ZipEntry>();
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw new AnkiFileError(DAMAGED);
    const nameLength = view.getUint16(at + 28, true);
    entries.set(utf8(bytes.subarray(at + 46, at + 46 + nameLength)), {
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

function unzip(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (entry.offset + 30 > bytes.length) throw new AnkiFileError(DAMAGED);
  const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
  if (start + entry.packed > bytes.length) throw new AnkiFileError(DAMAGED);
  const data = bytes.subarray(start, start + entry.packed);
  if (entry.method === 0) return data.slice();
  if (entry.method === 8) return inflateSync(data, { out: new Uint8Array(entry.size) });
  throw new AnkiFileError(DAMAGED);
}

const isZstd = (bytes: Uint8Array) =>
  bytes.length >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd;

/** How big zstd data gets once unpacked, from its header; null when it doesn't say. */
function zstdSize(bytes: Uint8Array): number | null {
  const descriptor = bytes[4];
  const single = (descriptor >> 5) & 1;
  const sizeFlag = descriptor >> 6;
  const length = sizeFlag === 0 ? single : 1 << sizeFlag;
  if (length === 0) return null;
  const at = 5 + (single ? 0 : 1) + [0, 1, 2, 4][descriptor & 3];
  let size = 0;
  for (let i = length - 1; i >= 0; i--) size = size * 256 + (bytes[at + i] ?? 0);
  return length === 2 ? size + 256 : size;
}

/** Unpacks zstd data, refusing what would take too much memory; other data comes back as it is. */
function unpack(bytes: Uint8Array, limit: number): Uint8Array | null {
  if (!isZstd(bytes)) return bytes.length > limit ? null : bytes;
  if ((zstdSize(bytes) ?? 0) > limit) return null;
  return unzstd(bytes);
}

const utf8 = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

// --- Protobuf --------------------------------------------------------------------------------------

type ProtoField = { number: number; value: number | Uint8Array };

/** The fields of a protobuf message: whole numbers, and bytes (text, or a message inside it). */
function readProto(bytes: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      if (at >= bytes.length) throw new AnkiFileError(DAMAGED);
      const byte = bytes[at++];
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) return value;
      scale *= 128;
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    const number = Math.floor(tag / 8);
    const kind = tag % 8;
    if (kind === 0) fields.push({ number, value: varint() });
    else if (kind === 2) {
      const length = varint();
      if (at + length > bytes.length) throw new AnkiFileError(DAMAGED);
      fields.push({ number, value: bytes.subarray(at, at + length) });
      at += length;
    } else if (kind === 1) at += 8;
    else if (kind === 5) at += 4;
    else throw new AnkiFileError(DAMAGED);
  }
  return fields;
}

const protoText = (fields: ProtoField[], number: number) => {
  const value = fields.find((f) => f.number === number)?.value;
  return value instanceof Uint8Array ? utf8(value) : '';
};

// --- The media -------------------------------------------------------------------------------------

/** Which file of the zip holds each picture and sound, by its name. */
function readMediaList(bytes: Uint8Array | null): Map<string, string> {
  const names = new Map<string, string>();
  if (!bytes || bytes.length === 0) return names;
  if (bytes[0] === 0x7b) {
    for (const [file, name] of Object.entries(JSON.parse(utf8(bytes)) as Record<string, string>)) names.set(name.normalize('NFC'), file);
    return names;
  }
  let index = 0;
  for (const entry of readProto(bytes)) {
    if (entry.number !== 1 || !(entry.value instanceof Uint8Array)) continue;
    const fields = readProto(entry.value);
    const file = fields.find((f) => f.number === 255)?.value;
    names.set(protoText(fields, 1).normalize('NFC'), String(typeof file === 'number' ? file : index));
    index++;
  }
  return names;
}

// --- The database ----------------------------------------------------------------------------------

type OldModel = { type?: number; flds: { name: string; ord: number }[]; tmpls: { ord: number; qfmt: string; afmt: string }[] };

/** Note types and decks as JSON in the `col` table (collection.anki2 and .anki21). */
async function readOldTypes(db: AnkiDatabase): Promise<{ types: Map<string, AnkiNoteType>; decks: Map<string, string[]> }> {
  const [row] = await db.all<{ models: string; decks: string }>('SELECT models, decks FROM col LIMIT 1');
  if (!row) throw new AnkiFileError(DAMAGED);
  const byOrd = (a: { ord: number }, b: { ord: number }) => a.ord - b.ord;
  const types = new Map<string, AnkiNoteType>();
  for (const [id, model] of Object.entries(JSON.parse(row.models) as Record<string, OldModel>)) {
    types.set(id, {
      cloze: model.type === 1,
      fields: [...model.flds].sort(byOrd).map((f) => f.name),
      templates: [...model.tmpls].sort(byOrd).map((t) => ({ question: t.qfmt, answer: t.afmt })),
    });
  }
  const decks = new Map<string, string[]>();
  for (const [id, deck] of Object.entries(JSON.parse(row.decks) as Record<string, { name: string }>)) decks.set(id, deck.name.split('::'));
  return { types, decks };
}

/** Bytes written as hex by SQLite. */
const fromHex = (hex: string) => Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(2 * i, 2 * i + 2), 16));

/**
 * Note types and decks as tables (collection.anki21b). Not sorted in SQL: the names' own order is
 * Anki's. The settings are read as hex: expo-sqlite gives bytes as an ArrayBuffer on Android, and on
 * the web as a view of memory that the next rows are written over.
 */
async function readNewTypes(db: AnkiDatabase): Promise<{ types: Map<string, AnkiNoteType>; decks: Map<string, string[]> }> {
  const types = new Map<string, AnkiNoteType>();
  for (const { id, config } of await db.all<{ id: number; config: string }>('SELECT id, hex(config) AS config FROM notetypes')) {
    const kind = readProto(fromHex(config)).find((f) => f.number === 1)?.value;
    types.set(String(id), { cloze: kind === 1, fields: [], templates: [] });
  }
  for (const { ntid, ord, name } of await db.all<{ ntid: number; ord: number; name: string }>('SELECT ntid, ord, name FROM fields')) {
    const type = types.get(String(ntid));
    if (type) type.fields[ord] = name;
  }
  for (const { ntid, ord, config } of await db.all<{ ntid: number; ord: number; config: string }>(
    'SELECT ntid, ord, hex(config) AS config FROM templates',
  )) {
    const type = types.get(String(ntid));
    const fields = readProto(fromHex(config));
    if (type) type.templates[ord] = { question: protoText(fields, 1), answer: protoText(fields, 2) };
  }
  const decks = new Map<string, string[]>();
  for (const { id, name } of await db.all<{ id: number; name: string }>('SELECT id, name FROM decks')) decks.set(String(id), name.split('\x1f'));
  return { types, decks };
}

/**
 * Changes the database's bytes so that any SQLite can open and read it:
 * - marked "write-ahead log", it can't be opened from memory: it is marked as a plain one;
 * - the newest format's tables sort names by "unicase", which only Anki has. Without it SQLite can't
 *   read some of them at all ("no query solution"), so their definitions name NOCASE, as many letters long.
 */
function makeReadable(database: Uint8Array): void {
  if (database.length < 100) return;
  database[18] = database[19] = 1;
  const written = ascii('COLLATE unicase');
  const instead = ascii('COLLATE NOCASE ');
  for (let at = database.indexOf(written[0]); at !== -1; at = database.indexOf(written[0], at + 1)) {
    if (written.every((byte, i) => database[at + i] === byte)) database.set(instead, at);
  }
}

const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

type CardRow = { id: number; did: number; odid: number; ord: number; mid: number; flds: string; tags: string };

async function readDecks(db: AnkiDatabase): Promise<AnkiDeck[]> {
  const tables = await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
  const { types, decks } = await (tables.some((t) => t.name === 'notetypes') ? readNewTypes(db) : readOldTypes(db));
  // In the order the notes were made, a note's cards together.
  const rows = await db.all<CardRow>(
    'SELECT c.id, c.did, c.odid, c.ord, n.mid, n.flds, n.tags FROM cards c JOIN notes n ON n.id = c.nid ORDER BY n.id, c.ord',
  );
  const found = new Map<string, AnkiDeck>();
  for (const row of rows) {
    const type = types.get(String(row.mid));
    if (!type) continue;
    // A card lent to a filtered deck belongs to the deck it came from.
    const id = String(row.odid || row.did);
    let deck = found.get(id);
    if (!deck) {
      const path = (decks.get(id) ?? ['AnkiDroid']).map((part) => part.trim() || 'Untitled');
      found.set(id, (deck = { id, path, cards: [] }));
    }
    deck.cards.push({ id: String(row.id), type, ord: row.ord, fields: row.flds.split('\x1f'), tags: row.tags.trim(), deck: deck.path });
  }
  return [...found.values()].sort((a, b) => comparePaths(a.path, b.path));
}

function comparePaths(a: string[], b: string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = a[i].localeCompare(b[i], undefined, { numeric: true, sensitivity: 'base' });
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/** Reads an exported file: its decks and cards at once, its pictures and sounds when asked for. */
export async function readAnkiPackage(bytes: Uint8Array, open: OpenAnkiDatabase): Promise<AnkiPackage> {
  const entries = readZip(bytes);
  const newest = ['collection.anki21b', 'collection.anki21', 'collection.anki2'].map((name) => entries.get(name)).find((e) => e);
  if (!newest) throw new AnkiFileError(NOT_ANKI);
  const tooBig = 'This file has too much in it to open here. Export one deck at a time from AnkiDroid.';
  if (newest.size > MAX_DATABASE_BYTES) throw new AnkiFileError(tooBig);

  let decks: AnkiDeck[];
  let names: Map<string, string>;
  try {
    const database = unpack(unzip(bytes, newest), MAX_DATABASE_BYTES);
    if (!database) throw new AnkiFileError(tooBig);
    makeReadable(database);
    const db = await open(database);
    try {
      decks = await readDecks(db);
    } finally {
      await db.close();
    }
    const list = entries.get('media');
    names = readMediaList(list ? unpack(unzip(bytes, list), MAX_MEDIA_BYTES) : null);
  } catch (error) {
    throw error instanceof AnkiFileError ? error : new AnkiFileError(DAMAGED, { cause: error });
  }

  return {
    decks,
    media(name) {
      const file = names.get(name.normalize('NFC'));
      const entry = file === undefined ? undefined : entries.get(file);
      if (!entry || entry.size > MAX_MEDIA_BYTES) return null;
      try {
        return unpack(unzip(bytes, entry), MAX_MEDIA_BYTES);
      } catch {
        return null; // one damaged picture doesn't stop the cards
      }
    },
  };
}

// --- Where the cards go ------------------------------------------------------------------------------

/**
 * The deck and group each of the file's decks becomes. A deck inside another ("Biology::Cells") is
 * a group of it here, as decks aren't inside decks. A deck exported from inside others keeps only
 * its own name: "School::Biology" and "School::Biology::Cells" are Biology, and Cells in it.
 */
export function placeDecks(decks: Pick<AnkiDeck, 'id' | 'path'>[]): Map<string, { deck: string; group: string | null }> {
  const byTop = new Map<string, Pick<AnkiDeck, 'id' | 'path'>[]>();
  for (const deck of decks) byTop.set(deck.path[0], [...(byTop.get(deck.path[0]) ?? []), deck]);
  const places = new Map<string, { deck: string; group: string | null }>();
  for (const family of byTop.values()) {
    let shared = family[0].path;
    for (const { path } of family) {
      let same = 0;
      while (same < shared.length && shared[same] === path[same]) same++;
      shared = shared.slice(0, same);
    }
    for (const { id, path } of family) {
      places.set(id, { deck: shared[shared.length - 1], group: path.slice(shared.length).join(' › ') || null });
    }
  }
  return places;
}

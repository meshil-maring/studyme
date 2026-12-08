import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import { AI_AUTHOR } from '@/lib/ai';
import type { NoteFile } from '@/lib/handwriting-import';
import { MAX_TABS_PER_NOTE, type TabKind } from '@/lib/note-tabs';

import { createNoteTab } from './note-tabs';
import { createNote } from './notes';
import type { FileTransport } from './sync';

// Saving an imported handwritten note (app/handwriting-import.tsx) on this device, like any note.

/** A file for the note: `uri` is this device's copy, '' when it comes with the next sync. */
export type SavedFile = NoteFile & { uri: string };

/** A file picked on this device for the import: where the picker left it. */
export type PickedCopy = { uri: string; name: string; mimeType: string | null };

/**
 * This device's copies of the note's files. The photos and PDFs picked on this device are kept from
 * where the picker left them; the rest (drawings cut from the pages, reference pictures, pages picked
 * on another visit) are downloaded. One that can't be copied or downloaded now gets uri '': the next
 * sync downloads it, since it is in the account already.
 */
export async function copyImportFiles(
  files: NoteFile[],
  picked: ReadonlyMap<string, PickedCopy>,
  transport: Pick<FileTransport, 'downloadUrls' | 'download'>,
  keep: (file: PickedCopy) => Promise<string>,
): Promise<SavedFile[]> {
  const toDownload = files.filter((f) => !picked.has(f.fileId));
  let urls: Record<string, string> = {};
  if (toDownload.length > 0) {
    urls = await transport.downloadUrls(toDownload.map((f) => f.key)).catch(() => ({}));
  }
  return Promise.all(
    files.map(async (file) => {
      const local = picked.get(file.fileId);
      let uri = '';
      try {
        if (local) uri = await keep(local);
        else if (urls[file.key]) uri = await transport.download(urls[file.key], { id: file.fileId, name: file.name, mimeType: file.mimeType });
      } catch {
        uri = '';
      }
      return { ...file, uri };
    }),
  );
}

/**
 * Saves an imported note: the note, its tabs and its files, all or nothing. Returns the note's id.
 * The files are in the account already (their `remote_key`), so sync never uploads them again, and
 * the note's ":::image <file id>" lines find them by it.
 */
export async function saveImportedNote(
  db: SQLiteDatabase,
  note: {
    folderId: string | null;
    title: string;
    body: string;
    tabs: { kind: TabKind; title: string; body: string }[];
    files: SavedFile[];
  },
): Promise<string> {
  let noteId = '';
  await db.withTransactionAsync(async () => {
    noteId = await createNote(db, note.folderId, {
      title: note.title.trim().slice(0, 200) || 'Handwritten notes',
      style: 'plain',
      body: note.body,
      createdBy: AI_AUTHOR,
    });
    for (const tab of note.tabs.slice(0, MAX_TABS_PER_NOTE)) {
      await createNoteTab(db, noteId, { kind: tab.kind, title: tab.title, body: tab.body, createdBy: AI_AUTHOR });
    }
    const now = new Date().toISOString();
    for (const [position, file] of note.files.entries()) {
      await db.runAsync(
        `INSERT INTO note_attachments (id, note_id, kind, uri, name, mime_type, created_at, caption, alt_text, source_url, position, remote_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        randomUUID(),
        noteId,
        file.kind,
        file.uri,
        file.name || (file.kind === 'pdf' ? 'Handwritten pages.pdf' : 'Picture'),
        file.mimeType,
        now,
        file.caption || null,
        file.altText || null,
        file.sourceUrl || null,
        position,
        file.key,
      );
    }
  });
  return noteId;
}

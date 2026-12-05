import type { SQLiteDatabase } from 'expo-sqlite';

import { importNotes, type ImportResult, type SaveFile } from '@/data/note-export';
import { downloadToDevice, keepBase64File } from '@/lib/attachment-files';
import { describeNotesFile, type NotesFile } from '@/lib/studyme-file';

// Bringing notes into the app: from a StudyMe file (its files inside it) or a shared link (its
// files downloaded from their links). The notes, tabs and files then sync like any others.

/** Keeps a file that came with imported notes on this device; returns its uri, or '' if it can't. */
export const saveImportedFile: SaveFile = async (file) => {
  const about = { id: file.id, name: file.name, mimeType: file.mimeType };
  if (file.data) return keepBase64File({ ...about, data: file.data });
  if (file.url) return downloadToDevice(file.url, about);
  return '';
};

/** Imports the file's notes and folders into a folder (null = the top of Notes). */
export function importIntoFolder(db: SQLiteDatabase, file: Pick<NotesFile, 'folders' | 'notes'>, folderId: string | null): Promise<ImportResult> {
  return importNotes(db, file, folderId, saveImportedFile);
}

/** What was imported, in words: "Imported 3 notes in 2 folders." and any files left out. */
export function importedMessage(file: Pick<NotesFile, 'folders' | 'notes'>, result: ImportResult): string {
  const what = describeNotesFile({ notes: file.notes.slice(0, result.noteIds.length), folders: file.folders });
  const skipped =
    result.skippedFiles === 0
      ? ''
      : ` ${result.skippedFiles === 1 ? 'One picture or file' : `${result.skippedFiles} pictures or files`} couldn't be brought in.`;
  return `Imported ${what}.${skipped}`;
}

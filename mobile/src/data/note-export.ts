// Notes going out of the app and coming in: as a StudyMe file (lib/studyme-file.ts) with their
// tabs, files, handwriting and tags, and as a page (lib/note-html.ts) for a PDF or a message.
// Reading and writing files is passed in (services/note-share.ts gives the device's own), so this
// works the same everywhere and in tests.
import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import { inkDataUri, inkPreviews, hasInk, parseSheets } from '@/lib/ink';
import type { HtmlImage, HtmlNote, HtmlTab } from '@/lib/note-html';
import { defaultTabTitle, MAX_TABS_PER_NOTE, parseQuestions, type NoteTab } from '@/lib/note-tabs';
import {
  MAX_EXPORT_FILE_BYTES,
  type FileAttachment,
  type FileFolder,
  type FileNote,
  type NotesFile,
} from '@/lib/studyme-file';
import { parseTabQuiz } from '@/lib/tab-quiz';
import { isTagColor } from '@/lib/tags';

import { compareNames, createFolder, getFolderPath } from './folders';
import { listNotePages } from './note-pages';
import { createNoteTab, listNoteTabs } from './note-tabs';
import { createNote, getNote, listNoteAttachments } from './notes';
import { createTag, findTagByName, listTagsForNotes, setNoteTags } from './tags';
import type { Note, NoteAttachment } from './types';

/** What to take: whole folders (with everything inside) and notes. */
export type ExportPick = { folderIds: string[]; noteIds: string[] };

/** A kept file's contents as base64 (lib/attachment-files.ts readFileBase64). */
export type ReadFile = (file: NoteAttachment) => Promise<string>;
/** Keeps a file that came with imported notes; returns its uri on this device, or '' if it couldn't. */
export type SaveFile = (file: { id: string; name: string; mimeType: string | null; data?: string; url?: string }) => Promise<string>;
/** An image as something an <img> can load (a data: URL); '' when it can't be. */
export type LoadImage = (image: NoteAttachment) => Promise<string>;

type FolderRow = { id: string; parent_id: string | null; name: string };

/** The folders inside these ones, at every depth, each after its parent; and the notes in all of them. */
async function gather(db: SQLiteDatabase, pick: ExportPick): Promise<{ folders: FileFolder[]; notes: { note: Note; folder: string | null }[] }> {
  const folders: FileFolder[] = [];
  const notes: { note: Note; folder: string | null }[] = [];
  const seen = new Set<string>();
  const byName = (a: FolderRow, b: FolderRow) => compareNames(a.name, b.name);

  async function addNotesIn(folderId: string) {
    const rows = await db.getAllAsync<{ id: string }>(
      'SELECT id FROM notes WHERE folder_id = ? AND deleted_at IS NULL ORDER BY created_at ASC',
      folderId,
    );
    for (const { id } of rows) {
      const note = await getNote(db, id);
      if (note) notes.push({ note, folder: folderId });
    }
  }
  async function addFolder(row: FolderRow, parent: string | null) {
    if (seen.has(row.id)) return;
    seen.add(row.id);
    folders.push({ id: row.id, parent, name: row.name });
    await addNotesIn(row.id);
    const inside = await db.getAllAsync<FolderRow>(
      'SELECT id, parent_id, name FROM folders WHERE parent_id = ? AND deleted_at IS NULL',
      row.id,
    );
    for (const child of inside.sort(byName)) await addFolder(child, row.id);
  }

  for (const id of pick.folderIds) {
    const row = await db.getFirstAsync<FolderRow>('SELECT id, parent_id, name FROM folders WHERE id = ? AND deleted_at IS NULL', id);
    if (row) await addFolder(row, null);
  }
  for (const id of pick.noteIds) {
    if (notes.some((n) => n.note.id === id)) continue;
    const note = await getNote(db, id);
    if (note) notes.push({ note, folder: null });
  }
  return { folders, notes };
}

/** The stored file's id, which a note's text may name an image by (see components/notes/textbook-note.tsx). */
const fileIdOf = (file: NoteAttachment) => file.remoteKey?.split('/').pop() ?? null;

/**
 * Notes and folders as a StudyMe file's contents (serialize it with serializeNotesFile). Files are
 * put in up to `maxBytes`; files left out (too big, or not downloaded to this device yet) are counted.
 */
export async function exportNotes(
  db: SQLiteDatabase,
  pick: ExportPick,
  readFile: ReadFile,
  maxBytes = MAX_EXPORT_FILE_BYTES,
): Promise<{ file: Omit<NotesFile, 'format' | 'version'>; skippedFiles: number }> {
  const { folders, notes } = await gather(db, pick);
  const tags = await listTagsForNotes(db, notes.map((n) => n.note.id));
  let bytes = 0;
  let skippedFiles = 0;
  const out: FileNote[] = [];
  for (const { note, folder } of notes) {
    const files: FileAttachment[] = [];
    for (const file of await listNoteAttachments(db, note.id)) {
      if (!file.uri) {
        skippedFiles++;
        continue;
      }
      let data: string;
      try {
        data = await readFile(file);
      } catch {
        skippedFiles++;
        continue;
      }
      const size = Math.round(data.length * 0.75);
      if (bytes + size > maxBytes) {
        skippedFiles++;
        continue;
      }
      bytes += size;
      files.push({
        id: file.id,
        fileId: fileIdOf(file),
        kind: file.kind,
        name: file.name,
        mimeType: file.mimeType,
        caption: file.caption,
        altText: file.altText,
        sourceUrl: file.sourceUrl,
        position: file.position,
        data,
      });
    }
    const pages = await db.getAllAsync<{ page: string; title: string; ink: string }>(
      'SELECT page, title, ink FROM note_pages WHERE note_id = ? AND deleted_at IS NULL ORDER BY created_at',
      note.id,
    );
    out.push({
      id: note.id,
      folder,
      title: note.title,
      style: note.style,
      body: note.body,
      rows: note.rows,
      summary: note.summary,
      createdBy: note.createdBy,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      tags: (tags.get(note.id) ?? []).map((t) => ({ name: t.name, color: t.color })),
      tabs: (await listNoteTabs(db, note.id)).map((t) => ({ kind: t.kind, title: t.title, body: t.body, createdBy: t.createdBy })),
      pages,
      files,
    });
  }
  return { file: { exportedAt: new Date().toISOString(), folders, notes: out }, skippedFiles };
}

// --- Importing -------------------------------------------------------------------------

/** "Physics", or "Physics (2)" when that name is taken. */
export function freeName(name: string, taken: string[]): string {
  const used = new Set(taken.map((t) => t.trim().toLowerCase()));
  if (!used.has(name.trim().toLowerCase())) return name;
  for (let n = 2; ; n++) {
    const next = `${name} (${n})`;
    if (!used.has(next.toLowerCase())) return next;
  }
}

/** ":::image <id>" lines, pointed at the imported copies' new ids. */
function repointImages(text: string, ids: Map<string, string>): string {
  if (ids.size === 0 || !text.includes(':::')) return text;
  return text.replace(/^(\s*:::\s*image\s+)([A-Za-z0-9-]{1,100})(\s*)$/gim, (line, start: string, id: string, end: string) => {
    const to = ids.get(id);
    return to ? `${start}${to}${end}` : line;
  });
}

export type ImportResult = {
  /** The new notes, in the order they were in the file. */
  noteIds: string[];
  /** The new folders made at the top of the import (not the ones inside them). */
  folderIds: string[];
  /** Files that couldn't be kept (e.g. a download that failed). */
  skippedFiles: number;
};

/**
 * Brings a StudyMe file's notes and folders into a folder (null = top level). Each note comes with
 * its tabs, handwriting, files and tags. A name already used there gets a number: "Physics (2)".
 */
export async function importNotes(
  db: SQLiteDatabase,
  file: Pick<NotesFile, 'folders' | 'notes'>,
  targetId: string | null,
  saveFile: SaveFile,
): Promise<ImportResult> {
  const result: ImportResult = { noteIds: [], folderIds: [], skippedFiles: 0 };

  // Folders, each after its parent (lib/studyme-file.ts has already broken any loop).
  const newFolder = new Map<string, string>();
  const pending = [...file.folders];
  while (pending.length > 0) {
    const ready = pending.findIndex((f) => f.parent === null || newFolder.has(f.parent));
    const folder = pending.splice(ready === -1 ? 0 : ready, 1)[0];
    const parentId = folder.parent !== null ? (newFolder.get(folder.parent) ?? targetId) : targetId;
    const there = await db.getAllAsync<{ name: string }>('SELECT name FROM folders WHERE parent_id IS ? AND deleted_at IS NULL', parentId);
    const id = await createFolder(db, { parentId, name: freeName(folder.name, there.map((f) => f.name)) });
    newFolder.set(folder.id, id);
    if (parentId === targetId) result.folderIds.push(id);
  }

  for (const note of file.notes) {
    const folderId = note.folder !== null ? (newFolder.get(note.folder) ?? targetId) : targetId;

    // The files first, so the note's text can point at their new ids.
    const ids = new Map<string, string>();
    const kept: { id: string; file: FileAttachment; uri: string }[] = [];
    for (const attachment of note.files) {
      const id = randomUUID();
      const uri = await saveFile({ id, name: attachment.name, mimeType: attachment.mimeType, data: attachment.data, url: attachment.url }).catch(
        () => '',
      );
      if (!uri) {
        result.skippedFiles++;
        continue;
      }
      ids.set(attachment.id, id);
      if (attachment.fileId) ids.set(attachment.fileId, id);
      kept.push({ id, file: attachment, uri });
    }
    const repoint = (text: string) => repointImages(text, ids);

    const there = await db.getAllAsync<{ title: string }>('SELECT title FROM notes WHERE folder_id IS ? AND deleted_at IS NULL', folderId);
    const noteId = await createNote(db, folderId, {
      title: freeName(note.title, there.map((n) => n.title)),
      style: note.style,
      body: note.style === 'handwritten' ? note.body : repoint(note.body),
      rows: note.rows.map((row) => ({ cue: row.cue, notes: repoint(row.notes) })),
      summary: repoint(note.summary),
      createdBy: note.createdBy,
    });
    result.noteIds.push(noteId);

    const now = new Date().toISOString();
    for (const { id, file: attachment, uri } of kept) {
      await db.runAsync(
        `INSERT INTO note_attachments (id, note_id, kind, uri, name, mime_type, created_at, caption, alt_text, source_url, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        noteId,
        attachment.kind,
        uri,
        attachment.name,
        attachment.mimeType,
        now,
        attachment.caption ?? null,
        attachment.altText ?? null,
        attachment.sourceUrl ?? null,
        attachment.position ?? 0,
      );
    }

    for (const tab of note.tabs.slice(0, MAX_TABS_PER_NOTE)) {
      await createNoteTab(db, noteId, {
        kind: tab.kind,
        title: tab.title || defaultTabTitle(tab.kind) || 'Tab',
        body: tab.kind === 'quiz' ? tab.body : repoint(tab.body),
        createdBy: tab.createdBy ?? null,
      });
    }

    for (const page of note.pages) {
      await db.runAsync(
        `INSERT INTO note_pages (id, note_id, page, title, ink, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO NOTHING`,
        `${noteId}:${page.page}`,
        noteId,
        page.page,
        page.title,
        page.ink,
        now,
        now,
      );
    }

    const tagIds: string[] = [];
    for (const tag of note.tags) {
      const existing = await findTagByName(db, tag.name);
      tagIds.push(existing ? existing.id : await createTag(db, { name: tag.name, color: tag.color && isTagColor(tag.color) ? tag.color : undefined }));
    }
    if (tagIds.length > 0) await setNoteTags(db, noteId, tagIds);
  }
  return result;
}

// --- As a page -----------------------------------------------------------------------

/** A tab with its text read: questions for Q&A and Quiz tabs. */
export function htmlTab(tab: Pick<NoteTab, 'kind' | 'title' | 'body'>): HtmlTab {
  if (tab.kind === 'qa') return { kind: 'qa', title: tab.title, questions: parseQuestions(tab.body) };
  if (tab.kind === 'quiz') return { kind: 'quiz', title: tab.title, questions: parseTabQuiz(tab.body).questions };
  return { kind: 'text', title: tab.title, body: tab.body };
}

/**
 * A note ready to be made into a page (lib/note-html.ts) or text. `handwriting` adds what was
 * written by hand for its headings; `loadImage` makes its pictures loadable.
 */
export async function noteForPage(
  db: SQLiteDatabase,
  noteId: string,
  { loadImage, handwriting = true }: { loadImage?: LoadImage; handwriting?: boolean } = {},
): Promise<HtmlNote | null> {
  const note = await getNote(db, noteId);
  if (!note) return null;
  const [path, tags, tabs, attachments, pages] = await Promise.all([
    getFolderPath(db, note.folderId),
    listTagsForNotes(db, [noteId]),
    listNoteTabs(db, noteId),
    listNoteAttachments(db, noteId),
    handwriting ? listNotePages(db, noteId) : Promise.resolve([]),
  ]);
  const images: HtmlImage[] = [];
  for (const image of attachments.filter((a) => a.kind === 'image' && a.uri)) {
    const src = loadImage ? await loadImage(image).catch(() => '') : '';
    images.push({ id: image.id, fileId: fileIdOf(image), src, caption: image.caption, alt: image.altText, sourceUrl: image.sourceUrl });
  }
  return {
    title: note.title,
    style: note.style,
    body: note.body,
    rows: note.rows,
    summary: note.summary,
    sheets: note.style === 'handwritten' ? parseSheets(note.body).filter(hasInk).map((ink) => inkDataUri(ink)) : undefined,
    createdBy: note.createdBy,
    path: path.map((p) => p.name),
    tags: (tags.get(noteId) ?? []).map((t) => t.name),
    images,
    handwriting: pages
      .map((p) => ({ title: p.title, sheets: inkPreviews(p.sheets).map((s) => s.uri) }))
      .filter((p) => p.sheets.length > 0),
    files: attachments.filter((a) => a.kind !== 'image' && a.uri).map((a) => a.name),
    tabs: tabs.map(htmlTab),
  };
}

/** Every note in these folders (at every depth) and these notes, ready to be made into one page. */
export async function notesForPage(db: SQLiteDatabase, pick: ExportPick, options: { loadImage?: LoadImage } = {}): Promise<HtmlNote[]> {
  const { notes } = await gather(db, pick);
  const out: HtmlNote[] = [];
  for (const { note } of notes) {
    const page = await noteForPage(db, note.id, options);
    if (page) out.push(page);
  }
  return out;
}

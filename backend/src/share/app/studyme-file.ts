// Copied from mobile/src/lib/studyme-file.ts by scripts/copy-app-files.ts. Don't change it here: change
// the app's file, then run npm run share:copy.
// The StudyMe file (.studyme): notes with everything they hold (their tabs, pictures and other
// files, handwriting and tags) and the folders they are in. For sending notes to a friend or
// keeping a copy, and for bringing them back into the app (data/note-export.ts). It is JSON, so
// it stays readable and other tools can make one.
//
// A note shared by link comes from the server in the same shape (backend/src/share/), with a
// link to each file instead of its contents.
//
// Files come from other people, so reading one checks everything and keeps only what fits.

/** What the file says it is, so a JSON file that isn't one is turned away. */
export const NOTES_FORMAT = 'studyme-notes';
/** The version written now. A file from a newer app version is refused with a clear message. */
export const NOTES_VERSION = 1;
export const NOTES_EXTENSION = 'studyme';
export const NOTES_MIME_TYPE = 'application/json';

/** The biggest file the app opens. */
export const MAX_IMPORT_BYTES = 80 * 1024 * 1024;
/** File contents kept in one export at most; past this, files are left out (and counted). */
export const MAX_EXPORT_FILE_BYTES = 40 * 1024 * 1024;
const MAX_NOTES = 1000;
const MAX_FOLDERS = 500;
const MAX_TABS = 10;
const MAX_TAGS = 3;

export type TabKind = 'key_points' | 'qa' | 'quiz' | 'custom';
export type FileTab = { kind: TabKind; title: string; body: string; createdBy?: string | null };
/** Handwriting for one heading or question of the note (data/note-pages.ts): its key, title and drawing. */
export type FilePage = { page: string; title: string; ink: string };
export type FileAttachment = {
  /** The attachment's id; the note's text names an image by it (":::image <id>")… */
  id: string;
  /** …or by its stored file's id. */
  fileId?: string | null;
  kind: 'image' | 'pdf' | 'audio';
  name: string;
  mimeType: string | null;
  caption?: string | null;
  altText?: string | null;
  /** Where an image came from (an https link), credited under it. */
  sourceUrl?: string | null;
  position?: number;
  /** The file's contents, base64. */
  data?: string;
  /** Or where to download it (a shared link's files; such a link works for a short while). */
  url?: string;
};
export type FileTag = { name: string; color?: string };
export type FileNote = {
  /** Only tells the notes in the file apart. */
  id: string;
  /** The id of its folder in this file; null = straight into the folder it is imported into. */
  folder: string | null;
  title: string;
  style: 'plain' | 'cornell' | 'handwritten';
  body: string;
  rows: { cue: string; notes: string }[];
  summary: string;
  /** The AI app that wrote it, e.g. 'Claude'; null when a person did. */
  createdBy: string | null;
  createdAt?: string;
  updatedAt?: string;
  tags: FileTag[];
  tabs: FileTab[];
  pages: FilePage[];
  files: FileAttachment[];
};
export type FileFolder = { id: string; parent: string | null; name: string };
export type NotesFile = {
  format: typeof NOTES_FORMAT;
  version: number;
  exportedAt: string;
  folders: FileFolder[];
  notes: FileNote[];
};

/** Why a file couldn't be read, in words for the student. */
export class NotesFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotesFileError';
  }
}

export function serializeNotesFile(file: Omit<NotesFile, 'format' | 'version'>): string {
  return JSON.stringify({ format: NOTES_FORMAT, version: NOTES_VERSION, ...file });
}

// --- Reading -------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown, max = Infinity) => (typeof value === 'string' ? value.slice(0, max) : '');
const optStr = (value: unknown, max = 2000) => (typeof value === 'string' && value.trim() ? value.slice(0, max) : null);
const list = (value: unknown, max: number) => (Array.isArray(value) ? value.slice(0, max) : []);
const STYLES = ['plain', 'cornell', 'handwritten'] as const;
const TAB_KINDS: TabKind[] = ['key_points', 'qa', 'quiz', 'custom'];
const FILE_KINDS = ['image', 'pdf', 'audio'] as const;
/** Ids name images in the text (":::image <id>"), so they keep to what such a line allows. */
const ID = /^[A-Za-z0-9-]{1,100}$/;
const BASE64 = /^[A-Za-z0-9+/\r\n]*={0,2}\s*$/;

function readAttachment(value: unknown): FileAttachment | null {
  if (!isObj(value)) return null;
  const id = str(value.id);
  const kind = FILE_KINDS.find((k) => k === value.kind);
  const data = typeof value.data === 'string' && BASE64.test(value.data) ? value.data : undefined;
  const url = typeof value.url === 'string' && /^https?:\/\//i.test(value.url) ? value.url : undefined;
  if (!ID.test(id) || !kind || (!data && !url)) return null;
  const fileId = str(value.fileId);
  return {
    id,
    fileId: ID.test(fileId) ? fileId : null,
    kind,
    name: str(value.name, 300).trim() || (kind === 'image' ? 'Image' : 'File'),
    mimeType: optStr(value.mimeType, 200),
    caption: optStr(value.caption),
    altText: optStr(value.altText),
    // Kept only as a web link: the page shows it as one.
    ...(typeof value.sourceUrl === 'string' && /^https:\/\/\S{1,1990}$/i.test(value.sourceUrl) ? { sourceUrl: value.sourceUrl } : {}),
    position: typeof value.position === 'number' && Number.isFinite(value.position) ? value.position : 0,
    ...(data ? { data } : { url }),
  };
}

function readNote(value: unknown, index: number, folderIds: Set<string>): FileNote | null {
  if (!isObj(value)) return null;
  const style = STYLES.find((s) => s === value.style) ?? 'plain';
  const folder = typeof value.folder === 'string' && folderIds.has(value.folder) ? value.folder : null;
  const tabs = list(value.tabs, MAX_TABS)
    .filter(isObj)
    .map((tab) => ({
      kind: TAB_KINDS.find((k) => k === tab.kind) ?? 'custom',
      title: str(tab.title, 200).trim(),
      body: str(tab.body),
      createdBy: optStr(tab.createdBy, 100),
    }));
  const pages = list(value.pages, 500)
    .filter(isObj)
    .map((page) => ({ page: str(page.page, 300), title: str(page.title, 300), ink: str(page.ink) }))
    .filter((page) => page.page && page.ink);
  const tags = list(value.tags, MAX_TAGS)
    .filter(isObj)
    .map((tag) => ({ name: str(tag.name, 60).trim(), color: optStr(tag.color, 20) ?? undefined }))
    .filter((tag) => tag.name);
  return {
    id: str(value.id, 100) || `note-${index + 1}`,
    folder,
    title: str(value.title, 300).trim() || 'Untitled note',
    style,
    body: str(value.body),
    rows: list(value.rows, 2000)
      .filter(isObj)
      .map((row) => ({ cue: str(row.cue), notes: str(row.notes) })),
    summary: str(value.summary),
    createdBy: optStr(value.createdBy, 100),
    createdAt: optStr(value.createdAt, 40) ?? undefined,
    updatedAt: optStr(value.updatedAt, 40) ?? undefined,
    tags,
    tabs,
    pages,
    files: list(value.files, 200)
      .map(readAttachment)
      .filter((f): f is FileAttachment => f !== null),
  };
}

/** Folders whose parent is in the file, with any loop broken (a folder that ends up inside itself goes to the top). */
function readFolders(value: unknown): FileFolder[] {
  const folders = list(value, MAX_FOLDERS)
    .filter(isObj)
    .map((f) => ({ id: str(f.id, 100), parent: typeof f.parent === 'string' ? f.parent : null, name: str(f.name, 200).trim() }))
    .filter((f, i, all) => f.id && f.name && all.findIndex((g) => g.id === f.id) === i);
  const byId = new Map(folders.map((f) => [f.id, f]));
  for (const folder of folders) {
    if (folder.parent !== null && !byId.has(folder.parent)) folder.parent = null;
  }
  for (const folder of folders) {
    const seen = new Set<string>([folder.id]);
    for (let up = folder.parent; up !== null; up = byId.get(up)?.parent ?? null) {
      if (seen.has(up)) {
        folder.parent = null;
        break;
      }
      seen.add(up);
    }
  }
  return folders;
}

/** Reads a StudyMe file. Throws NotesFileError, in words for the student, when it isn't one. */
export function readNotesFile(text: string): NotesFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new NotesFileError("This file isn't a StudyMe notes file.");
  }
  if (!isObj(value) || value.format !== NOTES_FORMAT) throw new NotesFileError("This file isn't a StudyMe notes file.");
  if (typeof value.version === 'number' && value.version > NOTES_VERSION) {
    throw new NotesFileError('This file was made by a newer version of StudyMeAI. Update the app to open it.');
  }
  const folders = readFolders(value.folders);
  const folderIds = new Set(folders.map((f) => f.id));
  const notes = list(value.notes, MAX_NOTES)
    .map((note, i) => readNote(note, i, folderIds))
    .filter((n): n is FileNote => n !== null);
  if (notes.length === 0 && folders.length === 0) throw new NotesFileError('There are no notes in this file.');
  return {
    format: NOTES_FORMAT,
    version: NOTES_VERSION,
    exportedAt: optStr(value.exportedAt, 40) ?? new Date().toISOString(),
    folders,
    notes,
  };
}

// --- Other kinds of file -----------------------------------------------------------------

const TEXT_EXTENSIONS = /\.(md|markdown|mdown|txt|text)$/i;

/**
 * A Markdown or text file as a note: the text as it is (the app reads Markdown's headings, lists,
 * bold and tables), titled by its first heading, or else by the file's name.
 */
export function noteFileFromText(fileName: string, text: string): NotesFile {
  const body = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim();
  const heading = /^#{1,4}\s+(.+?)\s*#*\s*$/m.exec(body.split('\n').find((line) => line.trim()) ?? '');
  const fromName = fileName.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
  const title = (heading?.[1] ?? fromName).replace(/\*\*|__|==|`/g, '').trim().slice(0, 300) || 'Imported note';
  return {
    format: NOTES_FORMAT,
    version: NOTES_VERSION,
    exportedAt: new Date().toISOString(),
    folders: [],
    notes: [
      {
        id: 'note-1',
        folder: null,
        title,
        style: 'plain',
        body,
        rows: [],
        summary: '',
        createdBy: null,
        tags: [],
        tabs: [],
        pages: [],
        files: [],
      },
    ],
  };
}

/**
 * Any file the app can import, from its name and text: a StudyMe file, or a Markdown or text file.
 * Throws NotesFileError when it is neither.
 */
export function readImportFile(fileName: string, text: string): NotesFile {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    // JSON: it has to be a StudyMe file (a .md that happens to start with "{" still reads as text).
    try {
      return readNotesFile(text);
    } catch (error) {
      if (!TEXT_EXTENSIONS.test(fileName)) throw error;
    }
  }
  if (TEXT_EXTENSIONS.test(fileName) || !/\.[a-z0-9]{1,10}$/i.test(fileName)) {
    if (!text.trim()) throw new NotesFileError('This file is empty.');
    return noteFileFromText(fileName, text);
  }
  throw new NotesFileError('StudyMeAI can import .studyme files, and Markdown (.md) or text (.txt) files.');
}

/** How many notes and folders a file holds, e.g. "3 notes in 2 folders". */
export function describeNotesFile(file: Pick<NotesFile, 'notes' | 'folders'>): string {
  const notes = `${file.notes.length} ${file.notes.length === 1 ? 'note' : 'notes'}`;
  if (file.folders.length === 0) return notes;
  return `${notes} in ${file.folders.length} ${file.folders.length === 1 ? 'folder' : 'folders'}`;
}

/** A file name from a title: what file systems allow, not too long. */
export function fileNameFor(title: string, extension: string): string {
  const base = title
    .replace(/[\\/:*?"<>|#%{}^~[\]`\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim();
  return `${base || 'StudyMe notes'}.${extension}`;
}

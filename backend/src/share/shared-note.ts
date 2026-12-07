import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';

import type { Db } from '../db/client.ts';
import { files } from '../db/schema.ts';
import { liveRow, type NoteRow } from '../mcp/store.ts';
import { parseQuestions, parseTabQuiz, type NoteTabRow } from '../mcp/tabs.ts';
import { hasInk, inkDataUri, inkPreviews, parseSheets } from './app/ink.ts';
import type { HtmlNote, HtmlTab } from './app/note-html.ts';
import { serializeNotesFile, type FileAttachment, type FileNote } from './app/studyme-file.ts';

// A note as the people with its link get it: the note and its tabs, its handwriting and its
// pictures, read from the owner's synced rows each time, so the link always shows the note as it is
// now. Its folders and tags stay private, and so do its other files (PDFs, recordings), which are
// named but not shared.

type AttachmentRow = {
  id: string;
  note_id: string;
  kind: string;
  name: string;
  mime_type: string | null;
  remote_key: string | null;
  caption?: string | null;
  alt_text?: string | null;
  source_url?: string | null;
  position?: number | null;
  created_at: string;
};

type PageRow = { id: string; note_id: string; page: string; title: string; ink: string; created_at: string };

/** A picture of the shared note that has reached the server. */
export type SharedImage = {
  /** The attachment's id: its link (/s/<token>/files/<id>) names it. */
  id: string;
  /** The stored file's id, which a ":::image" line may name instead. */
  fileId: string;
  name: string;
  mimeType: string;
  key: string;
  caption: string | null;
  altText: string | null;
  /** Where the picture came from (an https link), credited under it. */
  sourceUrl: string | null;
  position: number;
};

export type SharedNote = {
  note: NoteRow;
  rows: { cue: string; notes: string }[];
  tabs: NoteTabRow[];
  pages: PageRow[];
  /** Pictures whose files are uploaded (one still only on the owner's phone is left out). */
  images: SharedImage[];
  /** The names of the other attached files, which aren't shared. */
  otherFiles: string[];
};

/** The note's live rows in one of its tables. */
async function rowsOfNote<T>(db: Db, userId: string, table: 'note_tabs' | 'note_pages' | 'note_attachments', noteId: string): Promise<T[]> {
  const result = await db.execute(sql`
    SELECT data FROM synced_rows
     WHERE user_id = ${userId} AND table_name = ${table}
       AND data->>'note_id' = ${noteId} AND (data->>'deleted_at') IS NULL`);
  return (result.rows as { data: T }[]).map((r) => r.data);
}

function parseRows(value: unknown): { cue: string; notes: string }[] {
  try {
    const rows = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(rows) ? rows.map((r) => ({ cue: String(r?.cue ?? ''), notes: String(r?.notes ?? '') })) : [];
  } catch {
    return [];
  }
}

/** The note with everything its link shows, or null when it is gone (deleted, or never synced). */
export async function loadSharedNote(db: Db, userId: string, noteId: string): Promise<SharedNote | null> {
  const note = await liveRow<NoteRow>(db, userId, 'notes', noteId);
  if (!note) return null;
  const [tabs, pages, attachments] = await Promise.all([
    rowsOfNote<NoteTabRow>(db, userId, 'note_tabs', noteId),
    rowsOfNote<PageRow>(db, userId, 'note_pages', noteId),
    rowsOfNote<AttachmentRow>(db, userId, 'note_attachments', noteId),
  ]);
  tabs.sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at));
  pages.sort((a, b) => a.created_at.localeCompare(b.created_at));
  attachments.sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.created_at).localeCompare(String(b.created_at)));

  const pictures = attachments.filter((a) => a.kind === 'image' && a.remote_key?.startsWith(`u/${userId}/`));
  const keys = pictures.map((a) => a.remote_key as string);
  const stored = keys.length
    ? await db
        .select({ key: files.key, mimeType: files.mimeType })
        .from(files)
        .where(and(eq(files.userId, userId), inArray(files.key, keys), isNotNull(files.uploadedAt)))
    : [];
  const byKey = new Map(stored.map((f) => [f.key, f]));
  const images: SharedImage[] = [];
  for (const picture of pictures) {
    const file = byKey.get(picture.remote_key as string);
    if (!file) continue;
    images.push({
      id: picture.id,
      fileId: file.key.split('/').pop() ?? picture.id,
      name: picture.name,
      mimeType: file.mimeType,
      key: file.key,
      caption: picture.caption ?? null,
      altText: picture.alt_text ?? null,
      sourceUrl: picture.source_url ?? null,
      position: picture.position ?? 0,
    });
  }

  return {
    note,
    rows: parseRows(note.cornell_rows),
    tabs,
    pages,
    images,
    otherFiles: attachments.filter((a) => a.kind !== 'image').map((a) => a.name),
  };
}

/** A tab with its text read, as the page shows it: Q&A and Quiz tabs as questions. */
export function htmlTab(tab: Pick<NoteTabRow, 'kind' | 'title' | 'body'>): HtmlTab {
  if (tab.kind === 'qa') return { kind: 'qa', title: tab.title, questions: parseQuestions(tab.body) };
  if (tab.kind === 'quiz') return { kind: 'quiz', title: tab.title, questions: parseTabQuiz(tab.body).questions };
  return { kind: 'text', title: tab.title, body: tab.body };
}

/** The note ready to be made into its page (./page.ts), each picture loaded from `imageUrl`. */
export function sharedNotePage(shared: SharedNote, imageUrl: (image: SharedImage) => string): HtmlNote {
  const { note } = shared;
  return {
    title: note.title,
    style: note.style,
    body: note.body,
    rows: shared.rows,
    summary: note.summary,
    sheets: note.style === 'handwritten' ? parseSheets(note.body).filter(hasInk).map((ink) => inkDataUri(ink)) : undefined,
    createdBy: note.created_by,
    images: shared.images.map((image) => ({
      id: image.id,
      fileId: image.fileId,
      src: imageUrl(image),
      caption: image.caption,
      alt: image.altText,
      sourceUrl: image.sourceUrl,
    })),
    handwriting: shared.pages
      .map((page) => ({ title: page.title, sheets: inkPreviews(parseSheets(page.ink)).map((sheet) => sheet.uri) }))
      .filter((page) => page.sheets.length > 0),
    files: shared.otherFiles,
    tabs: shared.tabs.map(htmlTab),
  };
}

/**
 * The note as a StudyMe file (the app's import reads it: mobile/src/lib/studyme-file.ts), each
 * picture with a short-lived link to download it.
 */
export async function sharedNoteFile(shared: SharedNote, downloadUrl: (image: SharedImage) => Promise<string>): Promise<string> {
  const { note } = shared;
  const attachments: FileAttachment[] = [];
  for (const image of shared.images) {
    attachments.push({
      id: image.id,
      fileId: image.fileId,
      kind: 'image',
      name: image.name,
      mimeType: image.mimeType,
      caption: image.caption,
      altText: image.altText,
      sourceUrl: image.sourceUrl,
      position: image.position,
      url: await downloadUrl(image),
    });
  }
  const fileNote: FileNote = {
    id: note.id,
    folder: null,
    title: note.title,
    style: note.style,
    body: note.body,
    rows: shared.rows,
    summary: note.summary,
    createdBy: note.created_by,
    updatedAt: note.updated_at,
    tags: [],
    tabs: shared.tabs.map((tab) => ({ kind: tab.kind, title: tab.title, body: tab.body, createdBy: tab.created_by })),
    pages: shared.pages.map((page) => ({ page: page.page, title: page.title, ink: page.ink })),
    files: attachments,
  };
  return serializeNotesFile({ exportedAt: new Date().toISOString(), folders: [], notes: [fileNote] });
}

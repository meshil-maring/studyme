import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import { mendLatex } from '@/lib/math-text';
import { isGoodToKnow, withoutGoodToKnowSection } from '@/lib/notes';
import { removeImageRefs } from '@/lib/rich-text';
import { parseStudyMarks } from '@/lib/study-marks';

import { compareNames, getFolderPath, listAllFolders, pathFromFolders, toFolder } from './folders';
import { getSetting, setSetting, SETTINGS } from './settings';
import type {
  AttachmentKind,
  CornellRow,
  FavoriteFolder,
  Folder,
  FolderSearchResult,
  Note,
  NoteAttachment,
  NoteInput,
  NoteSearchResult,
  NoteSource,
  NoteWithPath,
  StudyMark,
} from './types';

type NoteRow = {
  id: string;
  folder_id: string | null;
  title: string;
  style: string;
  body: string;
  cornell_rows: string;
  summary: string;
  created_by: string | null;
  favorited_at: string | null;
  study_marks: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

function parseRows(json: string): CornellRow[] {
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    return value.map((row) => ({
      cue: typeof row?.cue === 'string' ? mendLatex(row.cue) : '',
      notes: typeof row?.notes === 'string' ? mendLatex(row.notes) : '',
    }));
  } catch {
    return [];
  }
}

function toNote(row: NoteRow): Note {
  const style = row.style === 'cornell' || row.style === 'handwritten' ? row.style : 'plain';
  return {
    id: row.id,
    folderId: row.folder_id,
    title: mendLatex(row.title),
    style,
    // Text an AI app wrote with "\frac" read as a form feed shows (and is edited) mended; a drawing
    // stays exactly as it was saved.
    body: style === 'handwritten' ? row.body : mendLatex(row.body),
    rows: parseRows(row.cornell_rows),
    summary: mendLatex(row.summary),
    createdBy: row.created_by ?? null,
    favoritedAt: row.favorited_at ?? null,
    studyMarks: parseStudyMarks(row.study_marks),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

/** Trims the text and drops Cornell rows that are completely empty. */
function cleanInput(input: NoteInput) {
  const rows = (input.rows ?? [])
    .map((r) => ({ cue: r.cue.trim(), notes: r.notes.trim() }))
    .filter((r) => r.cue || r.notes);
  return {
    title: input.title.trim(),
    style: input.style,
    // A drawing is saved exactly as it is.
    body: input.style === 'handwritten' ? (input.body ?? '') : (input.body ?? '').trim(),
    rows: JSON.stringify(rows),
    summary: (input.summary ?? '').trim(),
  };
}

/** The notes directly in a folder (null = top level), oldest first, with "Good to know" always last. */
export async function listNotes(db: SQLiteDatabase, folderId: string | null): Promise<Note[]> {
  const rows = await db.getAllAsync<NoteRow>(
    `SELECT * FROM notes WHERE folder_id IS ? AND deleted_at IS NULL
      ORDER BY lower(trim(title)) = 'good to know', created_at ASC`,
    folderId,
  );
  return rows.map(toNote);
}

export async function getNote(db: SQLiteDatabase, id: string): Promise<Note | null> {
  const row = await db.getFirstAsync<NoteRow>('SELECT * FROM notes WHERE id = ? AND deleted_at IS NULL', id);
  return row ? toNote(row) : null;
}

/** Creates a note. Pass `createdBy` (e.g. 'Claude') when an AI app writes it. */
export async function createNote(
  db: SQLiteDatabase,
  folderId: string | null,
  input: NoteInput & NoteSource,
): Promise<string> {
  const id = randomUUID();
  const now = new Date().toISOString();
  const note = cleanInput(input);
  await db.runAsync(
    `INSERT INTO notes (id, folder_id, title, style, body, cornell_rows, summary, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    folderId,
    note.title,
    note.style,
    note.body,
    note.rows,
    note.summary,
    input.createdBy?.trim() || null,
    now,
    now,
  );
  return id;
}

/** Changes only a note's title. A blank title is ignored. */
export async function renameNote(db: SQLiteDatabase, id: string, title: string): Promise<void> {
  if (!title.trim()) return;
  await db.runAsync('UPDATE notes SET title = ?, updated_at = ? WHERE id = ?', title.trim(), new Date().toISOString(), id);
}

export async function updateNote(db: SQLiteDatabase, id: string, input: NoteInput): Promise<void> {
  const note = cleanInput(input);
  await db.runAsync(
    `UPDATE notes SET title = ?, style = ?, body = ?, cornell_rows = ?, summary = ?, updated_at = ?
      WHERE id = ?`,
    note.title,
    note.style,
    note.body,
    note.rows,
    note.summary,
    new Date().toISOString(),
    id,
  );
}

/** Stars a note (or not). Doesn't change updated_at, like favourite cards. */
export async function setNoteFavorite(db: SQLiteDatabase, id: string, favorite: boolean): Promise<void> {
  await db.runAsync(
    'UPDATE notes SET favorited_at = ? WHERE id = ?',
    favorite ? new Date().toISOString() : null,
    id,
  );
}

/** Marks notes as Read, Important… (or takes that mark off). Doesn't change updated_at, like favourites. */
export async function setStudyMark(db: SQLiteDatabase, ids: string[], mark: StudyMark, on: boolean): Promise<void> {
  // One statement a note, not a read then a write, so switching two marks quickly keeps both. Marks from a
  // newer app version stay as they are.
  const has = `instr(',' || COALESCE(study_marks, '') || ',', ',' || ? || ',') > 0`;
  const sql = on
    ? `UPDATE notes SET study_marks = COALESCE(NULLIF(study_marks, '') || ',', '') || ? WHERE id = ? AND NOT ${has}`
    : `UPDATE notes SET study_marks = NULLIF(trim(replace(',' || study_marks || ',', ',' || ? || ',', ','), ','), '')
        WHERE id = ? AND ${has}`;
  for (const id of ids) await db.runAsync(sql, mark, id, mark);
}

/** Favourite folders and notes, newest favourite first, with where each one is. */
export async function listFavorites(
  db: SQLiteDatabase,
): Promise<{ folders: FavoriteFolder[]; notes: NoteWithPath[] }> {
  const [folderRows, noteRows, allFolders] = await Promise.all([
    db.getAllAsync<Parameters<typeof toFolder>[0] & { folder_count: number; note_count: number }>(
      `SELECT f.*,
              (SELECT COUNT(*) FROM folders c WHERE c.parent_id = f.id AND c.deleted_at IS NULL) AS folder_count,
              (SELECT COUNT(*) FROM notes n WHERE n.folder_id = f.id AND n.deleted_at IS NULL) AS note_count
         FROM folders f
        WHERE f.favorited_at IS NOT NULL AND f.deleted_at IS NULL
        ORDER BY f.favorited_at DESC`,
    ),
    db.getAllAsync<NoteRow>(
      'SELECT * FROM notes WHERE favorited_at IS NOT NULL AND deleted_at IS NULL ORDER BY favorited_at DESC',
    ),
    listAllFolders(db),
  ]);
  const byId = new Map<string, Folder>(allFolders.map((f) => [f.id, f]));
  return {
    folders: folderRows.map((row) => ({
      ...toFolder(row),
      folderCount: row.folder_count,
      noteCount: row.note_count,
      path: pathFromFolders(byId, row.parent_id),
    })),
    notes: noteRows.map(toNote).map((n) => ({ ...n, path: pathFromFolders(byId, n.folderId) })),
  };
}

/** Notes with this tag, from every folder, with where each one is. Sorted by title. */
export async function listNotesWithTag(db: SQLiteDatabase, tagId: string): Promise<NoteWithPath[]> {
  const [rows, allFolders] = await Promise.all([
    db.getAllAsync<NoteRow>(
      `SELECT n.* FROM notes n
         JOIN note_tags nt ON nt.note_id = n.id AND nt.deleted_at IS NULL
        WHERE nt.tag_id = ? AND n.deleted_at IS NULL`,
      tagId,
    ),
    listAllFolders(db),
  ]);
  const byId = new Map<string, Folder>(allFolders.map((f) => [f.id, f]));
  return rows
    .map(toNote)
    .map((n) => ({ ...n, path: pathFromFolders(byId, n.folderId) }))
    .sort((a, b) => compareNames(a.title, b.title));
}

/** Moves notes into another folder (null = top level). */
export async function moveNotes(db: SQLiteDatabase, ids: string[], folderId: string | null): Promise<void> {
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    for (const id of ids) {
      await db.runAsync('UPDATE notes SET folder_id = ?, updated_at = ? WHERE id = ?', folderId, now, id);
    }
  });
}

/** Deletes a note, and its key points in the folder's "Good to know". */
export async function deleteNote(db: SQLiteDatabase, id: string): Promise<void> {
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    const note = await getNote(db, id);
    await db.runAsync('UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, id);
    if (note && !isGoodToKnow(note)) await removeFromGoodToKnow(db, note, now);
  });
}

/**
 * Takes a deleted note's section out of its folder's "Good to know", which is
 * deleted too once nothing is left in it.
 */
async function removeFromGoodToKnow(db: SQLiteDatabase, deleted: Note, now: string): Promise<void> {
  const others = await listNotes(db, deleted.folderId);
  const title = deleted.title.trim().toLowerCase();
  // Another note with the same title still uses the section.
  if (others.some((n) => n.title.trim().toLowerCase() === title)) return;

  for (const page of others.filter(isGoodToKnow)) {
    if (page.style === 'handwritten') continue;
    // A Cornell "Good to know" keeps the points in its summary.
    const column = page.style === 'cornell' ? 'summary' : 'body';
    const text = withoutGoodToKnowSection(page[column], deleted.title);
    if (text === page[column]) continue;
    if (!text && (column === 'body' || page.rows.length === 0)) {
      await db.runAsync('UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, page.id);
    } else {
      await db.runAsync(`UPDATE notes SET ${column} = ?, updated_at = ? WHERE id = ?`, text, now, page.id);
    }
  }
}

// --- Search ----------------------------------------------------------------------

/** Escapes % and _ so they are matched as themselves in a LIKE pattern. */
function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The ids of a folder and every folder inside it (one ? = the folder). */
const IN_FOLDER = `(WITH RECURSIVE inside(id) AS (
  SELECT ?
  UNION
  SELECT f.id FROM folders f JOIN inside ON f.parent_id = inside.id WHERE f.deleted_at IS NULL
) SELECT id FROM inside)`;

/**
 * Every note inside a folder, at any depth, or every note when `folderId` is null; most recently
 * changed first. For the study assistant, which picks the ones that match a question.
 */
export async function listNotesInside(db: SQLiteDatabase, folderId: string | null): Promise<Note[]> {
  const rows = await db.getAllAsync<NoteRow>(
    `SELECT * FROM notes WHERE deleted_at IS NULL ${folderId ? `AND folder_id IN ${IN_FOLDER}` : ''}
      ORDER BY updated_at DESC`,
    ...(folderId ? [folderId] : []),
  );
  return rows.map(toNote);
}

/**
 * Notes and folders whose text contains the query (any case), with the folders they are in.
 * With `folderId`, only what's inside that folder, at any depth.
 */
export async function searchNotes(
  db: SQLiteDatabase,
  query: string,
  folderId?: string,
): Promise<{ folders: FolderSearchResult[]; notes: NoteSearchResult[] }> {
  const q = query.trim();
  if (!q) return { folders: [], notes: [] };
  const pattern = likePattern(q);
  // Narrowed in the query itself, so the limit counts only what's in the folder.
  const scope = folderId ? [folderId] : [];

  const [noteRows, folderRows, allFolders] = await Promise.all([
    db.getAllAsync<NoteRow>(
      `SELECT * FROM notes
        WHERE deleted_at IS NULL
          AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\'
               OR cornell_rows LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\')
          ${folderId ? `AND folder_id IN ${IN_FOLDER}` : ''}
        ORDER BY updated_at DESC
        LIMIT 50`,
      pattern,
      pattern,
      pattern,
      pattern,
      ...scope,
    ),
    db.getAllAsync<Parameters<typeof toFolder>[0]>(
      `SELECT * FROM folders WHERE deleted_at IS NULL AND name LIKE ? ESCAPE '\\'
        ${folderId ? `AND parent_id IN ${IN_FOLDER}` : ''} ORDER BY name LIMIT 20`,
      pattern,
      ...scope,
    ),
    listAllFolders(db),
  ]);

  const byId = new Map<string, Folder>(allFolders.map((f) => [f.id, f]));
  return {
    folders: folderRows.map(toFolder).map((f) => ({ ...f, path: pathFromFolders(byId, f.parentId) })),
    notes: noteRows
      .map(toNote)
      // The JSON column can match on its keys ("cue", "notes"); only keep real matches.
      .filter((n) => noteText(n).toLowerCase().includes(q.toLowerCase()))
      .map((n) => ({ ...n, path: pathFromFolders(byId, n.folderId) })),
  };
}

/** Which notes to show. Each part that is set narrows the list; within a part, any one matches. */
export type NoteFilters = {
  favoritesOnly: boolean;
  aiOnly: boolean;
  styles: Note['style'][];
  marks: StudyMark[];
  tagIds: string[];
};

/**
 * Notes from every folder that pass the filters (and contain the query, if there is one),
 * last edited first, with where each one is. `total` is how many notes there are in all.
 * With `folderId`, both count only what's inside that folder, at any depth.
 */
export async function filterNotes(
  db: SQLiteDatabase,
  query: string,
  filters: NoteFilters,
  folderId?: string,
): Promise<{ notes: NoteWithPath[]; total: number }> {
  const q = query.trim().toLowerCase();
  const [rows, tagged, allFolders] = await Promise.all([
    db.getAllAsync<NoteRow>(
      `SELECT * FROM notes WHERE deleted_at IS NULL
        ${folderId ? `AND folder_id IN ${IN_FOLDER}` : ''} ORDER BY updated_at DESC`,
      ...(folderId ? [folderId] : []),
    ),
    filters.tagIds.length > 0
      ? db.getAllAsync<{ note_id: string }>(
          `SELECT note_id FROM note_tags
            WHERE deleted_at IS NULL AND tag_id IN (${filters.tagIds.map(() => '?').join(', ')})`,
          ...filters.tagIds,
        )
      : [],
    listAllFolders(db),
  ]);
  const withTag = new Set(tagged.map((row) => row.note_id));
  const byId = new Map<string, Folder>(allFolders.map((f) => [f.id, f]));
  const notes = rows
    .map(toNote)
    .filter(
      (n) =>
        (!filters.favoritesOnly || n.favoritedAt !== null) &&
        (!filters.aiOnly || n.createdBy !== null) &&
        (filters.styles.length === 0 || filters.styles.includes(n.style)) &&
        (filters.marks.length === 0 || filters.marks.some((mark) => n.studyMarks.includes(mark))) &&
        (filters.tagIds.length === 0 || withTag.has(n.id)) &&
        (!q || noteText(n).toLowerCase().includes(q)),
    )
    .map((n) => ({ ...n, path: pathFromFolders(byId, n.folderId) }));
  return { notes, total: rows.length };
}

/** All the words in a note, as one string (for search and previews). */
export function noteText(note: Pick<Note, 'title' | 'style' | 'body' | 'rows' | 'summary'>): string {
  if (note.style === 'handwritten') return note.title; // the drawing has no words to find
  if (note.style === 'cornell') {
    return [note.title, ...note.rows.flatMap((r) => [r.cue, r.notes]), note.summary].join('\n');
  }
  return [note.title, note.body].join('\n');
}

// --- Attachments ---------------------------------------------------------------------

type NoteAttachmentRow = {
  id: string;
  note_id: string;
  kind: string;
  uri: string;
  name: string;
  mime_type: string | null;
  created_at: string;
  caption: string | null;
  alt_text: string | null;
  source_url: string | null;
  position: number | null;
  remote_key: string | null;
};

/**
 * A note's attachments in order. Includes ones still downloading from the account
 * (uri '', e.g. an image an AI app just added), so the note can show them as loading.
 */
export async function listNoteAttachments(db: SQLiteDatabase, noteId: string): Promise<NoteAttachment[]> {
  const rows = await db.getAllAsync<NoteAttachmentRow>(
    `SELECT * FROM note_attachments
      WHERE note_id = ? AND deleted_at IS NULL AND (uri != '' OR remote_key IS NOT NULL)
      ORDER BY position ASC, created_at ASC`,
    noteId,
  );
  return rows.map((row) => ({
    id: row.id,
    noteId: row.note_id,
    kind: row.kind as AttachmentKind,
    uri: row.uri,
    name: row.name,
    mimeType: row.mime_type,
    createdAt: row.created_at,
    caption: row.caption || null,
    altText: row.alt_text || null,
    sourceUrl: row.source_url || null,
    position: row.position ?? 0,
    remoteKey: row.remote_key,
  }));
}

export async function addNoteAttachment(
  db: SQLiteDatabase,
  noteId: string,
  input: { kind: AttachmentKind; uri: string; name: string; mimeType?: string | null },
): Promise<string> {
  const id = randomUUID();
  // After the note's other attachments (including ones an AI app added).
  await db.runAsync(
    `INSERT INTO note_attachments (id, note_id, kind, uri, name, mime_type, created_at, position)
     VALUES (?, ?, ?, ?, ?, ?, ?,
       (SELECT COALESCE(MAX(position), -1) + 1 FROM note_attachments WHERE note_id = ? AND deleted_at IS NULL))`,
    id,
    noteId,
    input.kind,
    input.uri,
    input.name,
    input.mimeType ?? null,
    new Date().toISOString(),
    noteId,
  );
  return id;
}

export async function deleteNoteAttachment(db: SQLiteDatabase, id: string): Promise<void> {
  await db.runAsync('UPDATE note_attachments SET deleted_at = ? WHERE id = ?', new Date().toISOString(), id);
}

/** What a note says, without its title. */
export type NoteText = Pick<Note, 'style' | 'body' | 'rows' | 'summary'>;

/** The note's text without the lines that show this image (its ":::image" lines, e.g. in a Cornell row). */
export function textWithoutImage(text: NoteText, image: Pick<NoteAttachment, 'id' | 'remoteKey'>): NoteText {
  if (text.style === 'handwritten') return text; // a drawing has no such lines
  // A line names an image by its attachment's id or its stored file's.
  const refs = [image.id, image.remoteKey?.split('/').pop() ?? ''].filter(Boolean);
  const clean = (part: string) => removeImageRefs(part, refs);
  return {
    style: text.style,
    body: clean(text.body),
    rows: text.rows.map(({ cue, notes }) => ({ cue, notes: clean(notes) })),
    summary: clean(text.summary),
  };
}

/** Takes an image off a note: out of its text, where the text shows it, and off its attachments. */
export async function deleteNoteImage(
  db: SQLiteDatabase,
  noteId: string,
  image: Pick<NoteAttachment, 'id' | 'remoteKey'>,
): Promise<void> {
  await db.withTransactionAsync(async () => {
    const note = await getNote(db, noteId);
    if (note) {
      const { style, body, rows, summary } = note;
      const text = textWithoutImage({ style, body, rows, summary }, image);
      // A note that doesn't show it in its text isn't edited.
      if (JSON.stringify(text) !== JSON.stringify({ style, body, rows, summary })) {
        await updateNote(db, noteId, { title: note.title, ...text });
      }
    }
    await deleteNoteAttachment(db, image.id);
  });
}

/** Remembers this note as the last one read, for "Continue Studying" on Home. */
export async function markNoteRead(db: SQLiteDatabase, id: string): Promise<void> {
  await setSetting(db, SETTINGS.lastReadNote, JSON.stringify({ id, at: new Date().toISOString() }));
}

/** The note read most recently, when it was read and where it is (null if none, or it was deleted). */
export type LastReadNote = { note: Note; readAt: string; folder: string };

export async function getLastReadNote(db: SQLiteDatabase): Promise<LastReadNote | null> {
  const saved = await getSetting(db, SETTINGS.lastReadNote);
  if (!saved) return null;
  let last: { id?: unknown; at?: unknown };
  try {
    last = JSON.parse(saved);
  } catch {
    return null;
  }
  if (typeof last.id !== 'string' || typeof last.at !== 'string') return null;
  const note = await getNote(db, last.id);
  if (!note) return null;
  const path = await getFolderPath(db, note.folderId);
  return { note, readAt: last.at, folder: path.map((p) => p.name).join(' / ') };
}

/** A note's title and folder, without its text. */
export type NoteTitle = { id: string; title: string; folderId: string | null };

/** Every note's title and folder, most recently changed first (to link to one, or find the one a link names). */
export async function listNoteTitles(db: SQLiteDatabase): Promise<NoteTitle[]> {
  const rows = await db.getAllAsync<{ id: string; title: string; folder_id: string | null }>(
    'SELECT id, title, folder_id FROM notes WHERE deleted_at IS NULL ORDER BY updated_at DESC',
  );
  return rows.map((row) => ({ id: row.id, title: row.title, folderId: row.folder_id }));
}

/** A note a note link ("[[1990 history]]", lib/rich-text.ts) names, and the section in it it goes to. */
export type LinkedNote = { note: Note; section: string | null };

/** A title as links compare them: any case, spacing or brackets ("[", "]" and "|" can't be in a link). */
const linkTitle = (title: string) =>
  title
    .normalize('NFKC')
    .replace(/[[\]|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/**
 * The note a link names. `target` is what the link holds before any "|": a title, maybe with "#"
 * and a section after it. A title with "#" in it ("C# basics") is tried whole first, then split at
 * each "#". With several notes of that title, the one in the folder of `from` (the note the link is
 * in) is picked, else the one changed last. No title ("[[#Causes]]") is `from` itself.
 */
export async function findLinkedNote(db: SQLiteDatabase, target: string, from: string | null): Promise<LinkedNote | null> {
  const fromNote = from ? await getNote(db, from) : null;
  const tries: { title: string; section: string | null }[] = [{ title: target, section: null }];
  for (let at = target.indexOf('#'); at !== -1; at = target.indexOf('#', at + 1)) {
    tries.push({ title: target.slice(0, at), section: target.slice(at + 1).trim() || null });
  }
  const rows = await listNoteTitles(db);
  for (const { title, section } of tries) {
    if (!linkTitle(title)) {
      if (fromNote && section) return { note: fromNote, section };
      continue;
    }
    const named = rows.filter((row) => linkTitle(row.title) === linkTitle(title));
    if (named.length === 0) continue;
    const others = named.filter((row) => row.id !== fromNote?.id);
    const pick = others.find((row) => fromNote && row.folderId === fromNote.folderId) ?? others[0] ?? named[0];
    const note = await getNote(db, pick.id);
    if (note) return { note, section };
  }
  return null;
}

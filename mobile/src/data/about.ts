// The size and tags shown in the Details sheet.
import type { SQLiteDatabase } from 'expo-sqlite';

import { fileSize } from '@/lib/attachment-files';

export type ItemKind = 'folder' | 'note' | 'deck' | 'card';

/** `tags` is null for decks and cards, which have none. `bytes` counts text and the files on this device. */
export type About = { bytes: number; tags: string[] | null };

/** How much room text takes, as UTF-8. */
function textBytes(...values: unknown[]): number {
  return values.reduce<number>((sum, v) => sum + (typeof v === 'string' ? new TextEncoder().encode(v).length : 0), 0);
}

// The folder and every folder inside it.
const SUBTREE = `WITH RECURSIVE subtree(id) AS (
  SELECT ?
  UNION ALL
  SELECT f.id FROM folders f JOIN subtree ON f.parent_id = subtree.id WHERE f.deleted_at IS NULL
)`;

/** Which notes or cards an item holds, as a SQL list with one `?` for the item's id. */
const INSIDE = {
  folder: `SELECT id FROM notes WHERE deleted_at IS NULL AND folder_id IN (${SUBTREE} SELECT id FROM subtree)`,
  note: 'SELECT id FROM notes WHERE deleted_at IS NULL AND id = ?',
  deck: 'SELECT id FROM cards WHERE deleted_at IS NULL AND deck_id = ?',
  card: 'SELECT id FROM cards WHERE deleted_at IS NULL AND id = ?',
};

type TextRow = Record<string, unknown> & { uri?: string };

export async function getAbout(db: SQLiteDatabase, kind: ItemKind, id: string): Promise<About> {
  const inside = INSIDE[kind];
  const ofNotes = kind === 'folder' || kind === 'note';
  const all = (sql: string) => db.getAllAsync<TextRow>(sql, id);

  const items = await all(
    ofNotes
      ? `SELECT title, body, cornell_rows, summary FROM notes WHERE id IN (${inside})`
      : `SELECT front, back FROM cards WHERE id IN (${inside})`,
  );
  const files = await all(
    `SELECT uri FROM ${ofNotes ? 'note_attachments' : 'attachments'}
      WHERE deleted_at IS NULL AND ${ofNotes ? 'note_id' : 'card_id'} IN (${inside})`,
  );
  const pages = ofNotes ? await all(`SELECT ink FROM note_pages WHERE deleted_at IS NULL AND note_id IN (${inside})`) : [];

  const bytes =
    [...items, ...pages].reduce((sum, row) => sum + textBytes(...Object.values(row)), 0) +
    files.reduce((sum, file) => sum + (file.uri ? fileSize(file.uri) : 0), 0);

  const tags = ofNotes
    ? (
        await db.getAllAsync<{ name: string }>(
          `SELECT DISTINCT t.name FROM tags t JOIN note_tags nt ON nt.tag_id = t.id
            WHERE t.deleted_at IS NULL AND nt.deleted_at IS NULL AND nt.note_id IN (${inside})
            ORDER BY lower(t.name)`,
          id,
        )
      ).map((t) => t.name)
    : null;

  return { bytes, tags };
}

/** "820 B", "12 KB", "1.4 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

import type { SQLiteDatabase } from 'expo-sqlite';

import { createFolder, deleteFolder, getFolder, listFolders } from '@/data/folders';
import { addNoteAttachment, createNote, deleteNote, getNote, listNoteAttachments, listNotes } from '@/data/notes';
import {
  countTrash,
  daysLeft,
  deleteForever,
  emptyTrash,
  listTrash,
  purgeOldTrash,
  restoreFromTrash,
  TRASH_DAYS,
} from '@/data/trash';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;

beforeEach(async () => {
  db = await createTestDb();
});

const note = (folderId: string | null, title: string) => createNote(db, folderId, { title, style: 'plain', body: 'text' });

/** Class 10 › Physics (with a note) › Motion (with a note) */
async function makeTree() {
  const classId = await createFolder(db, { parentId: null, name: 'Class 10' });
  const physics = await createFolder(db, { parentId: classId, name: 'Physics' });
  const motion = await createFolder(db, { parentId: physics, name: 'Motion' });
  const forces = await note(physics, 'Forces');
  const speed = await note(motion, 'Speed');
  return { classId, physics, motion, forces, speed };
}

describe('recycle bin', () => {
  it('keeps a deleted note in the bin and restores it to its folder', async () => {
    const { physics, forces } = await makeTree();
    await deleteNote(db, forces);

    expect(await getNote(db, forces)).toBeNull();
    const bin = await listTrash(db);
    expect(bin).toEqual([
      expect.objectContaining({ kind: 'note', id: forces, name: 'Forces', path: [expect.anything(), expect.objectContaining({ name: 'Physics' })] }),
    ]);

    expect(await restoreFromTrash(db, 'note', forces)).toBe(physics);
    expect((await getNote(db, forces))?.folderId).toBe(physics);
    expect(await countTrash(db)).toBe(0);
  });

  it('shows a deleted folder once, and restores everything that went in with it', async () => {
    const { classId, physics, motion, forces, speed } = await makeTree();
    await deleteFolder(db, physics);

    const bin = await listTrash(db);
    expect(bin).toHaveLength(1);
    expect(bin[0]).toMatchObject({ kind: 'folder', id: physics, folderCount: 1, noteCount: 2 });

    await restoreFromTrash(db, 'folder', physics);
    expect((await listFolders(db, classId)).map((f) => f.id)).toEqual([physics]);
    expect(await getFolder(db, motion)).not.toBeNull();
    expect(await getNote(db, forces)).not.toBeNull();
    expect(await getNote(db, speed)).not.toBeNull();
  });

  it('keeps a note deleted before its folder as its own item, and leaves it out of the folder restore', async () => {
    const { physics, forces, speed, motion } = await makeTree();
    await deleteNote(db, speed);
    await new Promise((r) => setTimeout(r, 5));
    await deleteFolder(db, physics);

    const bin = await listTrash(db);
    expect(bin.map((i) => i.id).sort()).toEqual([physics, speed].sort());

    await restoreFromTrash(db, 'folder', physics);
    expect(await getNote(db, forces)).not.toBeNull();
    expect(await getNote(db, speed)).toBeNull();
    expect(await restoreFromTrash(db, 'note', speed)).toBe(motion);
  });

  it('restores to the top level when the folder it was in is gone', async () => {
    const { physics, forces } = await makeTree();
    await deleteNote(db, forces);
    await new Promise((r) => setTimeout(r, 5));
    await deleteFolder(db, physics);
    await deleteForever(db, 'folder', physics);

    expect(await restoreFromTrash(db, 'note', forces)).toBeNull();
    expect((await listNotes(db, null)).map((n) => n.id)).toEqual([forces]);
  });

  it('gives a restored folder a new name when its name is taken', async () => {
    const { classId, physics } = await makeTree();
    await deleteFolder(db, physics);
    await createFolder(db, { parentId: classId, name: 'Physics' });

    await restoreFromTrash(db, 'folder', physics);
    expect((await getFolder(db, physics))?.name).toBe('Physics (2)');
  });

  it('keeps attachments while in the bin, and deletes them for good', async () => {
    const { forces } = await makeTree();
    await addNoteAttachment(db, forces, { kind: 'image', uri: 'file:///a.png', name: 'a.png', mimeType: 'image/png' });
    await deleteNote(db, forces);
    await restoreFromTrash(db, 'note', forces);
    expect(await listNoteAttachments(db, forces)).toHaveLength(1);

    await deleteNote(db, forces);
    await deleteForever(db, 'note', forces);
    expect(await listTrash(db)).toEqual([]);
    const left = await db.getAllAsync<{ deleted_at: string | null }>('SELECT deleted_at FROM note_attachments WHERE note_id = ?', forces);
    expect(left.every((a) => a.deleted_at !== null)).toBe(true);
    // Gone for good: it can't be restored.
    await restoreFromTrash(db, 'note', forces);
    expect(await getNote(db, forces)).toBeNull();
  });

  it('empties the bin, folder contents included', async () => {
    const { physics, classId } = await makeTree();
    const other = await note(classId, 'Other');
    await deleteFolder(db, physics);
    await deleteNote(db, other);
    expect(await countTrash(db)).toBe(2);

    await emptyTrash(db);
    expect(await countTrash(db)).toBe(0);
    const purged = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM notes WHERE purged_at IS NULL AND deleted_at IS NOT NULL');
    expect(purged?.n).toBe(0);
  });

  it(`empties items deleted more than ${TRASH_DAYS} days ago`, async () => {
    const { forces, speed } = await makeTree();
    await deleteNote(db, forces);
    await deleteNote(db, speed);
    const old = new Date(Date.now() - (TRASH_DAYS + 1) * 86_400_000).toISOString();
    await db.runAsync('UPDATE notes SET deleted_at = ? WHERE id = ?', old, forces);

    expect(await purgeOldTrash(db)).toBe(1);
    expect((await listTrash(db)).map((i) => i.id)).toEqual([speed]);
  });

  it('counts the days left', () => {
    const now = new Date('2026-12-06T12:00:00Z');
    expect(daysLeft('2026-12-06T12:00:00Z', now)).toBe(TRASH_DAYS);
    expect(daysLeft('2026-11-01T12:00:00Z', now)).toBe(0);
  });
});

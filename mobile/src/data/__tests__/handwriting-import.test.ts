import type { SQLiteDatabase } from 'expo-sqlite';

import { findNoteImage } from '@/components/notes/note-images';
import { createFolder } from '@/data/folders';
import { copyImportFiles, saveImportedNote, type SavedFile } from '@/data/handwriting-import';
import { listNoteTabs } from '@/data/note-tabs';
import { getNote, listNoteAttachments, searchNotes } from '@/data/notes';
import { collectChanges, downloadMissingFiles, uploadPendingFiles, type FileTransport } from '@/data/sync';
import { AI_AUTHOR } from '@/lib/ai';
import type { NoteFile } from '@/lib/handwriting-import';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const noteFile = (fileId: string, extra: Partial<NoteFile> = {}): NoteFile => ({
  fileId,
  key: `u/user-1/${fileId}`,
  mimeType: 'image/jpeg',
  name: `${fileId}.jpg`,
  caption: '',
  altText: '',
  sourceUrl: null,
  kind: 'image',
  ...extra,
});

const transport = (): jest.Mocked<FileTransport> => ({
  upload: jest.fn(),
  downloadUrls: jest.fn(async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, `https://files.example/${k}`]))),
  download: jest.fn(async (_url: string, file: { id: string; name: string; mimeType: string | null }) => `file:///attachments/${file.id}`),
});

describe('saving an imported note', () => {
  it('saves the note, its tabs and its files in the chosen folder, like any note', async () => {
    const folder = await createFolder(db, { parentId: null, name: 'Biology' });
    const files: SavedFile[] = [
      { ...noteFile('web-1', { caption: 'Reference picture: Plant cell. Provided by Wikimedia Commons.', sourceUrl: 'https://commons.wikimedia.org/wiki/File:Cell.png' }), uri: '' },
      { ...noteFile('scan', { kind: 'pdf', mimeType: 'application/pdf', name: 'scan.pdf', altText: 'Handwritten pages: scan.pdf' }), uri: 'file:///kept/scan.pdf' },
    ];
    const id = await saveImportedNote(db, {
      folderId: folder,
      title: '  Plant cells ',
      body: 'Chloroplasts make sugar.\n\n:::image web-1',
      tabs: [
        { kind: 'key_points', title: 'Key points', body: '- Chloroplasts make sugar' },
        { kind: 'qa', title: 'Questions & answers', body: 'Q: What makes sugar?\nA: Chloroplasts.' },
      ],
      files,
    });

    expect(await getNote(db, id)).toMatchObject({ title: 'Plant cells', style: 'plain', folderId: folder, createdBy: AI_AUTHOR });
    expect((await listNoteTabs(db, id)).map((t) => [t.kind, t.title])).toEqual([
      ['key_points', 'Key points'],
      ['qa', 'Questions & answers'],
    ]);
    const attachments = await listNoteAttachments(db, id);
    expect(attachments).toMatchObject([
      { kind: 'image', uri: '', remoteKey: 'u/user-1/web-1', caption: files[0].caption, sourceUrl: files[0].sourceUrl, position: 0 },
      { kind: 'pdf', uri: 'file:///kept/scan.pdf', remoteKey: 'u/user-1/scan', name: 'scan.pdf', altText: 'Handwritten pages: scan.pdf', position: 1 },
    ]);
    // The note's ":::image web-1" line finds its picture by the stored file's id.
    expect(findNoteImage(attachments, 'web-1')?.id).toBe(attachments[0].id);
    // Search finds it like any note.
    expect((await searchNotes(db, 'chloroplasts')).notes.map((n) => n.id)).toContain(id);
  });

  it('syncs the rows but never uploads the files again; one not on this device yet is downloaded', async () => {
    const id = await saveImportedNote(db, {
      folderId: null,
      title: '',
      body: 'Text',
      tabs: [],
      files: [
        { ...noteFile('crop-1'), uri: '' },
        { ...noteFile('photo-1'), uri: 'file:///kept/photo-1.jpg' },
      ],
    });
    expect((await getNote(db, id))?.title).toBe('Handwritten notes');
    const { changes } = await collectChanges(db);
    expect(changes.filter((c) => c.table === 'note_attachments').map((c) => c.data.remote_key)).toEqual(
      expect.arrayContaining(['u/user-1/crop-1', 'u/user-1/photo-1']),
    );

    const files = transport();
    expect(await uploadPendingFiles(db, files)).toMatchObject({ uploaded: 0, failed: 0 });
    expect(files.upload).not.toHaveBeenCalled();
    expect(await downloadMissingFiles(db, files)).toBe(1);
    expect(files.downloadUrls).toHaveBeenCalledWith(['u/user-1/crop-1']);
  });

  it('saves nothing when part of it fails', async () => {
    await expect(
      saveImportedNote(db, {
        folderId: null,
        title: 'Broken',
        body: 'Text',
        tabs: [],
        files: [{ ...noteFile('a'), kind: null as never, uri: '' }],
      }),
    ).rejects.toThrow();
    expect((await searchNotes(db, 'Broken')).notes).toEqual([]);
  });
});

describe('copies of the files on this device', () => {
  it('keeps the files picked here, downloads the rest, and leaves one that fails for the next sync', async () => {
    const files = transport();
    files.download.mockImplementation(async (_url, file) => {
      if (file.id === 'web-1') throw new Error('offline');
      return `file:///attachments/${file.id}`;
    });
    const keep = jest.fn(async (copy: { uri: string }) => `${copy.uri}.kept`);
    const copies = await copyImportFiles(
      [noteFile('crop-1'), noteFile('web-1'), noteFile('photo-1')],
      new Map([['photo-1', { uri: 'file:///cache/photo.jpg', name: 'photo.jpg', mimeType: 'image/jpeg' }]]),
      files,
      keep,
    );
    expect(copies.map((c) => [c.fileId, c.uri])).toEqual([
      ['crop-1', 'file:///attachments/crop-1'],
      ['web-1', ''],
      ['photo-1', 'file:///cache/photo.jpg.kept'],
    ]);
    expect(files.downloadUrls).toHaveBeenCalledWith(['u/user-1/crop-1', 'u/user-1/web-1']);
  });

  it('leaves them all for the next sync when the links cannot be fetched', async () => {
    const files = transport();
    files.downloadUrls.mockRejectedValue(new Error('offline'));
    const copies = await copyImportFiles([noteFile('crop-1')], new Map(), files, jest.fn());
    expect(copies[0].uri).toBe('');
    expect(files.download).not.toHaveBeenCalled();
  });
});

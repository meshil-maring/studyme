import {
  describeNotesFile,
  fileNameFor,
  NOTES_FORMAT,
  NotesFileError,
  readImportFile,
  readNotesFile,
  serializeNotesFile,
  type FileNote,
} from '@/lib/studyme-file';

const fileNote = (change: Partial<FileNote> = {}): FileNote => ({
  id: 'n1',
  folder: null,
  title: 'Cells',
  style: 'plain',
  body: 'Text',
  rows: [],
  summary: '',
  createdBy: null,
  tags: [],
  tabs: [],
  pages: [],
  files: [],
  ...change,
});

describe('StudyMe files', () => {
  it('read back what was written', () => {
    const written = {
      exportedAt: '2026-12-05T10:00:00.000Z',
      folders: [
        { id: 'f1', parent: null, name: 'Biology' },
        { id: 'f2', parent: 'f1', name: 'Cells' },
      ],
      notes: [
        fileNote({
          folder: 'f2',
          createdBy: 'Claude',
          tags: [{ name: 'exam', color: 'red' }],
          tabs: [{ kind: 'qa' as const, title: 'Q&A', body: 'Q: a\nA: b', createdBy: null }],
          pages: [{ page: 'h1', title: 'Cells', ink: '{"v":1}' }],
          files: [
            {
              id: 'img-1',
              fileId: null,
              kind: 'image' as const,
              name: 'a.png',
              mimeType: 'image/png',
              caption: null,
              altText: null,
              sourceUrl: 'https://commons.wikimedia.org/wiki/File:A.png',
              position: 0,
              data: 'AAAA',
            },
            { id: 'img-2', fileId: null, kind: 'image' as const, name: 'b.png', mimeType: 'image/png', caption: null, altText: null, position: 1, data: 'BBBB' },
          ],
        }),
      ],
    };
    const text = serializeNotesFile(written);
    expect(JSON.parse(text)).toMatchObject({ format: NOTES_FORMAT, version: 1 });
    expect(readNotesFile(text)).toEqual({ format: NOTES_FORMAT, version: 1, ...written });
  });

  it('keep an image source only when it is an https link', () => {
    const text = JSON.stringify({
      format: NOTES_FORMAT,
      version: 1,
      notes: [
        fileNote({
          files: [
            { id: 'a', fileId: null, kind: 'image', name: 'a.png', mimeType: null, sourceUrl: 'javascript:alert(1)', data: 'AAAA' },
            { id: 'b', fileId: null, kind: 'image', name: 'b.png', mimeType: null, sourceUrl: 'http://example.com/b.png', data: 'AAAA' },
          ],
        }),
      ],
    });
    expect(readNotesFile(text).notes[0].files.map((f) => f.sourceUrl)).toEqual([undefined, undefined]);
  });

  it('turn away what isn’t one, and files from a newer app', () => {
    expect(() => readNotesFile('not json')).toThrow(NotesFileError);
    expect(() => readNotesFile('{"format":"other"}')).toThrow("This file isn't a StudyMe notes file.");
    expect(() => readNotesFile(JSON.stringify({ format: NOTES_FORMAT, version: 99, notes: [fileNote()] }))).toThrow('newer version');
    expect(() => readNotesFile(JSON.stringify({ format: NOTES_FORMAT, version: 1, notes: [] }))).toThrow('There are no notes in this file.');
  });

  it('keep only what fits: good files, ten tabs, three tags, folders without loops', () => {
    const file = readNotesFile(
      JSON.stringify({
        format: NOTES_FORMAT,
        version: 1,
        folders: [
          { id: 'a', parent: 'b', name: 'A' },
          { id: 'b', parent: 'a', name: 'B' },
          { id: 'c', parent: 'missing', name: 'C' },
          { id: 'c', parent: null, name: 'Same id again' },
        ],
        notes: [
          {
            folder: 'nowhere',
            style: 'fancy',
            tabs: Array.from({ length: 12 }, (_, i) => ({ kind: i === 0 ? 'odd' : 'key_points', title: `T${i}`, body: '' })),
            tags: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: ' ' }],
            files: [
              { id: 'ok-1', kind: 'image', data: 'QUJD' },
              { id: 'bad id!', kind: 'image', data: 'QUJD' },
              { id: 'no-data', kind: 'image' },
              { id: 'bad-data', kind: 'image', data: '<svg>' },
              { id: 'link', kind: 'pdf', url: 'https://example.com/x.pdf' },
              { id: 'script-link', kind: 'pdf', url: 'javascript:alert(1)' },
              { id: 'odd-kind', kind: 'video', data: 'QUJD' },
            ],
          },
        ],
      }),
    );
    // A loop is broken; a missing parent becomes the top.
    expect(file.folders.map((f) => [f.id, f.parent])).toEqual([
      ['a', null],
      ['b', 'a'],
      ['c', null],
    ]);
    const [note] = file.notes;
    expect(note).toMatchObject({ id: 'note-1', title: 'Untitled note', folder: null, style: 'plain' });
    expect(note.tabs).toHaveLength(10);
    expect(note.tabs[0].kind).toBe('custom');
    expect(note.tags.map((t) => t.name)).toEqual(['a', 'b', 'c']);
    expect(note.files.map((f) => f.id)).toEqual(['ok-1', 'link']);
    expect(note.files[0].name).toBe('Image');
  });

  it('import Markdown and text files as a note, titled by their first heading or name', () => {
    const md = readImportFile('cells.md', '﻿# The **cell**\r\nSmallest unit.\r\n');
    expect(md.notes[0]).toMatchObject({ title: 'The cell', body: '# The **cell**\nSmallest unit.', style: 'plain' });
    expect(readImportFile('Plant_cells.txt', 'Walls.').notes[0].title).toBe('Plant cells');
    // A .md file that starts like JSON is still text.
    expect(readImportFile('x.md', '{ not a studyme file').notes[0].body).toBe('{ not a studyme file');
    expect(() => readImportFile('photo.jpg', 'xx')).toThrow('StudyMeAI can import .studyme files');
    expect(() => readImportFile('empty.txt', '  ')).toThrow('This file is empty.');
    expect(() => readImportFile('notes.studyme', '{"format":"x"}')).toThrow("This file isn't a StudyMe notes file.");
  });

  it('describe what they hold and name files safely', () => {
    expect(describeNotesFile({ notes: [fileNote()], folders: [] })).toBe('1 note');
    expect(describeNotesFile({ notes: [fileNote(), fileNote()], folders: [{ id: 'f', parent: null, name: 'F' }] })).toBe('2 notes in 1 folder');
    expect(fileNameFor('Cells: part 1/2?', 'pdf')).toBe('Cells part 1 2.pdf');
    expect(fileNameFor('...', 'studyme')).toBe('StudyMe notes.studyme');
  });
});

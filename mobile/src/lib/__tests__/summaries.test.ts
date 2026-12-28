import type { Note } from '@/data/types';
import { folderSource, formatLabel, summaryTitle } from '@/lib/summaries';

const note = (title: string, body: string, createdAt: string, extra: Partial<Note> = {}): Note => ({
  id: title,
  folderId: 'f',
  title,
  style: 'plain',
  body,
  rows: [],
  summary: '',
  createdBy: null,
  favoritedAt: null,
  studyMarks: [],
  createdAt,
  updatedAt: createdAt,
  deletedAt: null,
  ...extra,
});

describe('folderSource', () => {
  it('puts the notes together oldest first, each under its title, leaving out handwritten ones', () => {
    const source = folderSource([
      note('Second', 'Part two.', '2026-12-02'),
      note('First', 'Part one.', '2026-12-01'),
      note('Drawing', '{"strokes":[]}', '2026-12-03', { style: 'handwritten' }),
    ]);
    expect(source).toEqual({ text: '# First\n\nPart one.\n\n# Second\n\nPart two.', included: 2, total: 2 });
  });

  it('stops before the size limit, saying how many notes went in', () => {
    const notes = [note('A', 'a'.repeat(60), '1'), note('B', 'b'.repeat(60), '2'), note('C', 'c'.repeat(60), '3')];
    const source = folderSource(notes, 150);
    expect(source.included).toBe(2);
    expect(source.total).toBe(3);
    expect(source.text.length).toBeLessThanOrEqual(150);
  });

  it('sends part of a first note that is too long on its own', () => {
    expect(folderSource([note('Long', 'x'.repeat(500), '1')], 100).text).toHaveLength(100);
  });
});

describe('titles', () => {
  it('names a saved summary after its source and format', () => {
    expect(summaryTitle('Photosynthesis', 'exam')).toBe('Photosynthesis: Exam preparation');
    expect(summaryTitle('  ', 'quick')).toBe('Untitled: Quick summary');
    expect(formatLabel('last_minute')).toBe('Last-minute revision');
  });
});

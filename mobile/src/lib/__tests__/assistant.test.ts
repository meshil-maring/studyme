import type { Note } from '@/data/types';
import { chatTitle, keywords, MANY_NOTES_CHARS, matchScore, MAX_NOTES, pickSources, scopeForPrompt, scopeLabel } from '@/lib/assistant';

const note = (id: string, title: string, body: string, extra: Partial<Note> = {}): Note => ({
  id,
  folderId: null,
  title,
  style: 'plain',
  body,
  rows: [],
  summary: '',
  createdBy: null,
  favoritedAt: null,
  studyMarks: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  deletedAt: null,
  ...extra,
});

describe('keywords and matchScore', () => {
  it('keeps the words that say what a question is about', () => {
    expect(keywords('What is the Speedup of a parallel program?')).toEqual(['speedup', 'parallel', 'program']);
  });

  it('counts title words most, and repeats in the text up to five', () => {
    expect(matchScore({ title: 'Speedup', text: 'speedup speedup' }, ['speedup'])).toBe(7);
    expect(matchScore({ title: 'Other', text: 'x x x x x x x'.replace(/x/g, 'cache') }, ['cache'])).toBe(5);
  });
});

describe('pickSources', () => {
  const notes = [
    note('a', 'Cells', 'Cells have a nucleus and a membrane.'),
    note('b', 'Parallel speedup', 'Speedup is T(1) divided by T(p). Efficiency is speedup over p.'),
    note('c', 'Handwritten', '{"strokes":[]}', { style: 'handwritten' }),
  ];

  it('sends the whole of one picked note', () => {
    const picked = pickSources({ kind: 'note', id: 'b', title: 'Parallel speedup' }, notes, 'anything');
    expect(picked.sources).toEqual([{ ref: 'N1', title: 'Parallel speedup', body: notes[1].body }]);
    expect(picked.notes.get('N1')).toEqual({ noteId: 'b', title: 'Parallel speedup' });
  });

  it('picks the notes that match the question, best first, leaving out notes with no text', () => {
    const picked = pickSources({ kind: 'all' }, notes, 'How do I work out efficiency from speedup?');
    expect(picked.sources.map((s) => s.title)).toEqual(['Parallel speedup']);
  });

  it('falls back to the most recent notes when nothing matches', () => {
    const picked = pickSources({ kind: 'all' }, notes, 'Help me revise');
    expect(picked.sources.map((s) => s.title)).toEqual(['Cells', 'Parallel speedup']);
  });

  it('stays within the size and count budget', () => {
    const many = Array.from({ length: 30 }, (_, i) => note(`n${i}`, `Topic ${i} energy`, 'energy '.repeat(3000)));
    const picked = pickSources({ kind: 'folder', id: 'f', name: 'Physics' }, many, 'energy');
    expect(picked.sources.length).toBeLessThanOrEqual(MAX_NOTES);
    expect(picked.sources.reduce((sum, s) => sum + s.body.length, 0)).toBeLessThanOrEqual(MANY_NOTES_CHARS + 10);
  });

  it('sends nothing for general questions', () => {
    expect(pickSources({ kind: 'none' }, notes, 'speedup').sources).toEqual([]);
  });

  it('reads a Cornell note as cue headings and notes', () => {
    const cornell = note('d', 'Laws', '', { style: 'cornell', rows: [{ cue: 'Newton', notes: 'F = ma' }] });
    expect(pickSources({ kind: 'note', id: 'd', title: 'Laws' }, [cornell], 'x').sources[0].body).toBe('## Newton\nF = ma');
  });
});

describe('labels', () => {
  it('names the scope for the prompt and the screen', () => {
    expect(scopeForPrompt({ kind: 'folder', id: 'f', name: 'Biology' })).toBe('the folder "Biology"');
    expect(scopeForPrompt({ kind: 'none' })).toBeUndefined();
    expect(scopeLabel({ kind: 'all' })).toBe('All my notes');
    expect(scopeLabel({ kind: 'none' })).toBe('General (no notes)');
  });

  it('titles a chat from the first line of its first question', () => {
    expect(chatTitle('  What is   speedup?\nAnd more')).toBe('What is speedup?');
    expect(chatTitle('a'.repeat(80))).toHaveLength(58);
  });
});

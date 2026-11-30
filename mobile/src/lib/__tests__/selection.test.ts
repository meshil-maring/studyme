import type { Note } from '@/data/types';
import { cardFromSelection, locateSelection, toggleSelectionHighlight, type ReaderSelection } from '@/lib/selection';

const note = (body: string, extra: Partial<Note> = {}): Note => ({
  id: 'n1',
  folderId: null,
  title: 'Parallel computing',
  style: 'plain',
  body,
  rows: [],
  summary: '',
  createdBy: null,
  favoritedAt: null,
  createdAt: '',
  updatedAt: '',
  deletedAt: null,
  ...extra,
});

const pick = (text: string, position: number | null = null, section: string | null = null): ReaderSelection => ({
  text,
  position,
  section,
});

describe('toggleSelectionHighlight', () => {
  it('highlights the picked words', () => {
    const n = note('## Advantages\n- Faster execution.\n- Makes better use of multiple processors.');
    expect(toggleSelectionHighlight(n, pick('Makes better'))?.body).toBe(
      '## Advantages\n- Faster execution.\n- ==Makes better== use of multiple processors.',
    );
  });

  it('takes in whole words when the selection starts or ends part way through one', () => {
    const n = note('Makes better use of multiple processors.');
    expect(toggleSelectionHighlight(n, pick('kes better use of multiple proces'))?.body).toBe(
      '==Makes better use of multiple processors.==',
    );
  });

  it('takes the highlight off when everything picked is highlighted already', () => {
    const n = note('Some ==highlighted words== here.');
    expect(toggleSelectionHighlight(n, pick('highlighted words'))?.body).toBe('Some highlighted words here.');
  });

  it('picks the match nearest to where the selection was on the page', () => {
    const n = note('the cache is fast. ' + 'filler '.repeat(40) + 'the cache is fast.');
    const late = toggleSelectionHighlight(n, pick('cache is', 0.95));
    expect(late?.body.startsWith('the cache is fast.')).toBe(true);
    expect(late?.body.endsWith('the ==cache is== fast.')).toBe(true);
    const early = toggleSelectionHighlight(n, pick('cache is', 0.01));
    expect(early?.body.startsWith('the ==cache is== fast.')).toBe(true);
  });

  it('leaves out a heading number the page shows but the text does not have', () => {
    const n = note('## Paradigms of Parallel Computing\nText under it.');
    expect(toggleSelectionHighlight(n, pick('2 Paradigms of Parallel'))?.body).toBe(
      '## ==Paradigms of Parallel== Computing\nText under it.',
    );
  });

  it('leaves out the numbers of a numbered list', () => {
    const n = note('1. The computer takes an array.\n2. A single instruction is given.\n3. Results.');
    expect(toggleSelectionHighlight(n, pick('1. The computer takes an array.\n2. A single instruction'))?.body).toBe(
      '1. ==The computer takes an array.==\n2. ==A single instruction== is given.\n3. Results.',
    );
  });

  it('finds text in a Cornell row and changes only that row', () => {
    const n = note('', {
      style: 'cornell',
      rows: [
        { cue: 'Speed', notes: 'distance over time' },
        { cue: 'Velocity', notes: 'speed with a direction' },
      ],
    });
    const next = toggleSelectionHighlight(n, pick('with a direction'));
    expect(next?.rows).toEqual([
      { cue: 'Speed', notes: 'distance over time' },
      { cue: 'Velocity', notes: 'speed ==with a direction==' },
    ]);
  });

  it('gives null for text that is not in the note', () => {
    expect(toggleSelectionHighlight(note('Hello world'), pick('nothing like it'))).toBeNull();
    expect(locateSelection(note('Hello world'), pick('   '))).toBeNull();
  });
});

describe('cardFromSelection', () => {
  it('splits "term: meaning"', () => {
    expect(cardFromSelection(pick('Parallel computing: Multiple processors share the work.'))).toEqual({
      front: 'Parallel computing',
      back: 'Multiple processors share the work.',
    });
  });

  it('otherwise uses the section as the question and the text as the answer', () => {
    expect(cardFromSelection(pick('Faster execution.', 0.5, 'Advantages'))).toEqual({
      front: 'Advantages',
      back: 'Faster execution.',
    });
    expect(cardFromSelection(pick('Faster execution.'))).toEqual({ front: '', back: 'Faster execution.' });
  });
});

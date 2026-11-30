import type { Note } from '@/data/types';
import {
  cardFromSelection,
  formatPickedText,
  locateSelection,
  toggleSelectionHighlight,
  type ReaderSelection,
} from '@/lib/selection';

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

describe('formatPickedText', () => {
  it('puts numbered points run together in a paragraph each on a line', () => {
    expect(
      formatPickedText(
        '1. Many data elements are processed at the same time. 2.Single instruction: The same instruction is applied. 3.High speed: It can reduce processing time.',
      ),
    ).toBe(
      '1. Many data elements are processed at the same time.\n2. Single instruction: The same instruction is applied.\n3. High speed: It can reduce processing time.',
    );
  });

  it('handles letters, roman numerals and brackets', () => {
    expect(formatPickedText('Types: a. Vector b. SIMD c. Systolic')).toBe('Types:\na. Vector\nb. SIMD\nc. Systolic');
    expect(formatPickedText('Steps: i. Load. ii. Apply. iii. Store.')).toBe('Steps:\ni. Load.\nii. Apply.\niii. Store.');
    expect(formatPickedText('Steps: 1) Load. 2) Apply. (3) Store.')).toBe('Steps:\n1) Load.\n2) Apply.\n(3) Store.');
  });

  it('keeps lines and paragraphs, with at most one empty line between paragraphs', () => {
    expect(formatPickedText('First   paragraph.\n\n\n\nSecond one.\n1. One\n2. Two')).toBe(
      'First paragraph.\n\nSecond one.\n1. One\n2. Two',
    );
  });

  it('leaves sentences without points alone', () => {
    expect(formatPickedText('It is fast, i.e. it saves time. Version 2. 3.5 is out.')).toBe(
      'It is fast, i.e. it saves time. Version 2. 3.5 is out.',
    );
    expect(formatPickedText('Plan A. It works.')).toBe('Plan A. It works.');
  });
});

describe('cardFromSelection with points', () => {
  it('keeps the points on their own lines in the answer, with the section as the question', () => {
    expect(cardFromSelection(pick('1. Many elements at once. 2.Single instruction: same for all.', 0.5, 'Parallel processing'))).toEqual({
      front: 'Parallel processing',
      back: '1. Many elements at once.\n2. Single instruction: same for all.',
    });
  });

  it('splits "Heading:" over a list into question and answer', () => {
    expect(cardFromSelection(pick('Advantages:\n1. Faster execution.\n2. Better use of processors.'))).toEqual({
      front: 'Advantages',
      back: '1. Faster execution.\n2. Better use of processors.',
    });
  });
});

describe('cardFromSelection keeps the note formatting', () => {
  const body = [
    '## Advantages',
    '- **Faster** execution.',
    '- Makes better use of *multiple* processors.',
    '',
    'Vector computing applies **one instruction** to many $x_i$ at once.',
    '',
    '1. **Single instruction:** The same instruction for all.',
    '2. **High speed:** Less time.',
  ].join('\n');
  const n = note(body);

  it('keeps bullets and bold, with a heading over them as the question', () => {
    expect(cardFromSelection(pick('Advantages Faster execution. Makes better use of multiple processors.'), n)).toEqual({
      front: 'Advantages',
      back: '- **Faster** execution.\n- Makes better use of *multiple* processors.',
    });
  });

  it('keeps bold and maths in a paragraph, and paragraphs apart', () => {
    expect(
      cardFromSelection(pick('Vector computing applies one instruction to many xi at once. Single instruction: The same', 0.5, 'Advantages'), n),
    ).toEqual({
      front: 'Advantages',
      back: 'Vector computing applies **one instruction** to many $x_i$ at once.\n\n1. **Single instruction:** The same',
    });
  });

  it('keeps numbered points with bold', () => {
    expect(cardFromSelection(pick('Single instruction: The same instruction for all. High speed: Less time.', 0.9, 'Advantages'), n)).toEqual({
      front: 'Advantages',
      back: '1. **Single instruction:** The same instruction for all.\n2. **High speed:** Less time.',
    });
  });

  it('makes one bold term with its meaning into question and answer', () => {
    const terms = note('- **Speed**: distance over time\n- **Velocity**: speed with a direction');
    expect(cardFromSelection(pick('Speed: distance over time'), terms)).toEqual({ front: 'Speed', back: 'distance over time' });
  });
});

import type { Note } from '@/data/types';
import {
  cardFromSelection,
  formatPickedText,
  locateSelection,
  questionFromSelection,
  replaceSelection,
  selectionSource,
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
  studyMarks: [],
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

describe('replaceSelection', () => {
  it('swaps the picked paragraph for new text, keeping the rest', () => {
    const n = note('## What is it\nParallel computing means **using two** cores.\n\nNext part.');
    expect(replaceSelection(n, pick('Parallel computing means using two cores.'), 'It means many cores.\n')?.body).toBe(
      '## What is it\nIt means many cores.\n\nNext part.',
    );
  });

  it('takes formatting marks around the selection with it', () => {
    const n = note('Before. **Bold words** and ==marked== after.');
    expect(replaceSelection(n, pick('Bold words and marked'), 'New')?.body).toBe('Before. New after.');
  });

  it('leaves a mark that is closed outside the selection', () => {
    const n = note('**One two three** four.');
    expect(replaceSelection(n, pick('One two'), 'Uno')?.body).toBe('**Uno three** four.');
  });

  it('keeps punctuation that was not selected', () => {
    const n = note('Plants make glucose (using light).');
    expect(replaceSelection(n, pick('using light'), 'with sunlight')?.body).toBe('Plants make glucose (with sunlight).');
  });

  it('works in a Cornell row', () => {
    const n = note('', { style: 'cornell', rows: [{ cue: 'Cue', notes: 'Old text here.' }] });
    expect(replaceSelection(n, pick('Old text'), 'New text')?.rows[0].notes).toBe('New text here.');
  });

  it("is null when the words aren't in the note", () => {
    expect(replaceSelection(note('Something else.'), pick('Not there'), 'x')).toBeNull();
  });
});

describe('selectionSource', () => {
  it('gives the picked words as written, with their formatting marks', () => {
    const n = note('Before. **Bold words** and ==marked== after.');
    expect(selectionSource(n, pick('Bold words and marked'))).toBe('**Bold words** and ==marked==');
  });

  it('leaves out a mark that is closed outside the selection', () => {
    expect(selectionSource(note('**One two three** four.'), pick('One two'))).toBe('One two');
  });

  it("is null when the words aren't in the note", () => {
    expect(selectionSource(note('Something else.'), pick('Not there'))).toBeNull();
  });

  it('finds a Cornell cue, which the reader shows as a numbered heading', () => {
    const n = note('', { style: 'cornell', rows: [{ cue: 'Meaning ## a Sequential Program', notes: 'It runs in order.' }] });
    const picked = pick('1 Meaning ## a Sequential Program', 0);
    expect(selectionSource(n, picked)).toBe('Meaning ## a Sequential Program');
    // A cue is one line.
    expect(replaceSelection(n, picked, 'Meaning of a\nSequential Program')?.rows[0]).toEqual({
      cue: 'Meaning of a Sequential Program',
      notes: 'It runs in order.',
    });
  });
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

  it('finds words that are a link to a note by the words it shows, and highlights the whole link', () => {
    const n = note('Trade grew after [[1990 history|the reforms]] in India.');
    expect(toggleSelectionHighlight(n, pick('after the reforms'))?.body).toBe('Trade grew ==after [[1990 history|the reforms]]== in India.');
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

describe('questionFromSelection', () => {
  it('blanks the picked words in their sentence, without the note’s formatting', () => {
    const n = note('## The heart\nIt has four chambers. The heart pumps **blood** around the body. Valves stop backflow.');
    expect(questionFromSelection(pick('blood'), n, 'q1')).toEqual({
      id: 'q1',
      type: 'fill_blank',
      question: 'The heart pumps ____ around the body.',
      answer: 'blood',
      accept: [],
      explanation: '',
    });
  });

  it('keeps to the line, without its bullet', () => {
    const n = note('- Mitochondria release ==energy== from food\n- Ribosomes make proteins');
    expect(questionFromSelection(pick('energy'), n, 'q1')).toMatchObject({ question: 'Mitochondria release ____ from food', answer: 'energy' });
  });

  it('makes a written question from a longer passage, the way a flashcard would be', () => {
    const n = note('## Speedup\nSpeedup is how many times faster the parallel program runs than the serial one.');
    expect(questionFromSelection(pick('Speedup is how many times faster the parallel program runs than the serial one.'), n, 'q2')).toMatchObject({
      type: 'short_answer',
      answer: 'Speedup is how many times faster the parallel program runs than the serial one.',
    });
  });

  it('leaves the sentence to write when the words are not in the note', () => {
    expect(questionFromSelection(pick('Σfx'), note('Mean = sum / n.'), 'q3')).toMatchObject({ type: 'fill_blank', question: '', answer: 'Σfx' });
  });
});

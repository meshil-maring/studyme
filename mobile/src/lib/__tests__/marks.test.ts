// Marks ("{#name}"): places in a note to come back to from the list of marks.
import { withBookmarksAsMarks } from '@/components/notes/textbook-note';
import type { Note } from '@/data/types';
import { highlightLines } from '@/lib/highlight';
import { sliceSpans } from '@/lib/ink-anchors';
import {
  markAtCursor,
  markRange,
  noteMarks,
  removeMark,
  renameMark,
  textMarks,
  toggleMarkAt,
  toggleMarkAtSelection,
} from '@/lib/marks';
import { suggestCards } from '@/lib/notes';
import { lineMarkTokens, markToken, parseInline, parseRichText, toPlainText, withoutMarks } from '@/lib/rich-text';
import { locateSelection, type ReaderSelection } from '@/lib/selection';
import { bookMarks, buildTextbook } from '@/lib/textbook';

const note = (body: string, extra: Partial<Note> = {}): Note => ({
  id: 'n1',
  folderId: null,
  title: 'Searching',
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

const cornell = (rows: { cue: string; notes: string }[], summary = ''): Note => note('', { style: 'cornell', rows, summary });

describe('reading marks', () => {
  it('reads a mark as a place with no text, named or named after the words after it', () => {
    const spans = parseRichText('{#Start here}Binary search halves the list. {#}Each step **halves** it.')[0].spans;
    expect(spans.map((s) => s.text).join('')).toBe('Binary search halves the list. Each step halves it.');
    const marks = spans.filter((s) => s.mark).map((s) => s.mark);
    expect(marks).toEqual([
      { label: 'Start here', named: true, index: 0, line: 0, nth: 0 },
      { label: 'Each step halves it.', named: false, index: 1, line: 0, nth: 1 },
    ]);
  });

  it('names a mark at the end of a heading after the heading', () => {
    const [heading] = parseRichText('## Binary search {#}');
    expect(heading.type).toBe('h2');
    expect(heading.spans.find((s) => s.mark)?.mark?.label).toBe('Binary search');
    expect(toPlainText('## Binary search {#}').trim()).toBe('Binary search');
  });

  it('numbers marks in reading order through tables, boxes and textbook blocks, with their lines', () => {
    const text = [
      '# One {#}',
      '| A | {#cell}B |',
      '|---|---|',
      '| {#row}C | D |',
      ':::good Good {#box}',
      '- {#inside}point',
      ':::',
      ':::example {#ex}',
      'Worked {#step} here',
      ':::',
    ].join('\n');
    expect(textMarks(text).map((m) => [m.label, m.index, m.line, m.nth])).toEqual([
      ['One', 0, 0, 0],
      ['cell', 1, 1, 0],
      ['row', 2, 3, 0],
      ['box', 3, 4, 0],
      ['inside', 4, 5, 0],
      ['ex', 5, 7, 0],
      ['step', 6, 8, 0],
    ]);
  });

  it('leaves "{#…}" in code and maths as it is written', () => {
    expect(textMarks('Use `{#id}` in CSS and $\\{#x\\}$ in maths.')).toEqual([]);
    expect(lineMarkTokens('`{#a}` {#b} $x{#c}$')).toEqual([{ start: 7, end: 11, label: 'b' }]);
    expect(parseInline('`{#a}`')).toEqual([{ text: '{#a}', code: true }]);
  });

  it('finds each mark where the text has it, the same as the reader numbers it', () => {
    const text = '## Intro {#}\nSome {#a}words and {#b}more.\n\n| x | {#c}y |\n|---|---|\n\n:::note Key\n- {#d}fact\n:::';
    for (const mark of textMarks(text)) {
      const range = markRange(text, mark);
      expect(range).not.toBeNull();
      const token = text.slice(range!.start, range!.end);
      expect(token).toBe(mark.named ? `{#${mark.label}}` : '{#}');
    }
  });

  it('writes a name that can be read back', () => {
    expect(markToken()).toBe('{#}');
    expect(markToken('  Binary {search} | ends\n here ')).toBe('{#Binary search ends here}');
    expect(markToken('x'.repeat(100))).toBe(`{#${'x'.repeat(80)}}`);
  });

  it('takes marks out of text shown as it is written', () => {
    expect(withoutMarks('## Binary search {#}\n{#Start}Words, a {#} b.')).toBe('## Binary search\nWords, a b.');
    expect(withoutMarks('No marks here')).toBe('No marks here');
  });
});

describe('putting a mark on and taking it off', () => {
  it('marks the place before a word, outside its formatting, named after the words', () => {
    const text = 'It is **fast** on sorted lists.';
    expect(toggleMarkAt(text, text.indexOf('fast'), 'fast on sorted lists')).toEqual({
      text: 'It is {#fast on sorted lists}**fast** on sorted lists.',
      marked: true,
    });
  });

  it('takes the mark off when the same place is marked again', () => {
    const text = 'It is {#fast}**fast** here.';
    expect(toggleMarkAt(text, text.indexOf('fast**'), 'fast')).toEqual({ text: 'It is **fast** here.', marked: false });
    // Adding leaves it.
    expect(toggleMarkAt(text, text.indexOf('fast**'), 'fast', false, 'add')).toEqual({ text, marked: true });
  });

  it('marks a heading at the end of its line, and takes every mark in it off again', () => {
    const text = '# Title\n## Binary search\nText';
    const on = toggleMarkAt(text, text.indexOf('Binary'), 'Binary search');
    expect(on).toEqual({ text: '# Title\n## Binary search {#}\nText', marked: true });
    expect(toggleMarkAt(on.text, on.text.indexOf('search'), 'search')).toEqual({ text, marked: false });
  });

  it('marks the words picked in the reader, in the right part of the note', () => {
    const n = note('# Searching\n## Linear\nCheck each item.\n## Binary\nHalve the list each time.');
    const done = toggleMarkAtSelection(n, pick('Halve the list'));
    expect(done?.marked).toBe(true);
    expect(done?.note.body).toBe('# Searching\n## Linear\nCheck each item.\n## Binary\n{#Halve the list}Halve the list each time.');
    // Again: off.
    expect(toggleMarkAtSelection(done!.note, pick('Halve the list'))?.note.body).toBe(n.body);
  });

  it("marks a section's heading, not the same words in its text", () => {
    const n = note('Binary search is fast.\n\n## Binary search\nIt halves the list.');
    const done = toggleMarkAtSelection(n, pick('Binary search', 0, 'Binary search'), { heading: true });
    expect(done?.note.body).toBe('Binary search is fast.\n\n## Binary search {#}\nIt halves the list.');
    // Without a heading of those words, nothing is marked.
    expect(toggleMarkAtSelection(note('Binary search is fast.'), pick('Binary search'), { heading: true })).toBeNull();
  });

  it('marks a Cornell cue at its end', () => {
    const n = cornell([{ cue: 'What is inertia?', notes: 'Resistance to change.' }]);
    expect(toggleMarkAtSelection(n, pick('What is inertia?'))?.note.rows[0].cue).toBe('What is inertia? {#}');
  });

  it("doesn't count a mark as words, so selections around it are found", () => {
    const n = note('Binary search {#Halving}halves the list.');
    expect(locateSelection(n, pick('search halves'))).not.toBeNull();
    const words = highlightLines('Binary {#}search')[0].words;
    expect(words.map((w) => w.text)).toEqual(['Binary', 'search']);
    expect(highlightLines('Binary {#}search')[0].marks).toEqual([{ start: 7, end: 10 }]);
  });

  it('marks the place at the cursor in the editor, keeping the cursor on its word', () => {
    const text = 'One two three';
    const at = text.indexOf('two');
    // With nothing selected it is named after the words after it when it is read.
    expect(markAtCursor(text, { start: at, end: at })).toEqual({ text: 'One {#}two three', selection: { start: at + 3, end: at + 3 } });
    expect(textMarks('One {#}two three')[0].label).toBe('two three');
    const picked = markAtCursor(text, { start: at, end: at + 3 });
    expect(picked.text).toBe('One {#two}two three');
    expect(picked.text.slice(picked.selection.start, picked.selection.end)).toBe('two');
    const heading = markAtCursor('## Two\nText', { start: 3, end: 3 });
    expect(heading).toEqual({ text: '## Two {#}\nText', selection: { start: 3, end: 3 } });
  });
});

describe("a note's marks", () => {
  it('counts a Cornell note as the reader shows it: each cue, its notes, then the summary', () => {
    const n = cornell(
      [
        { cue: 'Inertia {#}', notes: '{#law}First law.' },
        { cue: '', notes: 'No cue {#here}.' },
      ],
      'In short {#sum}.',
    );
    expect(noteMarks(n).map((m) => [m.index, m.label])).toEqual([
      [0, 'Inertia'],
      [1, 'law'],
      [2, 'here'],
      [3, 'sum'],
    ]);
  });

  it('leaves out a first heading that only repeats the title, as the reader does', () => {
    const n = note('# Searching {#}\nText {#a}here.');
    expect(noteMarks(n).map((m) => m.label)).toEqual(['a']);
  });

  it('renames and removes a mark by its number', () => {
    const n = note('## Linear {#}\nCheck {#each}each item.');
    expect(renameMark(n, 0, 'Linear search')?.body).toBe('## Linear {#Linear search}\nCheck {#each}each item.');
    expect(renameMark(n, 1, '')?.body).toBe('## Linear {#}\nCheck {#}each item.');
    expect(removeMark(n, 0)?.body).toBe('## Linear\nCheck {#each}each item.');
    expect(removeMark(n, 1)?.body).toBe('## Linear {#}\nCheck each item.');
    expect(removeMark(n, 2)).toBeNull();
  });

  it('removes a mark from a Cornell cue and from the summary', () => {
    const n = cornell([{ cue: 'Inertia {#}', notes: 'Text' }], 'Sum {#s}up');
    expect(removeMark(n, 0)?.rows[0].cue).toBe('Inertia');
    expect(removeMark(n, 1)?.summary).toBe('Sum up');
  });

  it("keeps marks out of flashcards made from the note", () => {
    expect(suggestCards(note('{#}Speed: distance {#d}÷ time\n## Inertia {#}\nIt resists {#}change.'))).toEqual([
      { front: 'Speed', back: 'distance ÷ time' },
      { front: 'Inertia', back: 'It resists change.' },
    ]);
  });

  it('turns sections bookmarked before marks into marks on their headings', () => {
    const n = note('# Searching\n## Linear\nText.\n## Binary\nMore.');
    const book = buildTextbook('## Linear\nText.\n## Binary\nMore.');
    const binary = book.toc.find((e) => e.title === 'Binary')!.id;
    expect(withBookmarksAsMarks(n, [binary, 'sec-gone']).body).toBe('# Searching\n## Linear\nText.\n## Binary {#}\nMore.');
    // Already marked: left as it is.
    const marked = note('## Binary {#}\nMore.');
    expect(withBookmarksAsMarks(marked, [buildTextbook(marked.body).toc[0].id])).toBe(marked);
  });
});

describe('marks in the textbook reader', () => {
  it('lists the chapter marks with their sections, a heading mark as the section', () => {
    const book = buildTextbook('Intro {#start}words.\n# Searching {#}\nText {#a}here.\n## Binary\n- {#b}halves');
    expect(bookMarks(book)).toEqual([
      { index: 0, label: 'start', section: null, heading: false },
      { index: 1, label: 'Searching', section: '1 Searching', heading: true },
      { index: 2, label: 'a', section: '1 Searching', heading: false },
      { index: 3, label: 'b', section: '1.1 Binary', heading: false },
    ]);
  });

  it('lists a mark in a worked example once, though the example is shown in parts', () => {
    const book = buildTextbook(':::example Area\nStep 1: {#s1}Find the base.\nStep 2: Multiply.\n:::');
    expect(bookMarks(book).map((m) => m.label)).toEqual(['s1']);
  });

  it('keeps a mark when the text around it is cut for handwriting', () => {
    const spans = parseRichText('Words {#m}here at the end{#}')[0].spans;
    const total = spans.map((s) => s.text).join('').length;
    const first = sliceSpans(spans, 0, 6);
    const rest = sliceSpans(spans, 6, total);
    expect(first.some((s) => s.mark)).toBe(false);
    // A "{#}" with nothing after it is named after its whole line.
    expect(rest.filter((s) => s.mark).map((s) => s.mark?.label)).toEqual(['m', 'Words here at the end']);
  });
});

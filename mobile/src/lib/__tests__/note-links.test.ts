import { highlightLines, highlightRange } from '@/lib/highlight';
import {
  insertNoteLink,
  lineMarkTokens,
  noteLinkToken,
  parseInline,
  parseRichText,
  readNoteLink,
  toPlainText,
  withLinksAsWords,
} from '@/lib/rich-text';

// Links to other notes ("[[1990 history]]", lib/rich-text.ts): what they go to and the words they show.

describe('reading a note link', () => {
  it('goes to a note by its title, maybe a section in it, and shows other words after "|"', () => {
    expect(readNoteLink('1990 history')).toEqual({ link: { target: '1990 history', note: '1990 history', section: null }, text: '1990 history' });
    expect(readNoteLink(' India  history#1990 | the nineties ')).toEqual({
      link: { target: 'India history#1990', note: 'India history', section: '1990' },
      text: 'the nineties',
    });
    expect(readNoteLink('India history#1990').text).toBe('India history › 1990');
  });

  it('with no title, goes to a section of the same note', () => {
    expect(readNoteLink('#Causes')).toEqual({ link: { target: '#Causes', note: '', section: 'Causes' }, text: 'Causes' });
  });

  it('is written without brackets or "|" in the title, and without words that only repeat it', () => {
    expect(noteLinkToken('1990 history')).toBe('[[1990 history]]');
    expect(noteLinkToken('A [b] | c', { section: 'Rise', words: 'the rise' })).toBe('[[A b c#Rise|the rise]]');
    expect(noteLinkToken('1990 history', { words: '1990 history' })).toBe('[[1990 history]]');
    expect(noteLinkToken('India history', { section: '1990' })).toBe('[[India history#1990]]');
  });

  it('shows a title with "#" in it whole', () => {
    expect(noteLinkToken('C# basics')).toBe('[[C# basics|C# basics]]');
    expect(readNoteLink('C# basics|C# basics').text).toBe('C# basics');
  });
});

describe('note links in text', () => {
  it('are their own piece of a line, keeping the styles around them', () => {
    expect(parseInline('See [[1990 history|the 1990s]] now')).toEqual([
      { text: 'See ' },
      { text: 'the 1990s', link: { target: '1990 history', note: '1990 history', section: null } },
      { text: ' now' },
    ]);
    expect(parseInline('**[[India history#1990]]**')).toEqual([
      { bold: true, text: 'India history › 1990', link: { target: 'India history#1990', note: 'India history', section: '1990' } },
    ]);
  });

  it('read as their words in plain text', () => {
    expect(toPlainText('In [[1990 history|1990]], [[India history#Partition]].')).toBe('In 1990, India history › Partition.');
    expect(withLinksAsWords('In [[1990 history|1990]] and [[#Causes]]')).toBe('In 1990 and Causes');
  });

  it('keep their "|" out of table cells', () => {
    const [table] = parseRichText('| Year | Note |\n|---|---|\n| 1990 | [[1990 history|reforms]] |');
    expect(table.rows?.[0][1]).toEqual([{ text: 'reforms', link: { target: '1990 history', note: '1990 history', section: null } }]);
  });

  it('hold no marks: a "{#…}" in one is part of its words', () => {
    expect(lineMarkTokens('[[A|{#x} y]] then {#Real}').map((m) => m.label)).toEqual(['Real']);
  });

  it('are highlighted whole, from any of their words', () => {
    const text = 'See [[1990 history|the 1990s]] now';
    const words = highlightLines(text).flatMap((line) => line.words);
    expect(words.map((w) => w.text)).toEqual(['See', 'the', '1990s', 'now']);
    const the = words.find((w) => w.text === 'the')!;
    expect(highlightRange(text, the.start, the.start)).toBe('See ==[[1990 history|the 1990s]]== now');
  });
});

describe('adding a link in the editor', () => {
  it('makes the selected words the link, keeping the spaces around them', () => {
    const text = 'Read about 1990 history today';
    const edit = insertNoteLink(text, { start: 10, end: 24 }, '1990 History');
    expect(edit.text).toBe('Read about [[1990 History|1990 history]] today');
    expect(edit.selection).toEqual({ start: 40, end: 40 });
    expect(insertNoteLink('x 1990 y', { start: 1, end: 7 }, '1990', null).text).toBe('x [[1990]] y');
  });

  it('keeps marks in the words just before the link, and drops formatting from its words', () => {
    expect(insertNoteLink('the {#P}**partition** here', { start: 4, end: 21 }, 'Partition').text).toBe(
      'the {#P}[[Partition|partition]] here',
    );
  });

  it('puts a link at the cursor, a space apart from the words around it, to a section if one was picked', () => {
    expect(insertNoteLink('See', { start: 3, end: 3 }, 'India history').text).toBe('See [[India history]]');
    const edit = insertNoteLink('See more', { start: 4, end: 4 }, 'India history', '1990');
    expect(edit.text).toBe('See [[India history#1990]] more');
    expect(edit.selection.start).toBe(4 + '[[India history#1990]]'.length);
  });

  it('leaves words over several lines as they are, with the link after them', () => {
    expect(insertNoteLink('a\nb', { start: 0, end: 3 }, 'X').text).toBe('a\nb [[X]]');
  });
});

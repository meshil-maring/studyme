import { anchorPage, anchorTitle, blockText, placeAnchors, readingOrder, sliceSpans, textBlocks } from '@/lib/ink-anchors';
import { buildTextbook } from '@/lib/textbook';

const body = [
  '## Key points',
  '1. **Processing:** The same operation is applied. Then it repeats.',
  '2. **Main goal:** Increase speed.',
  '',
  'Processing: once more here. And done.',
].join('\n');
const book = buildTextbook(body, { chapter: null });
const blocks = textBlocks(book);

describe('ink anchors', () => {
  it('lists paragraphs and list items in reading order', () => {
    expect(blocks.map((b) => b.text)).toEqual([
      'Processing: The same operation is applied. Then it repeats.',
      'Main goal: Increase speed.',
      'Processing: once more here. And done.',
    ]);
  });

  it('keys the words picked, numbering a later repeat of them', () => {
    expect(anchorPage(blocks, 0, 'Processing:', 0)).toBe('s:processing');
    expect(anchorPage(blocks, 2, 'Processing:', 0)).toBe('s:processing~2');
    expect(anchorPage(blocks, 1, '2. Main goal', 0)).toBe('s:main-goal');
    expect(anchorPage(blocks, 1, 'not there', 0)).toBeNull();
  });

  it('cleans the title', () => {
    expect(anchorTitle('  3. Main\n goal  ')).toBe('Main goal');
  });

  it('places notes after their words, with the end of their sentence, and finds the missing', () => {
    const { placed, missing } = placeAnchors(blocks, [
      { page: 's:processing~2', title: 'Processing:' },
      { page: 's:same-operation', title: 'same operation' },
      { page: 's:gone', title: 'words no longer here' },
    ]);
    expect(placed.get(blocks[0].spans)).toEqual([
      { page: 's:same-operation', title: 'same operation', start: 16, end: 30, sentenceEnd: 42 },
    ]);
    expect(placed.get(blocks[2].spans)).toEqual([
      { page: 's:processing~2', title: 'Processing:', start: 0, end: 11, sentenceEnd: 27 },
    ]);
    expect(missing).toEqual(['s:gone']);
  });

  it('orders the pages as read: headings, then the notes in the text under them', () => {
    const { placed } = placeAnchors(blocks, [
      { page: 's:processing~2', title: 'Processing:' },
      { page: 's:main-goal', title: 'Main goal' },
    ]);
    expect(readingOrder(book, placed)).toEqual(['h:key-points', 's:main-goal', 's:processing~2']);
  });

  it('cuts spans at a place in the text, keeping their styles', () => {
    const spans = blocks[0].spans;
    expect(blockText(sliceSpans(spans, 0, 11))).toBe('Processing:');
    expect(sliceSpans(spans, 0, 11)[0].bold).toBe(true);
    expect(blockText(sliceSpans(spans, 11, 42))).toBe(' The same operation is applied.');
  });
});

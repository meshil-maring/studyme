// Checklists in notes ("- [ ] to do", "- [x] done"): written by the student or an AI app, ticked by tapping.
import type { Note } from '@/data/types';
import { toggleCheckInText, toggleNoteCheck } from '@/lib/checklist';
import { highlightLines } from '@/lib/highlight';
import { noteArticleHtml } from '@/lib/note-html';
import { CHECK_PREFIX, parseRichText, textChecks, toggleCheckLine, toggleLinePrefix, toPlainText } from '@/lib/rich-text';
import { buildTextbook } from '@/lib/textbook';

const note = (body: string, extra: Partial<Note> = {}): Note => ({
  id: 'n1',
  folderId: null,
  title: 'Exam plan',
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

describe('reading a checklist', () => {
  it('reads "- [ ]" and "- [x]" lines as checklist items, numbered in reading order', () => {
    const blocks = parseRichText('- [ ] Revise **chapter 3**\n- [x] Read the summary\n- [X] Past paper\n- plain bullet');
    expect(blocks.map((b) => b.type)).toEqual(['bullet', 'bullet', 'bullet', 'bullet']);
    expect(blocks.map((b) => b.check)).toEqual([
      { done: false, index: 0, line: 0 },
      { done: true, index: 1, line: 1 },
      { done: true, index: 2, line: 2 },
      undefined,
    ]);
    expect(blocks[0].spans.map((s) => s.text).join('')).toBe('Revise chapter 3');
    expect(blocks[0].spans.some((s) => s.bold)).toBe(true);
  });

  it('counts items inside boxes too, and an item just added has no words yet', () => {
    const checks = textChecks('- [ ] One\n\n:::note To do\n- [x] Two\n:::\n- [ ] ');
    expect(checks.map((c) => [c.index, c.line, c.done, c.label])).toEqual([
      [0, 0, false, 'One'],
      [1, 3, true, 'Two'],
      [2, 5, false, ''],
    ]);
  });

  it('leaves lines that only look a bit like one as they were', () => {
    expect(parseRichText('- [ ]x')[0].check).toBeUndefined();
    expect(parseRichText('[ ] not a bullet')[0].type).toBe('paragraph');
    expect(parseRichText('- [y] no')[0].check).toBeUndefined();
  });

  it('shows boxes in plain text, previews and the highlighter', () => {
    expect(toPlainText('- [ ] Revise\n- [x] Read')).toBe('☐ Revise\n☑ Read');
    const lines = highlightLines('- [ ] Revise\n- [x] Read\n- Plain');
    expect(lines.map((l) => [l.kind, l.marker, l.words.map((w) => w.text).join(' ')])).toEqual([
      ['bullet', '☐', 'Revise'],
      ['bullet', '☑', 'Read'],
      ['bullet', '•', 'Plain'],
    ]);
  });
});

describe('ticking an item', () => {
  it('ticks and unticks the item on a line, and only a checklist item', () => {
    const text = '# Plan\n- [ ] Revise\n- [x] Read';
    expect(toggleCheckLine(text, 1)).toBe('# Plan\n- [x] Revise\n- [x] Read');
    expect(toggleCheckLine(text, 2)).toBe('# Plan\n- [ ] Revise\n- [ ] Read');
    expect(toggleCheckLine(text, 2, true)).toBe(text);
    expect(toggleCheckLine(text, 0)).toBeNull();
    expect(toggleCheckLine(text, 9)).toBeNull();
  });

  it('finds an item of a piece of the text (a section) in the whole text', () => {
    const body = '- [ ] Intro\n\n## Week 1\n- [ ] Algebra\n- [ ] Graphs';
    expect(toggleCheckInText(body, 1, '## Week 1\n- [ ] Algebra\n- [ ] Graphs')).toBe('- [ ] Intro\n\n## Week 1\n- [ ] Algebra\n- [x] Graphs');
    expect(toggleCheckInText(body, 2)).toBe('- [ ] Intro\n\n## Week 1\n- [ ] Algebra\n- [x] Graphs');
    expect(toggleCheckInText(body, 5)).toBeNull();
    expect(toggleCheckInText(body, 0, 'not in the text')).toBeNull();
  });

  it('ticks an item of a plain note, after a first heading that repeats the title', () => {
    const n = note('# Exam plan\n\n- [ ] Revise\n- [ ] Practise');
    expect(toggleNoteCheck(n, 1, '- [ ] Revise\n- [ ] Practise')?.body).toBe('# Exam plan\n\n- [ ] Revise\n- [x] Practise');
    // Counted over the whole note (as the textbook reader does).
    expect(toggleNoteCheck(n, 0)?.body).toBe('# Exam plan\n\n- [x] Revise\n- [ ] Practise');
    expect(toggleNoteCheck(n, 2)).toBeNull();
  });

  it('ticks an item in a Cornell row or the summary, counted in reading order', () => {
    const n = note('', {
      style: 'cornell',
      rows: [
        { cue: 'Today', notes: '- [ ] Read' },
        { cue: 'Later', notes: '- [ ] Write\n- [ ] Test' },
      ],
      summary: '- [x] Plan made',
    });
    expect(toggleNoteCheck(n, 2)?.rows[1].notes).toBe('- [ ] Write\n- [x] Test');
    expect(toggleNoteCheck(n, 3)?.summary).toBe('- [ ] Plan made');
    expect(toggleNoteCheck(n, 0, '- [ ] Write\n- [ ] Test')?.rows[1].notes).toBe('- [x] Write\n- [ ] Test');
  });
});

describe('the Checklist button', () => {
  it('makes the lines checklist items, and takes them off again', () => {
    const made = toggleLinePrefix('Revise\n- Read', { start: 0, end: 13 }, CHECK_PREFIX);
    expect(made.text).toBe('- [ ] Revise\n- [ ] Read');
    expect(toggleLinePrefix('- [ ] Revise\n- [x] Read', { start: 0, end: 5 }, CHECK_PREFIX).text).toBe('Revise\n- [x] Read');
    expect(toggleLinePrefix('', { start: 0, end: 0 }, CHECK_PREFIX)).toEqual({ text: '- [ ] ', selection: { start: 6, end: 6 } });
  });

  it('turns a checklist item into a bullet with the bullet button, not into bare text', () => {
    expect(toggleLinePrefix('- [x] Read', { start: 0, end: 0 }, '- ').text).toBe('- Read');
    expect(toggleLinePrefix('- [x] Read', { start: 0, end: 0 }, '# ').text).toBe('# Read');
  });
});

describe('checklists elsewhere', () => {
  it('gives the textbook reader each item\'s box', () => {
    const book = buildTextbook('- [ ] One\n- Plain\n- [x] Two');
    const list = book.nodes.find((n) => n.kind === 'list');
    expect(list).toMatchObject({ kind: 'list', checks: [{ done: false, index: 0 }, null, { done: true, index: 1 }] });
  });

  it('shows ticked and unticked boxes on a shared page or PDF', () => {
    const html = noteArticleHtml(
      { title: 'Plan', style: 'plain', body: '- [ ] Revise\n- [x] Read', rows: [], summary: '', images: [], tabs: [] },
      { mode: 'web' },
    );
    expect(html).toContain('<li class="sm-check">Revise</li><li class="sm-check sm-check-done">Read</li>');
  });
});

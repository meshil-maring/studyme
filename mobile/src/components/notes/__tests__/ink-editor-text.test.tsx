import { act, renderHook } from '@testing-library/react-native';

import { useInkEditor } from '@/components/notes/handwriting';
import { emptyInk, MAX_TEXTS, textsOf, withTexts, type Ink, type InkText, type Stroke } from '@/lib/ink';

jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/settings', () => ({
  ...jest.requireActual('@/data/settings'),
  getSetting: jest.fn(() => Promise.resolve(null)),
  setSetting: jest.fn(() => Promise.resolve()),
}));

const text = (over: Partial<InkText> = {}): InkText => ({
  x: 100,
  y: 200,
  w: 120,
  s: 42,
  c: '#1f2933',
  t: 'Hello',
  l: ['Hello'],
  ...over,
});
const line: Stroke = { c: '#1f2933', w: 5, p: [10, 10, 60, 40] };

async function setup(page: Ink = emptyInk()) {
  const hook = await renderHook(() => useInkEditor());
  await act(async () => hook.result.current.load(page));
  return hook.result;
}

describe('typing on a handwritten page', () => {
  it('adds a new text as one step to undo', async () => {
    const editor = await setup();
    await act(async () => editor.current.setTool('text'));
    await act(async () => editor.current.beginText({ x: 300, y: 400 }));
    expect(editor.current.typingIndex).toBe(0);
    await act(async () => editor.current.editText({ t: 'Hi there' }));
    await act(async () => editor.current.editText({ l: ['Hi there'], w: 150 }));
    await act(async () => {
      editor.current.finishTyping();
    });

    expect(editor.current.typingIndex).toBe(-1);
    expect(textsOf(editor.current.ink)).toEqual([expect.objectContaining({ t: 'Hi there', l: ['Hi there'], w: 150, s: 42 })]);
    await act(async () => editor.current.undo());
    expect(textsOf(editor.current.ink)).toEqual([]);
    await act(async () => editor.current.redo());
    expect(textsOf(editor.current.ink)[0].t).toBe('Hi there');
  });

  it('leaves the page as it was when a new box is left empty', async () => {
    const page = withTexts(emptyInk(), [text()]);
    const editor = await setup(page);
    await act(async () => editor.current.beginText({ x: 300, y: 600 }));
    expect(textsOf(editor.current.ink)).toHaveLength(2);
    await act(async () => {
      editor.current.finishTyping();
    });
    expect(editor.current.ink).toBe(page);
    expect(editor.current.canUndo).toBe(false);
  });

  it('puts right lines that were worked out for an older version of the text', async () => {
    const editor = await setup();
    await act(async () => editor.current.beginText({ x: 300, y: 400 }));
    await act(async () => editor.current.editText({ t: 'ab\ncd' }));
    await act(async () => {
      editor.current.finishTyping();
    });
    expect(textsOf(editor.current.ink)[0].l).toEqual(['ab', 'cd']);
  });

  it('keeps the text as it was last typed, even before the page caught up with it', async () => {
    const editor = await setup();
    await act(async () => editor.current.beginText({ x: 300, y: 400 }));
    await act(async () => editor.current.editText({ t: 'fina', l: ['fina'] }));
    await act(async () => {
      editor.current.finishTyping({ t: 'final' });
    });
    expect(textsOf(editor.current.ink)[0]).toEqual(expect.objectContaining({ t: 'final', l: ['final'] }));
  });

  it('takes back all of the typing at once with undo, and can redo it', async () => {
    const editor = await setup(withTexts(emptyInk(), [text()]));
    await act(async () => editor.current.beginText(0));
    await act(async () => editor.current.editText({ t: 'Hello world', l: ['Hello world'] }));
    expect(editor.current.canUndo).toBe(true);
    expect(editor.current.canRedo).toBe(false);
    await act(async () => editor.current.undo());
    expect(editor.current.typingIndex).toBe(-1);
    expect(textsOf(editor.current.ink)[0].t).toBe('Hello');
    await act(async () => editor.current.redo());
    expect(textsOf(editor.current.ink)[0].t).toBe('Hello world');
  });

  it('deletes a text emptied while typing, as one step to undo', async () => {
    const editor = await setup(withTexts(emptyInk(), [text()]));
    await act(async () => editor.current.beginText(0));
    await act(async () => editor.current.editText({ t: '', l: [''], w: 0 }));
    await act(async () => {
      editor.current.finishTyping();
    });
    expect(textsOf(editor.current.ink)).toEqual([]);
    await act(async () => editor.current.undo());
    expect(textsOf(editor.current.ink)[0].t).toBe('Hello');
  });

  it('deletes the text being typed in', async () => {
    const editor = await setup(withTexts(emptyInk(), [text(), text({ t: 'Second', l: ['Second'], y: 500 })]));
    await act(async () => editor.current.beginText(1));
    await act(async () => editor.current.deleteText());
    expect(editor.current.typingIndex).toBe(-1);
    expect(textsOf(editor.current.ink).map((t) => t.t)).toEqual(['Hello']);
    await act(async () => editor.current.undo());
    expect(textsOf(editor.current.ink).map((t) => t.t)).toEqual(['Hello', 'Second']);
  });

  it('gives the text being typed in the colour and size picked', async () => {
    const editor = await setup(withTexts(emptyInk(), [text()]));
    await act(async () => editor.current.beginText(0));
    await act(async () => editor.current.setTextColor('#d64545'));
    await act(async () => editor.current.setTextSize(3));
    expect(textsOf(editor.current.ink)[0]).toEqual(expect.objectContaining({ c: '#d64545', s: 76 }));
    expect(editor.current.textColor).toBe('#d64545');
    expect(editor.current.textSizeIndex).toBe(3);
  });

  it('finishes typing when another tool is picked, or the page is tapped again', async () => {
    const editor = await setup();
    await act(async () => editor.current.beginText({ x: 300, y: 400 }));
    await act(async () => editor.current.editText({ t: 'Kept', l: ['Kept'] }));
    await act(async () => editor.current.setTool('pen'));
    expect(editor.current.typingIndex).toBe(-1);
    expect(textsOf(editor.current.ink)[0].t).toBe('Kept');

    await act(async () => editor.current.beginText(0));
    await act(async () => editor.current.beginText({ x: 50, y: 50 }));
    expect(editor.current.typingIndex).toBe(-1);
    expect(textsOf(editor.current.ink)).toHaveLength(1);
  });

  it('says the note is full rather than add a box to a page that holds no more', async () => {
    const many = Array.from({ length: MAX_TEXTS }, (_, i) => text({ y: i * 5 }));
    const editor = await setup(withTexts(emptyInk(), many));
    await act(async () => editor.current.beginText({ x: 300, y: 400 }));
    expect(editor.current.typingIndex).toBe(-1);
    expect(editor.current.full).toBe(true);
    expect(textsOf(editor.current.ink)).toHaveLength(MAX_TEXTS);
  });
});

describe('selecting typed text with the lines', () => {
  const page = withTexts({ ...emptyInk(), strokes: [line] }, [text()]);

  it('moves and recolours texts with the lines, keeping them selected', async () => {
    const editor = await setup(page);
    await act(async () => editor.current.select([0], [0]));
    await act(async () => editor.current.moveSelection(10, 20));
    expect(editor.current.ink.strokes[0].p).toEqual([20, 30, 70, 60]);
    expect(textsOf(editor.current.ink)[0]).toEqual(expect.objectContaining({ x: 110, y: 220 }));
    expect(editor.current.textSelection).toEqual([0]);

    await act(async () => editor.current.recolorSelection('#2e9d4f'));
    expect(editor.current.ink.strokes[0].c).toBe('#2e9d4f');
    expect(textsOf(editor.current.ink)[0].c).toBe('#2e9d4f');
  });

  it('copies texts with the lines, and the copies become the selection', async () => {
    const editor = await setup(page);
    await act(async () => editor.current.select([0], [0]));
    await act(async () => editor.current.duplicateSelection());
    expect(editor.current.ink.strokes).toHaveLength(2);
    expect(textsOf(editor.current.ink)).toHaveLength(2);
    expect(textsOf(editor.current.ink)[1]).toEqual(expect.objectContaining({ x: 150, y: 250, t: 'Hello' }));
    expect(editor.current.selection).toEqual([1]);
    expect(editor.current.textSelection).toEqual([1]);
  });

  it('deletes only what is selected', async () => {
    const editor = await setup(withTexts({ ...emptyInk(), strokes: [line] }, [text(), text({ t: 'Stay', l: ['Stay'] })]));
    await act(async () => editor.current.select([], [0]));
    await act(async () => editor.current.deleteSelection());
    expect(editor.current.ink.strokes).toHaveLength(1);
    expect(textsOf(editor.current.ink).map((t) => t.t)).toEqual(['Stay']);
  });
});

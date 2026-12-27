import '@/test-utils/browser-page';

import { runScopeHandlers, type EditorView } from '@codemirror/view';

import { createMarkdownView, setMarkdown, setShown, type Shown } from '@/components/notes/editor/markdown-view';

let view: EditorView;
const onChange = jest.fn();
const onSelect = jest.fn();
const onShortcut = jest.fn(() => true);

function open(marked: string) {
  view?.destroy();
  document.body.innerHTML = '<div id="box"></div>';
  view = createMarkdownView({
    parent: document.getElementById('box')!,
    text: marked.replace('‸', ''),
    label: 'Note',
    measure: (words) => words.length * 10,
    onChange,
    onSelect,
    onFocus: () => {},
    onBlur: () => {},
    onShortcut,
  });
  view.dispatch({ selection: { anchor: marked.indexOf('‸') } });
  jest.clearAllMocks();
}
const now = () => {
  const { from, to } = view.state.selection.main;
  const text = view.state.doc.toString();
  return `${text.slice(0, from)}‸${from === to ? '' : `${text.slice(from, to)}‸`}${text.slice(to)}`;
};
const press = (key: string, more: KeyboardEventInit = {}) => runScopeHandlers(view, new KeyboardEvent('keydown', { key, ...more }), 'editor');
const seen = () => [...view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent);

afterAll(() => view.destroy());

describe('the web’s formatted text box', () => {
  it('shows the note without its marks, and keeps them in the text', () => {
    open('# Cells\n- **one** [[A|two]]\n:::good Pros\nfast\n:::\n---\nend‸');
    expect(seen()).toEqual(['Cells', '•one two', 'Pros', 'fast', '', '', 'end']);
    expect(view.contentDOM.querySelector('.re-bold')?.textContent).toBe('Cells');
    expect(view.contentDOM.querySelector('.re-link')?.textContent).toBe('two');
    expect(view.contentDOM.querySelectorAll('.re-good')).toHaveLength(3);
    expect(view.contentDOM.getAttribute('aria-label')).toBe('Note');
  });

  it('shows a diagram as one label, and a table as cells of the same width', () => {
    open(':::diagram Leaf\n<svg>\n</svg>\n:::\n| ab | c |\n|---|---|\n| a | **b** |\n‸');
    expect(seen()[0]).toBe('Diagram');
    expect([...view.contentDOM.querySelectorAll('.re-cell')].map((cell) => [cell.textContent, cell.getAttribute('style')?.replace(';', '')])).toEqual([
      [' ab ', '--re-column: calc(40px + 1em)'],
      [' c ', '--re-column: calc(30px + 1em)'],
      [' a ', '--re-column: calc(40px + 1em)'],
      [' b ', '--re-column: calc(30px + 1em)'],
    ]);
  });

  it('goes on with a list on Enter, and takes the marker off with Backspace', () => {
    open('- one‸');
    press('Enter');
    expect(now()).toBe('- one\n- ‸');
    expect(onChange).toHaveBeenCalledWith('- one\n- ');
    press('Backspace');
    expect(now()).toBe('- one\n‸');
  });

  it('deletes the character that is seen, past hidden marks', () => {
    open('a **bc**‸ d');
    press('Backspace');
    expect(now()).toBe('a **b**‸ d');
    open('a ‸**bc**');
    press('Delete');
    expect(view.state.doc.toString()).toBe('a **c**');
    open('up‸\n- next');
    press('Delete');
    expect(now()).toBe('up‸next');
  });

  it('keeps the cursor out of hidden marks', () => {
    open('# Title\n:::center\nmid‸');
    view.dispatch({ selection: { anchor: 0 } });
    expect(now()).toBe('# ‸Title\n:::center\nmid');
    view.dispatch({ selection: { anchor: 12 } });
    expect(now()).toBe('# Title\n:::center\n‸mid');
  });

  it('deletes everything, marks too, once all is selected', () => {
    open('# Title\n- a‸');
    press('a', { ctrlKey: true });
    press('Backspace');
    expect(now()).toBe('‸');
  });

  it('ticks a checklist item with a click, leaving the cursor alone', () => {
    open('- [ ] read\nend‸');
    (view.contentDOM.querySelector('[role=checkbox]') as HTMLElement).click();
    expect(now()).toBe('- [x] read\nend‸');
    expect(onChange).toHaveBeenCalledWith('- [x] read\nend');
    expect(view.contentDOM.querySelector('[role=checkbox]')?.getAttribute('aria-checked')).toBe('true');
  });

  it('takes the app’s text and cursor without calling it typing', () => {
    open('word‸');
    setMarkdown(view, '**word**', { start: 2, end: 6 });
    expect(now()).toBe('**‸word‸**');
    expect(onChange).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith({ start: 2, end: 6 });
  });

  it('leaves undo and the styles’ shortcuts to the app', () => {
    open('word‸');
    for (const key of ['z', 'y', 'b', 'i', 'u']) press(key, { ctrlKey: true });
    press('Escape');
    expect(onShortcut.mock.calls.flat()).toEqual(['undo', 'redo', 'bold', 'italic', 'underline', 'escape']);
    expect(now()).toBe('word‸');
  });
});

describe('with tables drawn over it', () => {
  const onEnterGap = jest.fn();
  function openWith(marked: string, shown: Shown) {
    open(marked);
    view.destroy();
    view = createMarkdownView({
      parent: document.getElementById('box')!,
      text: marked.replace('‸', ''),
      label: 'Note',
      measure: (words) => words.length * 10,
      onChange,
      onSelect,
      onFocus: () => {},
      onBlur: () => {},
      onShortcut,
      shown,
      onEnterGap,
    });
    view.dispatch({ selection: { anchor: marked.indexOf('‸') } });
    jest.clearAllMocks();
  }
  const gaps = () => [...view.contentDOM.querySelectorAll<HTMLElement>('.re-gap')].map((gap) => gap.style.height);
  const NOTE = 'up\n| a | b |\n|---|---|\n| c | d |\n';

  it('keeps room for each table in place of its lines, as tall as it is told', () => {
    openWith(`${NOTE}‸mid\n:::note\n| x |\n| y |\n:::`, { cell: null, gaps: [90] });
    expect(seen()).toEqual(['up', 'mid', '', '']);
    // One that hasn't said how tall it is yet gets some room too.
    expect(gaps()).toEqual(['90px', '120px']);
    expect(view.contentDOM.querySelectorAll('.re-gap.re-note')).toHaveLength(1);
    setShown(view, { cell: null, gaps: [140, 60] });
    expect(gaps()).toEqual(['140px', '60px']);
  });

  it('goes into the table with a Backspace under it or a Delete over it, and changes nothing', () => {
    openWith(`${NOTE}‸end`, { cell: null, gaps: [90] });
    press('Backspace');
    expect(onEnterGap).toHaveBeenLastCalledWith(0, 'below');
    openWith(`${NOTE}end`.replace('up', 'up‸'), { cell: null, gaps: [90] });
    press('Delete');
    expect(onEnterGap).toHaveBeenLastCalledWith(0, 'above');
    expect(view.state.doc.toString()).toBe(`${NOTE}end`);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('leaves a table whole when a phone’s keyboard deletes past its edge', () => {
    openWith(`${NOTE}end‸`, { cell: null, gaps: [90] });
    const start = NOTE.length;
    view.dispatch({ changes: { from: start - 1, to: start + 3 }, userEvent: 'delete' });
    expect(view.state.doc.toString()).toBe(NOTE.trimEnd());
    // Selected with the lines round it, it goes.
    openWith(`${NOTE}end‸`, { cell: null, gaps: [90] });
    view.dispatch({ selection: { anchor: 1, head: start + 1 } });
    press('Backspace');
    expect(now()).toBe('u‸nd');
  });

  it('as a table’s cell has no blocks: "- " is a dash, Enter a new line', () => {
    openWith('- **one**‸', { cell: { align: 'center', bold: false }, gaps: null });
    expect(seen()).toEqual(['- one']);
    press('Enter');
    expect(now()).toBe('- **one**\n‸');
  });
});

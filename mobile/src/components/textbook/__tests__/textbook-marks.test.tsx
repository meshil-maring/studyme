/**
 * Marks in the textbook reader: the rail at the right edge (previous / next, a tick for each, the
 * list), marks in the text, and marking a place or a section. Also going to a place a path names
 * (lib/note-path.ts), and copying one, and links to notes ("[[1990 history]]", lib/rich-text.ts).
 * @jest-environment node
 */
import '@/test-utils/browser-page';

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { TextbookView } from '@/components/textbook/textbook-view';
import { DEFAULT_PREFS, type TextbookReaderProps } from '@/components/textbook/types';

const BODY = [
  'Intro {#start}words here.',
  '',
  '# Searching {#}',
  'Linear search checks {#each}each item.',
  '',
  '## Binary',
  'Binary search halves the list.',
  '',
  ':::exercise',
  'How many steps for 8 items?',
  ':::answer',
  '{#ans}Three steps.',
  ':::',
  ':::',
].join('\n');

let root: Root;
let host: HTMLElement;
let scrolledTo: Element[];
const onSelectionAction = jest.fn();
const onMarkMenu = jest.fn();

beforeAll(() => {
  // jsdom doesn't scroll, and has no CSS.escape.
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
    scrolledTo.push(this);
  };
  if (!(globalThis as { CSS?: { escape?: unknown } }).CSS?.escape) {
    Object.defineProperty(globalThis, 'CSS', { configurable: true, value: { escape: (s: string) => s.replace(/[^\w-]/g, (c) => `\\${c}`) } });
  }
});

function render(overrides: Partial<TextbookReaderProps> = {}) {
  act(() => {
    root.render(
      <TextbookView
        chapter={{ id: 'n-1', title: 'Searching', body: BODY, path: [], tags: [], createdBy: null }}
        images={{}}
        extraImages={[]}
        appTheme="light"
        prefs={DEFAULT_PREFS}
        previous={null}
        next={null}
        selectionMenu="page"
        onSelectionAction={onSelectionAction}
        onMarkMenu={onMarkMenu}
        {...overrides}
      />,
    );
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  scrolledTo = [];
  onSelectionAction.mockClear();
  onMarkMenu.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  render();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.getSelection()?.removeAllRanges();
  jest.useRealTimers();
});

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = (el: Element) =>
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });

describe('the mark rail', () => {
  it('has a tick for each mark, and arrows to the previous and next', () => {
    const rail = host.querySelector('.tb-rail')!;
    expect(rail.getAttribute('aria-label')).toBe('Marks');
    expect(rail.querySelectorAll('.tb-rail-tick')).toHaveLength(4);
    expect(button('Previous mark').disabled).toBe(true);
    expect(button('Next mark').disabled).toBe(false);
  });

  it('goes down the marks one by one: a mark in the text, then a marked heading', () => {
    click(button('Next mark'));
    expect(scrolledTo).toEqual([host.querySelector('#mark-0')]);
    expect(host.querySelector('.tb-rail-tick[data-active=true]')).toBe(host.querySelectorAll('.tb-rail-tick')[0]);
    click(button('Next mark'));
    // A heading's mark goes to the heading.
    expect(scrolledTo[1]).toBe(host.querySelector('#mark-1')!.closest('.tb-h'));
    expect(scrolledTo[1].tagName).toBe('H2');
    expect(button('Previous mark').disabled).toBe(false);
  });

  it('opens a folded answer to go to a mark in it', () => {
    const fold = host.querySelector<HTMLDetailsElement>('details')!;
    expect(fold.open).toBe(false);
    click(button('Marks (4)'));
    const items = [...host.querySelectorAll('.tb-marks .tb-mark-go')];
    click(items[3]);
    expect(fold.open).toBe(true);
    expect(scrolledTo).toEqual([host.querySelector('#mark-3')]);
  });

  it('lists the marks by name, with the section each is in, and goes to the one picked', () => {
    click(button('Marks (4)'));
    const list = host.querySelector('.tb-marks')!;
    expect(list.getAttribute('role')).toBe('dialog');
    expect([...list.querySelectorAll('.tb-mark-label')].map((l) => l.textContent)).toEqual(['start', 'Searching', 'each', 'ans']);
    // "each" is in section 1; the marked heading is the section itself.
    expect([...list.querySelectorAll('.tb-mark-text')].map((t) => t.querySelector('small')?.textContent ?? null)).toEqual([
      null,
      null,
      '1 Searching',
      '1.1 Binary',
    ]);
    click(list.querySelectorAll('.tb-mark-go')[2]);
    expect(scrolledTo).toEqual([host.querySelector('#mark-2')]);
    // The list closes once a mark is picked.
    expect(host.querySelector('.tb-marks')).toBeNull();
  });

  it("asks the app to rename or remove a mark from its ⋯, or from its bookmark in the text", () => {
    click(button('Marks (4)'));
    click(button('Rename or remove each'));
    expect(onMarkMenu).toHaveBeenCalledWith(2, 'each');
    click(host.querySelector('.tb-article #mark-0')!);
    expect(onMarkMenu).toHaveBeenLastCalledWith(0, 'start');
  });

  it("isn't there when the chapter has no marks", () => {
    render({ chapter: { id: 'n-2', title: 'Plain', body: '# One\nText.', path: [], tags: [], createdBy: null } });
    expect(host.querySelector('.tb-rail')).toBeNull();
    expect(host.querySelector('.tb-shell')!.getAttribute('data-marks')).toBe('false');
  });
});

describe('marking', () => {
  it("marks a section from the contents, as the section's heading", () => {
    // Marked already: the contents offer to take it off.
    expect(button('Remove the mark from Searching')).not.toBeNull();
    click(button('Mark Binary'));
    expect(onSelectionAction).toHaveBeenCalledWith('mark', expect.objectContaining({ text: 'Binary', section: 'Binary', heading: true }));
  });

  it('marks selected words from the bar, under More', () => {
    const paragraph = [...host.querySelectorAll('.tb-article p')].find((p) => p.textContent?.startsWith('Binary search'))!;
    Range.prototype.getBoundingClientRect = () => ({ top: 300, bottom: 330, left: 40, right: 200, width: 160, height: 30, x: 40, y: 300 }) as DOMRect;
    act(() => {
      window.getSelection()!.selectAllChildren(paragraph);
      document.dispatchEvent(new Event('selectionchange'));
    });
    act(() => {
      jest.advanceTimersByTime(200);
    });
    click(button('More actions'));
    const mark = [...host.querySelectorAll('.tb-selmore button')].find((b) => b.textContent === 'Mark this place')!;
    click(mark);
    expect(onSelectionAction).toHaveBeenCalledWith('mark', expect.objectContaining({ text: 'Binary search halves the list.' }));
  });
});

describe('a path (lib/note-path.ts)', () => {
  const selectBinary = () => {
    const paragraph = [...host.querySelectorAll('.tb-article p')].find((p) => p.textContent?.startsWith('Binary search'))!;
    Range.prototype.getBoundingClientRect = () => ({ top: 300, bottom: 330, left: 40, right: 200, width: 160, height: 30, x: 40, y: 300 }) as DOMRect;
    act(() => {
      window.getSelection()!.selectAllChildren(paragraph);
      document.dispatchEvent(new Event('selectionchange'));
    });
    act(() => {
      jest.advanceTimersByTime(200);
    });
  };

  it('opens at the mark it names, once for each key', () => {
    render({ jumpTo: { section: null, mark: 'each', key: 1 } });
    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(scrolledTo).toEqual([host.querySelector('#mark-2')]);
    render({ jumpTo: { section: null, mark: 'each', key: 1 } });
    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(scrolledTo).toHaveLength(1);
  });

  it('opens at the section it names, by its heading’s words', () => {
    render({ jumpTo: { section: 'binary', mark: null, key: 2 } });
    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(scrolledTo).toHaveLength(1);
    expect(scrolledTo[0].textContent).toContain('Binary');
    expect(scrolledTo[0].classList.contains('tb-flash')).toBe(true);
  });

  it('is copied for the section of the words selected, under More', () => {
    selectBinary();
    click(button('More actions'));
    const copy = [...host.querySelectorAll('.tb-selmore button')].find((b) => b.textContent === 'Copy path for AI')!;
    click(copy);
    expect(onSelectionAction).toHaveBeenCalledWith('path', expect.objectContaining({ text: 'Binary search halves the list.', section: 'Binary' }));
  });
});

describe('links to notes (lib/rich-text.ts)', () => {
  const onOpenNote = jest.fn();
  const LINKED = ['# Causes', 'Trade grew {#Trade}after [[1990 history|the reforms]].', '', '## Results', 'See [[#Causes]] and [[#Trade]].'].join(
    '\n',
  );
  const renderLinked = (overrides: Partial<TextbookReaderProps> = {}) =>
    render({ chapter: { id: 'n-2', title: 'India', body: LINKED, path: [], tags: [], createdBy: null }, onOpenNote, ...overrides });
  const links = () => [...host.querySelectorAll<HTMLElement>('.tb-note-link')];

  beforeEach(() => onOpenNote.mockClear());

  it('shows a link’s words, and hands a tap or Enter on it to the app', () => {
    renderLinked();
    expect(links().map((l) => l.textContent)).toEqual(['the reforms', 'Causes', 'Trade']);
    expect(links()[0].getAttribute('role')).toBe('link');
    click(links()[0]);
    expect(onOpenNote).toHaveBeenLastCalledWith({ target: '1990 history', note: '1990 history', section: null });
    act(() => {
      links()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(onOpenNote).toHaveBeenLastCalledWith({ target: '#Causes', note: '', section: 'Causes' });
  });

  it('isn’t opened by the end of choosing its words', () => {
    renderLinked();
    act(() => {
      window.getSelection()!.selectAllChildren(links()[0]);
    });
    click(links()[0]);
    expect(onOpenNote).not.toHaveBeenCalled();
  });

  it('goes to a mark named like the section a link names, when no heading is', () => {
    renderLinked({ jumpTo: { section: 'Trade', mark: null, key: 3 } });
    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(scrolledTo).toEqual([host.querySelector('#mark-0')]);
  });
});

describe('checklists in the reader', () => {
  const CHECKS = '## Plan\n- [ ] Revise\n- Plain point\n- [x] Read';
  const renderChecks = (overrides: Partial<TextbookReaderProps> = {}) =>
    render({ chapter: { id: 'n-3', title: 'Plan', body: CHECKS, path: [], tags: [], createdBy: null }, ...overrides });
  const boxes = () => [...host.querySelectorAll<HTMLElement>('.tb-check-box')];

  it('shows a box for each item, ticked or not, and hands a tap on one to the app', () => {
    const onToggleCheck = jest.fn();
    renderChecks({ onToggleCheck });
    expect(boxes().map((b) => [b.tagName, b.getAttribute('aria-label'), b.getAttribute('aria-checked')])).toEqual([
      ['BUTTON', 'Revise', 'false'],
      ['BUTTON', 'Read', 'true'],
    ]);
    expect(host.querySelector('li.tb-check-done')?.textContent).toBe('Read');
    expect(host.textContent).not.toContain('[ ]');
    click(boxes()[1]);
    expect(onToggleCheck).toHaveBeenCalledWith(1);
  });

  it('only shows the boxes when the app can’t tick them', () => {
    renderChecks();
    expect(boxes().map((b) => b.tagName)).toEqual(['SPAN', 'SPAN']);
  });
});

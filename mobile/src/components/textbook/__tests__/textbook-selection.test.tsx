/**
 * The reader's own bar for selected text on the web, next to the browsers' own selection menus:
 * Chrome's (Android) is turned off; Safari's (iPhone and iPad) can't be, so the bar keeps out of its way.
 * @jest-environment node
 */
import '@/test-utils/browser-page';

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { TextbookView } from '@/components/textbook/textbook-view';
import { DEFAULT_PREFS } from '@/components/textbook/types';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
// iPadOS asks for sites as a Mac.
const IPAD_OR_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const JSDOM_UA = navigator.userAgent;

let root: Root;
let host: HTMLElement;

function setDevice(userAgent: string, maxTouchPoints: number) {
  Object.defineProperty(navigator, 'userAgent', { value: userAgent, configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: maxTouchPoints, configurable: true });
}

beforeAll(() => {
  // jsdom doesn't lay text out: the picked words are somewhere in the middle of the page.
  Range.prototype.getBoundingClientRect = () =>
    ({ top: 300, bottom: 330, left: 40, right: 200, width: 160, height: 30, x: 40, y: 300 }) as DOMRect;
});

beforeEach(() => {
  jest.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root.render(
      <TextbookView
        chapter={{ id: 'n-1', title: 'Averages', body: 'Arithmetic Mean is a numerical value obtained by adding all the values.', path: [], tags: [], createdBy: null }}
        images={{}}
        extraImages={[]}
        appTheme="light"
        prefs={DEFAULT_PREFS}
        bookmarks={[]}
        previous={null}
        next={null}
        selectionMenu="page"
      />,
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.getSelection()?.removeAllRanges();
  setDevice(JSDOM_UA, 0);
  jest.useRealTimers();
});

const paragraph = () => host.querySelector('.tb-article p')!;
const bar = () => host.querySelector<HTMLElement>('.tb-selbar');

/** A press, or a request for a menu, as the browser sends it (jsdom has no PointerEvent). */
function fire(type: 'pointerdown' | 'contextmenu', pointerType: string, target: Element = paragraph()) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

/** Selects an element's text and waits for the reader to notice. */
function select(el: Element) {
  act(() => {
    window.getSelection()!.selectAllChildren(el);
    document.dispatchEvent(new Event('selectionchange'));
    jest.advanceTimersByTime(200);
  });
}

function scroll() {
  act(() => {
    host.querySelector('.tb-scroll')!.dispatchEvent(new Event('scroll'));
  });
}

describe("Chrome's menu on Android", () => {
  it('is turned off for text picked by touch, also when a selection handle is let go', () => {
    fire('pointerdown', 'touch');
    select(paragraph());
    // After the long press that picked a word.
    expect(fire('contextmenu', 'touch').defaultPrevented).toBe(true);
    // After a handle is let go: no press reaches the page, and the request says it came from a mouse,
    // going to whatever has focus, which can be outside the reader.
    expect(fire('contextmenu', 'mouse').defaultPrevented).toBe(true);
    expect(fire('contextmenu', 'mouse', document.body).defaultPrevented).toBe(true);
    // The reader's own bar shows instead.
    expect(bar()).not.toBeNull();
  });

  it("is left alone for a mouse's right click, and when no text in the chapter is picked", () => {
    select(paragraph());
    fire('pointerdown', 'mouse');
    expect(fire('contextmenu', 'mouse').defaultPrevented).toBe(false);

    act(() => window.getSelection()!.removeAllRanges());
    fire('pointerdown', 'touch');
    expect(fire('contextmenu', 'touch').defaultPrevented).toBe(false);

    // The toolbar's title is the reader's, but not the chapter's text.
    select(host.querySelector('.tb-bar-title')!);
    expect(fire('contextmenu', 'touch').defaultPrevented).toBe(false);
  });
});

describe("the reader's bar", () => {
  it('sits over the text picked, and goes when the page scrolls', () => {
    fire('pointerdown', 'touch');
    select(paragraph());
    expect(bar()?.dataset.docked).toBe('false');
    expect(bar()?.style.top).toBe('290px');
    scroll();
    expect(bar()).toBeNull();
  });

  it.each([
    ['iPhone', IPHONE],
    ['iPad', IPAD_OR_MAC],
  ])("is docked at the foot of the page on an %s, out of Safari's menu's way, and stays there while scrolling", (_device, ua) => {
    setDevice(ua, 5);
    fire('pointerdown', 'touch');
    select(paragraph());
    expect(bar()?.dataset.docked).toBe('true');
    expect(bar()?.style.top).toBe('');
    expect(bar()?.style.left).toBe('');
    scroll();
    expect(bar()?.dataset.docked).toBe('true');
    // Its actions still use the picked text.
    expect(bar()?.querySelector('[aria-label="Highlight"]')).not.toBeNull();
  });

  it('stays over the text on a Mac, and on an iPad used with a trackpad', () => {
    setDevice(IPAD_OR_MAC, 0);
    fire('pointerdown', 'mouse');
    select(paragraph());
    expect(bar()?.dataset.docked).toBe('false');

    setDevice(IPAD_OR_MAC, 5);
    act(() => window.getSelection()!.removeAllRanges());
    fire('pointerdown', 'mouse');
    select(paragraph());
    expect(bar()?.dataset.docked).toBe('false');
  });
});

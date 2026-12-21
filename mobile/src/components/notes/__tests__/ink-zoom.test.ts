import { act, renderHook } from '@testing-library/react-native';
import type { ComponentRef } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent, ScrollView } from 'react-native';

import { fitWindow, usePageScroll } from '@/components/notes/ink-zoom';

describe('fitWindow', () => {
  it('puts a canvas at least as big as the page at its start', () => {
    expect(fitWindow(300, 1000, 800, 100, 600)).toBe(0);
    expect(fitWindow(300, 1000, 1000, 100, 600)).toBe(0);
  });

  it('stays put while what is on screen is well inside it', () => {
    // A 1000 px canvas on a 5000 px page, 500 px on screen: 125 px to spare at each end.
    expect(fitWindow(0, 1000, 5000, 100, 600)).toBe(0);
    expect(fitWindow(400, 1000, 5000, 600, 1100)).toBe(400);
  });

  it('moves to centre what is on screen when it comes near an edge', () => {
    expect(fitWindow(0, 1000, 5000, 700, 1200)).toBe(450);
    expect(fitWindow(1000, 1000, 5000, 1050, 1550)).toBe(800);
  });

  it('stays on the page at its ends', () => {
    expect(fitWindow(3000, 1000, 5000, 4600, 5100)).toBe(4000);
    // At the end of the page, the part on screen may reach the canvas's end.
    expect(fitWindow(4000, 1000, 5000, 4500, 5000)).toBe(4000);
    expect(fitWindow(0, 1000, 5000, -200, 300)).toBe(0);
  });

  it('comes back onto a page that got shorter', () => {
    expect(fitWindow(4500, 1000, 4000, 2500, 3000)).toBe(2250);
  });

  it('stays where it is while the page is off screen', () => {
    expect(fitWindow(1200, 1000, 5000, -2000, -1000)).toBe(1200);
    expect(fitWindow(4800, 1000, 5000, 6000, 7000)).toBe(4000);
  });
});

describe('usePageScroll', () => {
  let now = 0;
  beforeEach(() => {
    now = 10_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => jest.restoreAllMocks());

  async function setup() {
    const scrollTo = jest.fn();
    const hook = await renderHook(() => usePageScroll());
    await act(async () => hook.result.current.ref({ scrollTo } as unknown as ComponentRef<typeof ScrollView>));
    const event = (y: number, contentHeight = 2000, viewHeight = 800) =>
      ({
        nativeEvent: {
          contentOffset: { x: 0, y },
          contentSize: { width: 400, height: contentHeight },
          layoutMeasurement: { width: 400, height: viewHeight },
        },
      }) as NativeSyntheticEvent<NativeScrollEvent>;
    return { scroll: hook.result.current, scrollTo, event };
  }

  const targets = (scrollTo: jest.Mock) => scrollTo.mock.calls.map(([to]) => (to as { y: number }).y);

  it('keeps count through a run of moves, before their scroll events come', async () => {
    const { scroll, scrollTo, event } = await setup();
    scroll.onScroll(event(100));
    now += 1000;
    scroll.pageScroll.scrollBy(10);
    now += 10;
    scroll.pageScroll.scrollBy(10);
    // A late event from the first move doesn't take the count back.
    now += 10;
    scroll.onScroll(event(110));
    now += 10;
    scroll.pageScroll.scrollBy(10);
    expect(targets(scrollTo)).toEqual([110, 120, 130]);
    expect(scroll.pageScroll.offset()).toBe(130);
  });

  it('goes by the scroll events once the page has stopped scrolling', async () => {
    const { scroll, event } = await setup();
    scroll.pageScroll.scrollBy(40);
    now += 1000;
    scroll.onScroll(event(500));
    expect(scroll.pageScroll.offset()).toBe(500);
  });

  it('stops at the bottom in a run, so moving back up starts straight away', async () => {
    const { scroll, scrollTo, event } = await setup();
    // 2000 tall in an 800 tall screen: it goes down to 1200.
    scroll.onScroll(event(1190));
    now += 1000;
    scroll.pageScroll.scrollBy(5);
    now += 10;
    scroll.pageScroll.scrollBy(50);
    now += 10;
    scroll.pageScroll.scrollBy(50);
    now += 10;
    scroll.pageScroll.scrollBy(-30);
    expect(targets(scrollTo)).toEqual([1195, 1200, 1170]);
  });

  it('lets a move on its own go past the last known bottom (the page may have grown)', async () => {
    const { scroll, scrollTo, event } = await setup();
    scroll.onScroll(event(1200));
    now += 1000;
    scroll.pageScroll.scrollBy(300);
    expect(targets(scrollTo)).toEqual([1500]);
  });

  it('never goes above the top', async () => {
    const { scroll, scrollTo, event } = await setup();
    scroll.onScroll(event(20));
    now += 1000;
    scroll.pageScroll.scrollBy(-50);
    now += 10;
    scroll.pageScroll.scrollBy(-50);
    expect(targets(scrollTo)).toEqual([0]);
  });

  it('tells listeners every scroll, until they stop listening', async () => {
    const { scroll, event } = await setup();
    const heard: number[] = [];
    const stop = scroll.pageScroll.subscribe((y) => heard.push(y));
    scroll.onScroll(event(10));
    scroll.pageScroll.scrollBy(5);
    scroll.onScroll(event(15));
    stop();
    scroll.onScroll(event(30));
    expect(heard).toEqual([10, 15]);
  });

  it('starts a new scrolling screen at the top', async () => {
    const { scroll, event } = await setup();
    scroll.onScroll(event(700));
    await act(async () => scroll.ref({ scrollTo: jest.fn() } as unknown as ComponentRef<typeof ScrollView>));
    expect(scroll.pageScroll.offset()).toBe(0);
  });
});

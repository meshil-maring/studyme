// Zooming the handwriting page: the limits, and scrolling the screen around it so the spot
// being zoomed stays put.
import { useCallback, useMemo, useRef, type ComponentRef } from 'react';
import { Platform, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from 'react-native';

/** 1 = the page fits the width of the screen. */
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 3;
/** What one press of zoom in or out multiplies or divides by. */
export const ZOOM_STEP = 1.25;

export const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom * 100) / 100));

/** The up-and-down scrolling of the screen the page is on. */
export type PageScroll = {
  /** How far the screen is scrolled. */
  offset: () => number;
  scrollBy: (dy: number) => void;
  /** Calls `listener` with the new offset whenever the screen scrolls; gives back a function that stops it. */
  subscribe: (listener: (offset: number) => void) => () => void;
};

/**
 * For this long (ms) after the page scrolls the screen itself, its scroll events are taken to
 * be late ones from its own scrolling, and the page keeps count of where it is.
 */
const OWN_SCROLL = 150;

/** On the web, the element a ScrollView scrolls (null elsewhere). */
export function scrollableNode(view: ComponentRef<typeof ScrollView> | null): HTMLElement | null {
  if (Platform.OS !== 'web' || !view) return null;
  const node = (view as unknown as { getScrollableNode?: () => unknown }).getScrollableNode?.();
  return node && typeof (node as HTMLElement).scrollTop === 'number' ? (node as HTMLElement) : null;
}

/** Give `ref` and `onScroll` to the screen's ScrollView, and `pageScroll` to the InkCanvas. */
export function usePageScroll() {
  const scroller = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const y = useRef(0);
  // How far down it goes, as its last scroll event said (none yet: no limit).
  const limit = useRef(Infinity);
  // When the page last scrolled it.
  const movedAt = useRef(0);
  const listeners = useRef(new Set<(offset: number) => void>());
  const ref = useCallback((node: ComponentRef<typeof ScrollView> | null) => {
    scroller.current = node;
    // A new ScrollView (e.g. going full screen) starts at the top.
    if (node) {
      y.current = 0;
      limit.current = Infinity;
    }
  }, []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    limit.current = Math.max(0, contentSize.height - layoutMeasurement.height);
    if (Date.now() - movedAt.current > OWN_SCROLL) y.current = contentOffset.y;
    for (const listener of listeners.current) listener(contentOffset.y);
  }, []);
  const pageScroll: PageScroll = useMemo(
    () => ({
      offset: () => y.current,
      scrollBy: (dy) => {
        // On the web, move the scrolling element itself: scroll events come later, so many
        // small moves in a row (a finger scrolling) would each start from an old place.
        const node = scrollableNode(scroller.current);
        if (node) {
          node.scrollTop += dy;
          y.current = node.scrollTop;
          return;
        }
        // Elsewhere the page keeps count itself while it scrolls. In a run of moves (a finger
        // scrolling) it stops at the bottom, so moving back up starts straight away; a move on
        // its own goes as far as asked, as the screen may have grown since it last scrolled.
        const run = Date.now() - movedAt.current < OWN_SCROLL;
        const next = Math.max(0, run ? Math.min(limit.current, y.current + dy) : y.current + dy);
        movedAt.current = Date.now();
        if (next === y.current) return;
        y.current = next;
        scroller.current?.scrollTo({ y: next, animated: false });
      },
      subscribe: (listener) => {
        listeners.current.add(listener);
        return () => {
          listeners.current.delete(listener);
        };
      },
    }),
    [],
  );
  return { ref, onScroll, pageScroll };
}

/**
 * Where a canvas `size` long goes along one side of a page `total` long (pixels), to cover the
 * part on screen (`from` to `to`) with room to spare. It stays at `at` until the part on screen
 * comes near its edge, so it seldom moves.
 */
export function fitWindow(at: number, size: number, total: number, from: number, to: number): number {
  const most = Math.max(0, total - size);
  if (most === 0) return 0;
  const lo = Math.max(0, from);
  const hi = Math.min(total, to);
  // The page is off screen: leave the canvas where it is.
  if (hi <= lo) return Math.min(most, Math.max(0, at));
  const slack = Math.max(0, size - (hi - lo)) / 4;
  const covered = at <= most && lo >= at + (at > 0 ? slack : 0) && hi <= at + size - (at < most ? slack : 0);
  if (covered) return at;
  return Math.min(most, Math.max(0, Math.round((lo + hi - size) / 2)));
}

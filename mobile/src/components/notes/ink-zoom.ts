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
};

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
  const ref = useCallback((node: ComponentRef<typeof ScrollView> | null) => {
    scroller.current = node;
    // A new ScrollView (e.g. going full screen) starts at the top.
    if (node) y.current = 0;
  }, []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    y.current = e.nativeEvent.contentOffset.y;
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
        scroller.current?.scrollTo({ y: Math.max(0, y.current + dy), animated: false });
      },
    }),
    [],
  );
  return { ref, onScroll, pageScroll };
}

import { useEffect, useRef, useState } from 'react';
import { Keyboard, type ViewInstance } from 'react-native';

/**
 * How much of a view the keyboard covers (dp from its bottom), and whether the keyboard is up. For
 * putting a bar on top of the keyboard over a page that doesn't move out of its way: edge to edge,
 * Android may cover the page rather than make it shorter, and when it does make it shorter this is 0.
 * Put `ref` and `onLayout` on the view.
 */
export function useKeyboardOverlap() {
  const ref = useRef<ViewInstance>(null);
  // Where the keyboard's top is in the window (dp); null while it is down.
  const keyboardTop = useRef<number | null>(null);
  const [shown, setShown] = useState(false);
  const [overlap, setOverlap] = useState(0);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      keyboardTop.current = e?.endCoordinates?.screenY ?? null;
      setShown(true);
      measureOverlap(ref.current, keyboardTop, setOverlap);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      keyboardTop.current = null;
      setShown(false);
      setOverlap(0);
    });
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  return {
    ref,
    // The view changed size (the window made room for the keyboard, or gave it back): measured again.
    onLayout: () => measureOverlap(ref.current, keyboardTop, setOverlap),
    overlap,
    shown,
  };
}

function measureOverlap(view: ViewInstance | null, keyboardTop: { current: number | null }, set: (overlap: number) => void) {
  const top = keyboardTop.current;
  if (top === null || !view || typeof view.measureInWindow !== 'function') {
    set(0);
    return;
  }
  view.measureInWindow((_x, y, _width, height) => {
    // The keyboard went down while this was being measured.
    if (keyboardTop.current === null) return;
    set(Math.max(0, Math.round(y + height - top)));
  });
}

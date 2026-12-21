// Handwritten notes: a paper page to write on with a finger or a digital pen, the tools for
// it (pen, highlighter, eraser, lasso, colours, undo, zoom), and the finished page shown in a note.
//
// The page is drawn as one SVG picture (see src/lib/ink.ts). The line being drawn right now is
// drawn on top of it — on the web as an SVG path changed directly on every pen move (no
// re-render, so the ink keeps up with the pen), elsewhere as small rounded views. Once the
// picture with the new line has loaded, those go.
//
// On the web (an iPad in Safari, say) the page reads pointer events itself, so it knows a pen
// from a finger: once a pen has been used, only the pen writes, a palm resting on the page is
// ignored, and fingers scroll, pinch to zoom, and tap with two fingers to undo (three to redo).
//
// Android builds with Skia draw the page with it instead (skia-ink-canvas.android.tsx), which
// does the same for a pen there, and lets text be typed on the page.

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Image } from 'expo-image';
import { useSQLiteContext } from 'expo-sqlite';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ComponentType,
} from 'react';
import {
  BackHandler,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';

import { ColorPickerModal, useRecentColors } from '@/components/notes/color-picker';
import { AFTER_PEN, FINGER_SLOP, HOLD_TO_STRAIGHTEN, MIN_STEP, PINCH_SLOP, TAP_TIME } from '@/components/notes/ink-input';
import { clampZoom, MAX_ZOOM, MIN_ZOOM, scrollableNode, ZOOM_STEP, type PageScroll } from '@/components/notes/ink-zoom';
import { PageButton } from '@/components/notes/page-button';
import { SKIA_INK } from '@/components/notes/skia-ink';
import { useColors } from '@/components/ui';
import { ImageViewer } from '@/components/ui/image-viewer';
import { getSetting, setSetting, SETTINGS } from '@/data/settings';
import { confirm } from '@/lib/confirm';
import {
  emptyInk,
  clampMove,
  eraseAt,
  hasInk,
  HIGHLIGHTER_OPACITY,
  inkDataUri,
  itemsBounds,
  livePenPath,
  lowestPoint,
  moveStrokes,
  moveTexts,
  MAX_INK_LENGTH,
  MAX_PAGE_HEIGHT,
  MAX_SHEETS,
  MAX_TEXTS,
  MORE_SPACE,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  penPath,
  serializeInk,
  straightened,
  strokeAt,
  strokePath,
  strokesBounds,
  strokesInLasso,
  TEXT_SIZES,
  textPlacement,
  textsOf,
  withTexts,
  type Ink,
  type InkText,
  type Paper,
  type Stroke,
} from '@/lib/ink';

type McIcon = ComponentProps<typeof MaterialCommunityIcons>['name'];

export type InkTool = 'pen' | 'highlighter' | 'eraser' | 'select' | 'text' | 'hand';

const WEB = Platform.OS === 'web';
/**
 * Where "only the pen writes" can be set: the web reads which pointer is a pen, and so does
 * Android's Skia page (skia-ink-canvas.android.tsx).
 */
const PEN_ONLY = WEB || SKIA_INK;

export const PEN_COLORS = [
  { color: '#1f2933', name: 'Black' },
  { color: '#1f3f8f', name: 'Blue' },
  { color: '#d64545', name: 'Red' },
  { color: '#2e9d4f', name: 'Green' },
  { color: '#7c5cd6', name: 'Purple' },
];
export const HIGHLIGHTER_COLORS = [
  { color: '#f5d90a', name: 'Yellow' },
  { color: '#5fd38a', name: 'Green' },
  { color: '#ff7eb6', name: 'Pink' },
  { color: '#6fb8ff', name: 'Blue' },
];
type SizedTool = Exclude<InkTool, 'hand' | 'select' | 'text'>;
const hasSizes = (tool: InkTool): tool is SizedTool => tool !== 'hand' && tool !== 'select' && tool !== 'text';
/** Extra fine to thick — in page units (the page is 1000 wide). */
const SIZES: Record<SizedTool, number[]> = {
  pen: [2, 3.5, 5, 8],
  highlighter: [14, 22, 30, 42],
  eraser: [8, 16, 28, 44],
};
const SIZE_NAMES = ['Extra fine', 'Thin', 'Medium', 'Thick'];
/** The sizes of typed text (see TEXT_SIZES in lib/ink.ts). */
const TEXT_SIZE_NAMES = ['Small', 'Medium', 'Large', 'Heading'];
const HISTORY = 100;
/** How far a copy is put from what it copies, so both can be seen. */
const DUPLICATE_SHIFT = 50;

/**
 * Whether only a digital pen writes (fingers then scroll and zoom). Saved on the device. Until
 * it has been chosen, using a pen turns it on, as most people with a pen rest their hand on
 * the screen while writing.
 */
function usePenOnly() {
  const db = useSQLiteContext();
  const [on, setOn] = useState(false);
  // '1', '0', or null until it has been chosen (or turned on by using a pen).
  const choice = useRef<string | null>(null);
  // Shown for a moment after a pen turned it on, so it doesn't come as a surprise.
  const [justTurnedOn, setJustTurnedOn] = useState(false);

  useEffect(() => {
    let live = true;
    getSetting(db, SETTINGS.inkPenOnly)
      .then((saved) => {
        if (!live || choice.current !== null) return;
        choice.current = saved;
        if (saved === '1') setOn(true);
      })
      .catch(() => {
        // Without the setting, fingers write until a pen is used.
      });
    return () => {
      live = false;
    };
  }, [db]);

  useEffect(() => {
    if (!justTurnedOn) return;
    const timer = setTimeout(() => setJustTurnedOn(false), 6000);
    return () => clearTimeout(timer);
  }, [justTurnedOn]);

  const set = useCallback(
    (next: boolean) => {
      choice.current = next ? '1' : '0';
      setOn(next);
      setJustTurnedOn(false);
      setSetting(db, SETTINGS.inkPenOnly, choice.current).catch(() => {});
    },
    [db],
  );

  /** A pen touched the page. */
  const sawPen = useCallback(() => {
    if (choice.current !== null) return;
    set(true);
    setJustTurnedOn(true);
  }, [set]);

  return { on, set, sawPen, justTurnedOn };
}

/** The text box being typed in: its place in the page's texts, and the page as it was before. */
type Typing = { index: number; before: Ink; isNew: boolean; baseLength: number };

/** A text whose lines don't add up to what it says (they were worked out for an older version) is shown as typed. */
function withMatchingLines(text: InkText): InkText {
  return text.l.join('') === text.t.replace(/\n/g, '') ? text : { ...text, l: text.t.split('\n') };
}

/** Everything the handwriting editor keeps: the page, undo / redo and the chosen tool. */
export function useInkEditor() {
  const [ink, setInkState] = useState<Ink>(() => emptyInk());
  // The page as it is now, also before it has redrawn: on Android a second line can arrive in
  // between, and must be added to the page with the first one.
  const latestInk = useRef(ink);
  const setInk = useCallback((next: Ink) => {
    latestInk.current = next;
    setInkState(next);
  }, []);
  const [past, setPast] = useState<Ink[]>([]);
  const [future, setFuture] = useState<Ink[]>([]);
  const [tool, setToolState] = useState<InkTool>('pen');
  /** The selected lines (their places in `ink.strokes`), when the select tool is in use. */
  const [selection, setSelection] = useState<number[]>([]);
  /** The selected typed texts (their places in the page's texts). */
  const [textSelection, setTextSelection] = useState<number[]>([]);
  const [penColor, setPenColor] = useState(PEN_COLORS[0].color);
  const [highlighterColor, setHighlighterColor] = useState(HIGHLIGHTER_COLORS[0].color);
  const [textColor, setTextColorState] = useState(PEN_COLORS[0].color);
  const [sizeIndex, setSizeIndex] = useState<Record<SizedTool, number>>({
    pen: 2,
    highlighter: 1,
    eraser: 1,
  });
  const [textSizeIndex, setTextSizeIndex] = useState(1);
  const [typing, setTyping] = useState<Typing | null>(null);
  /** The eraser rubs out whole lines, rather than only the part under it. */
  const [eraseWhole, setEraseWhole] = useState(false);
  const penOnly = usePenOnly();
  const [full, setFull] = useState(false);
  const [zoom, setZoomState] = useState(MIN_ZOOM);
  const setZoom = useCallback(
    (next: number | ((zoom: number) => number)) =>
      setZoomState((now) => clampZoom(typeof next === 'function' ? next(now) : next)),
    [],
  );

  /** Starts with a saved page, with nothing to undo. */
  const load = useCallback(
    (next: Ink) => {
      setInk(next);
      setPast([]);
      setFuture([]);
      setSelection([]);
      setTextSelection([]);
      setTyping(null);
    },
    [setInk],
  );

  /**
   * A change that can be undone. `before` is the page as it was (default: as it is now). The
   * selection goes, unless `keep` and `keepTexts` give the lines and texts to stay selected.
   */
  function commit(next: Ink, before: Ink = ink, keep: number[] = [], keepTexts: number[] = []) {
    setPast((p) => [...p.slice(-(HISTORY - 1)), before]);
    setFuture([]);
    setInk(next);
    setSelection(keep);
    setTextSelection(keepTexts);
  }

  /** `page` with typing over: the text typed in keeps its lines right, and an empty one goes. */
  function settle(page: Ink, now: Typing): Ink {
    const texts = textsOf(page);
    const box = texts[now.index];
    if (box?.t.trim()) {
      const fixed = withMatchingLines(box);
      return fixed === box ? page : withTexts(page, texts.map((t, i) => (i === now.index ? fixed : t)));
    }
    // An empty new box leaves the page as it was; an old one emptied is deleted.
    if (now.isNew || !box) return now.before;
    return withTexts(page, texts.filter((_, i) => i !== now.index));
  }

  /**
   * Stops typing: what was typed becomes one step to undo. `last` is the text as it was finally
   * typed, when the page may not have caught up with it yet. Gives the page as it is then.
   */
  function finishTyping(last?: Partial<InkText>): Ink {
    if (!typing) return ink;
    // From the newest page: the text's lines can have changed since it last redrew.
    const now = latestInk.current;
    let page = now;
    const texts = textsOf(now);
    if (last && texts[typing.index]) {
      page = withTexts(now, texts.map((t, i) => (i === typing.index ? { ...t, ...last } : t)));
    }
    page = settle(page, typing);
    setTyping(null);
    if (page !== now) setInk(page);
    if (page !== typing.before) {
      setPast((p) => [...p.slice(-(HISTORY - 1)), typing.before]);
      setFuture([]);
    }
    return page;
  }

  /** The page as it is, once any typing is finished. */
  const current = () => finishTyping();

  function setTool(next: InkTool) {
    finishTyping();
    setToolState(next);
    if (next !== 'select') {
      setSelection([]);
      setTextSelection([]);
    }
  }

  function addStroke(stroke: Stroke) {
    const page = latestInk.current;
    const next = { ...page, strokes: [...page.strokes, stroke] };
    if (serializeInk(next).length > MAX_INK_LENGTH) {
      setFull(true);
      return;
    }
    setFull(false);
    commit(next, page);
  }

  function undo() {
    let now = ink;
    if (typing) {
      now = settle(ink, typing);
      setTyping(null);
      if (now !== typing.before) {
        // Undo while typing takes back all of the typing at once.
        setFuture((f) => [now, ...f]);
        setInk(typing.before);
        setSelection([]);
        setTextSelection([]);
        setFull(false);
        return;
      }
    }
    const previous = past[past.length - 1];
    if (!previous) {
      if (now !== ink) setInk(now);
      return;
    }
    setPast(past.slice(0, -1));
    setFuture((f) => [now, ...f]);
    setInk(previous);
    setSelection([]);
    setTextSelection([]);
    setFull(false);
  }

  function redo() {
    if (typing) return;
    const [next, ...rest] = future;
    if (!next) return;
    setFuture(rest);
    setPast((p) => [...p, ink]);
    setInk(next);
    setSelection([]);
    setTextSelection([]);
  }

  /**
   * Starts typing: in the text at `at` (its place in the page's texts), or in a new one where the
   * page was tapped. While typing, a tap only finishes it.
   */
  function beginText(at: number | { x: number; y: number }) {
    if (typing) {
      finishTyping();
      return;
    }
    const texts = textsOf(ink);
    const baseLength = serializeInk(ink).length;
    setSelection([]);
    setTextSelection([]);
    if (typeof at === 'number') {
      if (texts[at]) setTyping({ index: at, before: ink, isNew: false, baseLength });
      return;
    }
    // Room for at least a few words.
    if (texts.length >= MAX_TEXTS || baseLength > MAX_INK_LENGTH - 500) {
      setFull(true);
      return;
    }
    const s = TEXT_SIZES[textSizeIndex];
    const box: InkText = { ...textPlacement(ink, at.x, at.y, s), w: 0, s, c: textColor, t: '', l: [''] };
    setTyping({ index: texts.length, before: ink, isNew: true, baseLength });
    setInk(withTexts(ink, [...texts, box]));
  }

  /** Changes the text being typed in: what it says, how its lines fall, its colour or its size. */
  function editText(change: Partial<InkText>) {
    const now = typing;
    const box = now ? textsOf(ink)[now.index] : undefined;
    if (!now || !box) return;
    // Only this text changes while typing, so the rest of the page needn't be counted again.
    if (now.baseLength + JSON.stringify({ ...box, ...change }).length + 12 > MAX_INK_LENGTH) {
      setFull(true);
      return;
    }
    // From the newest page: the text and its lines can change in the same moment.
    const page = latestInk.current;
    const texts = textsOf(page);
    if (texts[now.index]) setInk(withTexts(page, texts.map((t, i) => (i === now.index ? { ...t, ...change } : t))));
  }

  /** Deletes the text being typed in (one step to undo). */
  function deleteText() {
    if (!typing) return;
    const now = latestInk.current;
    const page = typing.isNew ? typing.before : withTexts(now, textsOf(now).filter((_, i) => i !== typing.index));
    setTyping(null);
    setInk(page);
    if (page !== typing.before) {
      setPast((p) => [...p.slice(-(HISTORY - 1)), typing.before]);
      setFuture([]);
    }
  }

  const size = hasSizes(tool) ? SIZES[tool][sizeIndex[tool]] : 0;
  const chosen = new Set(selection);
  const chosenTexts = new Set(textSelection);
  const selected = selection.length + textSelection.length;

  return {
    ink,
    load,
    tool,
    setTool,
    zoom,
    setZoom,
    penColor,
    setPenColor,
    highlighterColor,
    setHighlighterColor,
    sizeIndex: hasSizes(tool) ? sizeIndex[tool] : -1,
    setSize: (index: number) => {
      if (hasSizes(tool)) setSizeIndex((s) => ({ ...s, [tool]: index }));
    },
    eraseWhole,
    setEraseWhole,
    penOnly,
    /**
     * Fingers scroll the screen rather than write: with the hand and text tools, or on the web once
     * only the pen writes. The screen's ScrollView should scroll then.
     */
    fingersScroll: tool === 'hand' || tool === 'text' || (WEB && penOnly.on),
    /** Text can be typed on the page (Android's Skia page, see skia-ink-canvas.android.tsx). */
    canType: SKIA_INK,
    textColor,
    /** The colour of new text, and of the text being typed in. */
    setTextColor: (color: string) => {
      setTextColorState(color);
      editText({ c: color });
    },
    textSizeIndex,
    setTextSize: (index: number) => {
      setTextSizeIndex(index);
      editText({ s: TEXT_SIZES[index] });
    },
    /** The place of the text being typed in among the page's texts, or -1. */
    typingIndex: typing ? typing.index : -1,
    beginText,
    editText,
    finishTyping,
    deleteText,
    selection,
    textSelection,
    /** Selects some lines and texts (their places in the page). */
    select: (strokes: number[], texts: number[] = []) => {
      setSelection(strokes);
      setTextSelection(texts);
    },
    deselect: () => {
      setSelection([]);
      setTextSelection([]);
    },
    /** Moves the selection by (dx, dy) page units; it stays selected. */
    moveSelection: (dx: number, dy: number) => {
      if (selected === 0 || (dx === 0 && dy === 0)) return;
      commit(moveTexts(moveStrokes(ink, selection, dx, dy), textSelection, dx, dy), ink, selection, textSelection);
    },
    deleteSelection: () => {
      if (selected === 0) return;
      commit(
        withTexts(
          { ...ink, strokes: ink.strokes.filter((_, i) => !chosen.has(i)) },
          textsOf(ink).filter((_, i) => !chosenTexts.has(i)),
        ),
      );
    },
    /** Copies the selection a little down and right; the copies become the selection. */
    duplicateSelection: () => {
      const copies = ink.strokes.filter((_, i) => chosen.has(i));
      const texts = textsOf(ink);
      const textCopies = texts.filter((_, i) => chosenTexts.has(i));
      const bounds = itemsBounds(copies, textCopies);
      if (!bounds) return;
      const [dx, dy] = clampMove(bounds, DUPLICATE_SHIFT, DUPLICATE_SHIFT, ink.height);
      const moved = moveStrokes({ ...ink, strokes: copies }, copies.map((_, i) => i), dx, dy).strokes;
      const movedTexts = textCopies.map((t) => ({ ...t, x: Math.round(t.x + dx), y: Math.round(t.y + dy) }));
      const next = withTexts({ ...ink, strokes: [...ink.strokes, ...moved] }, [...texts, ...movedTexts]);
      if (texts.length + movedTexts.length > MAX_TEXTS || serializeInk(next).length > MAX_INK_LENGTH) {
        setFull(true);
        return;
      }
      setFull(false);
      commit(
        next,
        ink,
        moved.map((_, i) => ink.strokes.length + i),
        movedTexts.map((_, i) => texts.length + i),
      );
    },
    /** Gives the selection a new colour. */
    recolorSelection: (color: string) => {
      if (selected === 0) return;
      commit(
        withTexts(
          { ...ink, strokes: ink.strokes.map((s, i) => (chosen.has(i) ? { ...s, c: color } : s)) },
          textsOf(ink).map((t, i) => (chosenTexts.has(i) ? { ...t, c: color } : t)),
        ),
        ink,
        selection,
        textSelection,
      );
    },
    /** Width of the pen or highlighter, or the eraser's radius, in page units. */
    size,
    full,
    canUndo: past.length > 0 || (typing !== null && ink !== typing.before),
    canRedo: future.length > 0 && !typing,
    undo,
    redo,
    addStroke,
    /** Shows a change straight away (while erasing); `remember` adds it to undo afterwards. */
    preview: setInk,
    /** The page as it is now, even before it has redrawn. */
    page: () => latestInk.current,
    remember: (before: Ink) => {
      setPast((p) => [...p.slice(-(HISTORY - 1)), before]);
      setFuture([]);
      setFull(false);
    },
    setPaper: (paper: Paper) => {
      const page = current();
      if (paper !== page.paper) commit({ ...page, paper }, page, selection, textSelection);
    },
    canAddSpace: ink.height + MORE_SPACE <= MAX_PAGE_HEIGHT,
    addSpace: () => {
      const page = current();
      commit({ ...page, height: Math.min(MAX_PAGE_HEIGHT, page.height + MORE_SPACE) }, page);
    },
    /** Takes off empty space at the bottom (never below the writing or a page's normal size). */
    canTrim: ink.height > Math.max(PAGE_HEIGHT, lowestPoint(ink) + 40),
    trim: () => {
      const page = current();
      const height = Math.max(PAGE_HEIGHT, Math.ceil((lowestPoint(page) + 40) / 100) * 100);
      if (height < page.height) commit({ ...page, height }, page);
    },
    clear: async () => {
      const page = current();
      if (!hasInk(page)) return;
      if (await confirm('Clear the page?', 'Everything written on this page will be removed. You can undo this.', 'Clear')) {
        commit(withTexts({ ...page, strokes: [] }, []), page);
      }
    },
  };
}

export type InkEditor = ReturnType<typeof useInkEditor>;

// --- More than one page ----------------------------------------------------------------

/**
 * The pages of a handwritten note (or of one heading's notes). The page being written on lives
 * in the editor; the others wait here. Going to another page starts its own undo history.
 */
export function useInkSheets(editor: InkEditor) {
  const [sheets, setSheets] = useState<Ink[]>(() => [emptyInk()]);
  const [index, setIndex] = useState(0);
  const loadEditor = editor.load;
  /** Every page, with the one being written on as it is now. */
  const all = sheets.map((s, i) => (i === index ? editor.ink : s));

  function show(list: Ink[], at: number) {
    setSheets(list);
    setIndex(at);
    loadEditor(list[at]);
  }

  return {
    all,
    index,
    count: all.length,
    /** Starts with saved pages, on the first one. */
    load: useCallback(
      (list: Ink[]) => {
        const pages = list.length > 0 ? list : [emptyInk()];
        setSheets(pages);
        setIndex(0);
        loadEditor(pages[0]);
      },
      [loadEditor],
    ),
    go: (at: number) => {
      if (at !== index && at >= 0 && at < all.length) show(all, at);
    },
    canAdd: all.length < MAX_SHEETS,
    /** A new blank page (same paper) straight after this one. */
    add: () => {
      if (all.length >= MAX_SHEETS) return;
      const next = [...all.slice(0, index + 1), emptyInk(editor.ink.paper), ...all.slice(index + 1)];
      show(next, index + 1);
    },
    /** Removes this page (after asking, if something is written on it). The last page is only cleared. */
    remove: async () => {
      const page = all[index];
      if (
        hasInk(page) &&
        !(await confirm(`Delete page ${index + 1}?`, 'Everything written on this page will be removed.', 'Delete'))
      ) {
        return;
      }
      if (all.length === 1) return show([emptyInk(page.paper)], 0);
      const next = all.filter((_, i) => i !== index);
      show(next, Math.min(index, next.length - 1));
    },
  };
}

export type InkSheets = ReturnType<typeof useInkSheets>;

// --- Full screen -------------------------------------------------------------------------

/**
 * Full-screen writing: the screen hides its header, titles and other bars so the page and tools
 * fill it. Android's back button leaves full screen first.
 */
export function useFullScreen() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setOn(false);
      return true;
    });
    return () => sub.remove();
  }, [on]);
  return { on, toggle: () => setOn((v) => !v), exit: () => setOn(false) };
}

export type FullScreen = ReturnType<typeof useFullScreen>;

// --- Toolbar ---------------------------------------------------------------------------

function ToolButton({
  icon,
  label,
  selected = false,
  disabled = false,
  onPress,
}: {
  icon: McIcon;
  label: string;
  selected?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      className={`h-11 w-10 items-center justify-center rounded-xl ${
        selected ? 'bg-primary-soft' : 'active:bg-surface'
      } ${disabled ? 'opacity-30' : ''}`}
    >
      <MaterialCommunityIcons name={icon} size={23} color={selected ? colors.primary : colors.ink} />
    </Pressable>
  );
}

/**
 * One of the writing tools. The pen and highlighter show their colour under the icon, as the
 * tip of a real pen would; the chosen tool sits on a soft background.
 */
function ToolChoice({
  icon,
  label,
  selected,
  color,
  onPress,
}: {
  icon: McIcon;
  label: string;
  selected: boolean;
  color?: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      className={`h-12 w-11 items-center justify-center rounded-xl ${selected ? 'bg-primary-soft' : 'active:bg-surface'}`}
    >
      <MaterialCommunityIcons name={icon} size={24} color={selected ? colors.primary : colors.ink} />
      {color ? (
        <View style={{ marginTop: 2, width: 18, height: 4, borderRadius: 2, backgroundColor: color }} />
      ) : (
        <View style={{ marginTop: 2, height: 4 }} />
      )}
    </Pressable>
  );
}

function Swatch({ color, name, selected, onPress }: { color: string; name: string; selected: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={name}
      accessibilityState={{ checked: selected }}
      className="h-11 w-9 items-center justify-center"
    >
      {/* Chosen: a ring in the same colour round it, with a gap, as in drawing apps. */}
      <View
        style={{
          width: 30,
          height: 30,
          borderRadius: 15,
          borderWidth: 2,
          borderColor: selected ? color : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View
          style={{
            width: 22,
            height: 22,
            borderRadius: 11,
            backgroundColor: color,
            borderWidth: 1,
            borderColor: colors.line,
          }}
        />
      </View>
    </Pressable>
  );
}

function Divider() {
  return <View className="mx-1 h-7 w-px bg-line" />;
}

const TOOLS: { tool: InkTool; icon: McIcon; label: string }[] = [
  { tool: 'pen', icon: 'fountain-pen-tip', label: 'Pen' },
  { tool: 'highlighter', icon: 'marker', label: 'Highlighter' },
  { tool: 'eraser', icon: 'eraser', label: 'Eraser' },
  { tool: 'select', icon: 'lasso', label: 'Select' },
  { tool: 'text', icon: 'format-text', label: 'Text' },
  { tool: 'hand', icon: 'hand-back-right-outline', label: 'Scroll the page' },
];

const PAPER_CHOICES: { paper: Paper; icon: McIcon; label: string }[] = [
  { paper: 'lined', icon: 'format-align-justify', label: 'Lined paper' },
  { paper: 'grid', icon: 'grid', label: 'Squared paper' },
  { paper: 'dotted', icon: 'dots-grid', label: 'Dotted paper' },
  { paper: 'plain', icon: 'checkbox-blank-outline', label: 'Plain paper' },
];

/** A width can be wide enough for the tools and their options in one row (a tablet). */
const ONE_ROW = 760;

/**
 * Pen, highlighter, eraser, select, text (where it can be typed) and scroll; colours and sizes
 * for the chosen tool (or what to do with the selection); undo and redo; page options (paper,
 * clearing it, the pen-only setting); zoom; and, when `sheets` is given, the page controls
 * (Page 1 of 2, Add page).
 */
export function InkToolbar({
  editor,
  sheets,
  fullScreen,
}: {
  editor: InkEditor;
  sheets?: InkSheets;
  /** Shows the full-screen button. */
  fullScreen?: FullScreen;
}) {
  const { tool, penOnly } = editor;
  const [width, setWidth] = useState(0);
  const [more, setMore] = useState(false);
  const wide = width >= ONE_ROW;

  const tools = (
    <View className="flex-row items-center">
      {TOOLS.filter((t) => t.tool !== 'text' || editor.canType).map((t) => (
        <ToolChoice
          key={t.tool}
          icon={t.icon}
          label={t.label}
          selected={tool === t.tool}
          color={
            t.tool === 'pen'
              ? editor.penColor
              : t.tool === 'highlighter'
                ? editor.highlighterColor
                : t.tool === 'text'
                  ? editor.textColor
                  : undefined
          }
          onPress={() => editor.setTool(t.tool)}
        />
      ))}
    </View>
  );
  const actions = (
    <View className="flex-row items-center">
      <ToolButton icon="undo-variant" label="Undo" disabled={!editor.canUndo} onPress={editor.undo} />
      <ToolButton icon="redo-variant" label="Redo" disabled={!editor.canRedo} onPress={editor.redo} />
      {PEN_ONLY ? (
        <ToolButton
          icon="hand-back-right-off-outline"
          label={penOnly.on ? 'Pen only is on: fingers scroll and zoom. Turn off' : 'Pen only: let fingers scroll, not write'}
          selected={penOnly.on}
          onPress={() => penOnly.set(!penOnly.on)}
        />
      ) : null}
      <ToolButton icon="dots-horizontal-circle-outline" label="Page options" selected={more} onPress={() => setMore((m) => !m)} />
      {fullScreen ? (
        <ToolButton
          icon={fullScreen.on ? 'fullscreen-exit' : 'fullscreen'}
          label={fullScreen.on ? 'Exit full screen' : 'Full screen'}
          selected={fullScreen.on}
          onPress={fullScreen.toggle}
        />
      ) : null}
    </View>
  );

  return (
    <View
      className="gap-1 rounded-2xl border border-line bg-card px-1.5 py-1"
      style={{ shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 2 }}
      onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
    >
      {wide ? (
        <View className="flex-row items-center">
          {tools}
          <Divider />
          <View className="flex-1">
            <ToolOptions editor={editor} />
          </View>
          <Divider />
          {actions}
        </View>
      ) : (
        <>
          <View className="flex-row flex-wrap items-center justify-between">
            {tools}
            {actions}
          </View>
          <ToolOptions editor={editor} />
        </>
      )}
      {penOnly.justTurnedOn ? (
        <Text className="px-2 pb-1 text-xs font-semibold text-primary" accessibilityLiveRegion="polite">
          Pen found: now only the pen writes, so you can rest your hand on the page. Fingers scroll and pinch to zoom.
        </Text>
      ) : null}
      {more ? <PageOptions editor={editor} /> : null}
      <BottomBar editor={editor} sheets={sheets} />
    </View>
  );
}

/** Colours and sizes for the chosen tool, what to do with the selection, or a hint. */
function ToolOptions({ editor }: { editor: InkEditor }) {
  const colors = useColors();
  const { tool } = editor;
  const texts = textsOf(editor.ink);
  // The colours of what is selected: lines and texts.
  const picked = [
    ...editor.selection.map((i) => editor.ink.strokes[i]?.c),
    ...editor.textSelection.map((i) => texts[i]?.c),
  ].filter((c): c is string => !!c);
  const selecting = tool === 'select';
  const typing = tool === 'text' ? texts[editor.typingIndex] : undefined;
  const swatches =
    tool === 'pen' || tool === 'text' || (selecting && picked.length > 0)
      ? PEN_COLORS
      : tool === 'highlighter'
        ? HIGHLIGHTER_COLORS
        : [];
  // With a selection: its colour, if all of it is one colour.
  const chosen = selecting
    ? picked.length > 0 && picked.every((c) => c === picked[0])
      ? picked[0]
      : ''
    : tool === 'pen'
      ? editor.penColor
      : tool === 'text'
        ? (typing?.c ?? editor.textColor)
        : editor.highlighterColor;
  const pick = selecting
    ? editor.recolorSelection
    : tool === 'pen'
      ? editor.setPenColor
      : tool === 'text'
        ? editor.setTextColor
        : editor.setHighlighterColor;
  const textSize = typing ? TEXT_SIZES.indexOf(typing.s) : editor.textSizeIndex;
  const recentColors = useRecentColors();
  const [picking, setPicking] = useState(false);
  // A colour picked with the custom picker that isn't one of the ready-made ones.
  const custom = swatches.length > 0 && chosen && !swatches.some((s) => s.color === chosen) ? chosen : null;
  const lineColor = tool === 'highlighter' ? editor.highlighterColor : editor.penColor;

  if (tool === 'hand') {
    return (
      <Text className="px-2 py-2 text-xs text-muted">
        Drag to scroll and pinch to zoom. Pick the pen to write again.
      </Text>
    );
  }
  if (selecting && picked.length === 0) {
    return (
      <Text className="px-2 py-2 text-xs text-muted">
        {editor.canType
          ? 'Draw a loop round your writing to select it, or tap a line or some text.'
          : 'Draw a loop round your writing to select it, or tap a line.'}
      </Text>
    );
  }

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <View className="flex-row items-center" accessibilityRole="radiogroup">
        {swatches.map((s) => (
          <Swatch key={s.color} color={s.color} name={s.name} selected={chosen === s.color} onPress={() => pick(s.color)} />
        ))}
        {custom ? <Swatch color={custom} name={`Custom colour ${custom}`} selected onPress={() => setPicking(true)} /> : null}
        {swatches.length > 0 ? (
          <Pressable
            onPress={() => setPicking(true)}
            accessibilityRole="button"
            accessibilityLabel="Pick any colour"
            className="h-11 w-9 items-center justify-center"
          >
            <View
              className="items-center justify-center border border-dashed border-muted"
              style={{ width: 26, height: 26, borderRadius: 13 }}
            >
              <MaterialCommunityIcons name="palette-outline" size={16} color={colors.ink} />
            </View>
          </Pressable>
        ) : null}
        {swatches.length > 0 ? <Divider /> : null}
        {selecting ? (
          <>
            <Text className="px-1.5 text-sm font-semibold text-ink" accessibilityLiveRegion="polite">
              {picked.length} selected
            </Text>
            <ToolButton icon="content-copy" label="Duplicate the selection" onPress={editor.duplicateSelection} />
            <ToolButton icon="delete-outline" label="Delete the selection" onPress={editor.deleteSelection} />
            <ToolButton icon="selection-off" label="Select nothing" onPress={editor.deselect} />
          </>
        ) : tool === 'text' ? (
          <>
            {TEXT_SIZE_NAMES.map((name, index) => {
              const selected = textSize === index;
              return (
                <Pressable
                  key={name}
                  onPress={() => editor.setTextSize(index)}
                  accessibilityRole="radio"
                  accessibilityLabel={`${name} text`}
                  accessibilityState={{ checked: selected }}
                  className={`h-11 w-10 items-center justify-center rounded-xl ${selected ? 'bg-primary-soft' : 'active:bg-surface'}`}
                >
                  <Text
                    allowFontScaling={false}
                    style={{ fontSize: 13 + index * 4, fontWeight: '700', color: selected ? colors.primary : colors.ink }}
                  >
                    A
                  </Text>
                </Pressable>
              );
            })}
            {typing ? null : (
              <Text className="px-2 text-xs text-muted">Tap the page to type, or tap text to change it.</Text>
            )}
          </>
        ) : (
          SIZE_NAMES.map((name, index) => {
            const selected = editor.sizeIndex === index;
            const eraser = tool === 'eraser';
            // Pen and highlighter: a short stroke as thick as the line will be. Eraser: its circle.
            const thickness = tool === 'pen' ? 2 + index * 2 : 4 + index * 3;
            const dot = 8 + index * 5;
            return (
              <Pressable
                key={name}
                onPress={() => editor.setSize(index)}
                accessibilityRole="radio"
                accessibilityLabel={`${name} ${eraser ? 'eraser' : 'line'}`}
                accessibilityState={{ checked: selected }}
                className={`h-11 w-10 items-center justify-center rounded-xl ${selected ? 'bg-primary-soft' : 'active:bg-surface'}`}
              >
                {eraser ? (
                  <View
                    style={{
                      width: dot,
                      height: dot,
                      borderRadius: dot / 2,
                      borderWidth: 1.5,
                      borderColor: selected ? colors.primary : colors.muted,
                    }}
                  />
                ) : (
                  <View
                    style={{
                      width: 22,
                      height: thickness,
                      borderRadius: thickness / 2,
                      backgroundColor: lineColor,
                      opacity: tool === 'highlighter' ? 0.6 : 1,
                    }}
                  />
                )}
              </Pressable>
            );
          })
        )}
        {tool === 'eraser' ? (
          <>
            <Divider />
            <View className="flex-row rounded-full bg-surface p-0.5" accessibilityRole="radiogroup">
              {[
                { whole: false, text: 'Partial', label: 'Erase only the part of a line under the eraser' },
                { whole: true, text: 'Whole line', label: 'Erase whole lines' },
              ].map((mode) => {
                const selected = editor.eraseWhole === mode.whole;
                return (
                  <Pressable
                    key={mode.text}
                    onPress={() => editor.setEraseWhole(mode.whole)}
                    accessibilityRole="radio"
                    accessibilityLabel={mode.label}
                    accessibilityState={{ checked: selected }}
                    className={`h-9 justify-center rounded-full px-3 ${selected ? 'bg-card' : ''}`}
                  >
                    <Text className={`text-xs font-bold ${selected ? 'text-primary' : 'text-muted'}`}>{mode.text}</Text>
                  </Pressable>
                );
              })}
            </View>
          </>
        ) : null}
      </View>
      <ColorPickerModal
        visible={picking}
        title={
          selecting
            ? 'Colour of the selection'
            : tool === 'highlighter'
              ? 'Highlighter colour'
              : tool === 'text'
                ? 'Text colour'
                : 'Pen colour'
        }
        initial={chosen || PEN_COLORS[0].color}
        recent={recentColors.recent}
        onCancel={() => setPicking(false)}
        onPick={(color) => {
          pick(color);
          recentColors.add(color);
          setPicking(false);
        }}
      />
    </ScrollView>
  );
}

/** Paper, clearing the page, and (where a pen can be told from a finger) whether only a pen writes. */
function PageOptions({ editor }: { editor: InkEditor }) {
  const colors = useColors();
  const { penOnly } = editor;
  return (
    <View className="gap-2 border-t border-line px-1 pb-1 pt-2">
      <View className="flex-row flex-wrap items-center gap-1">
        <Text className="px-1 text-xs font-bold uppercase tracking-wider text-muted">Paper</Text>
        {PAPER_CHOICES.map((p) => (
          <ToolButton
            key={p.paper}
            icon={p.icon}
            label={p.label}
            selected={editor.ink.paper === p.paper}
            onPress={() => editor.setPaper(p.paper)}
          />
        ))}
        <View className="flex-1" />
        <Pressable
          onPress={editor.clear}
          disabled={!hasInk(editor.ink)}
          accessibilityRole="button"
          accessibilityLabel="Clear the page"
          accessibilityState={{ disabled: !hasInk(editor.ink) }}
          className={`h-10 flex-row items-center gap-1.5 rounded-full px-3 active:bg-surface ${hasInk(editor.ink) ? '' : 'opacity-30'}`}
        >
          <MaterialCommunityIcons name="delete-outline" size={20} color={colors.alert} />
          <Text className="text-sm font-semibold text-alert">Clear page</Text>
        </Pressable>
      </View>
      <View className="flex-row items-center gap-3 px-2">
        <MaterialCommunityIcons name="vector-line" size={22} color={colors.muted} />
        <Text className="flex-1 text-xs text-muted">
          Tip: hold the pen still at the end of a line to make it straight, then move it to place the end.
        </Text>
      </View>
      {PEN_ONLY ? (
        <Pressable
          onPress={() => penOnly.set(!penOnly.on)}
          accessibilityRole="switch"
          accessibilityLabel="Only the pen writes"
          accessibilityState={{ checked: penOnly.on }}
          className="flex-row items-center gap-3 rounded-xl px-2 py-2 active:bg-surface"
        >
          <MaterialCommunityIcons name="draw-pen" size={22} color={penOnly.on ? colors.primary : colors.muted} />
          <View className="flex-1">
            <Text className="text-sm font-semibold text-ink">Only the pen writes</Text>
            <Text className="text-xs text-muted">
              Rest your hand on the page while you write. Fingers scroll, pinch to zoom, two-finger tap undoes and
              three-finger tap redoes.
            </Text>
          </View>
          <View
            className={`h-7 w-12 justify-center rounded-full px-0.5 ${penOnly.on ? 'bg-primary' : 'bg-line'}`}
            style={{ alignItems: penOnly.on ? 'flex-end' : 'flex-start' }}
          >
            <View className="h-6 w-6 rounded-full bg-white" />
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Zoom, and the page controls: "‹ Page 2 of 3 ›", Delete page, Add page. */
function BottomBar({ editor, sheets }: { editor: InkEditor; sheets?: InkSheets }) {
  const colors = useColors();
  const { zoom, setZoom } = editor;
  const percent = `${Math.round(zoom * 100)}%`;
  return (
    <View className="flex-row flex-wrap items-center border-t border-line pt-1">
      <ToolButton icon="magnify-minus-outline" label="Zoom out" disabled={zoom <= MIN_ZOOM} onPress={() => setZoom(zoom / ZOOM_STEP)} />
      <Pressable
        onPress={() => setZoom(MIN_ZOOM)}
        accessibilityRole="button"
        accessibilityLabel={`Zoom ${percent}. Fit the page`}
        className="h-10 min-w-14 items-center justify-center rounded-xl active:bg-surface"
      >
        <Text className="text-sm font-semibold text-ink" accessibilityLiveRegion="polite">
          {percent}
        </Text>
      </Pressable>
      <ToolButton icon="magnify-plus-outline" label="Zoom in" disabled={zoom >= MAX_ZOOM} onPress={() => setZoom(zoom * ZOOM_STEP)} />
      <View className="flex-1" />
      {sheets ? (
        <View className="flex-row items-center gap-1">
          <Pressable
            onPress={() => sheets.go(sheets.index - 1)}
            disabled={sheets.index === 0}
            accessibilityRole="button"
            accessibilityLabel="Previous page"
            accessibilityState={{ disabled: sheets.index === 0 }}
            className={`h-10 w-9 items-center justify-center rounded-full active:bg-surface ${sheets.index === 0 ? 'opacity-30' : ''}`}
          >
            <MaterialCommunityIcons name="chevron-left" size={24} color={colors.ink} />
          </Pressable>
          <Text className="min-w-20 text-center text-sm font-semibold text-ink" accessibilityLiveRegion="polite">
            Page {sheets.index + 1} of {sheets.count}
          </Text>
          <Pressable
            onPress={() => sheets.go(sheets.index + 1)}
            disabled={sheets.index >= sheets.count - 1}
            accessibilityRole="button"
            accessibilityLabel="Next page"
            accessibilityState={{ disabled: sheets.index >= sheets.count - 1 }}
            className={`h-10 w-9 items-center justify-center rounded-full active:bg-surface ${
              sheets.index >= sheets.count - 1 ? 'opacity-30' : ''
            }`}
          >
            <MaterialCommunityIcons name="chevron-right" size={24} color={colors.ink} />
          </Pressable>
          {sheets.count > 1 ? (
            <ToolButton icon="file-remove-outline" label="Delete page" onPress={() => void sheets.remove()} />
          ) : null}
          {sheets.canAdd ? (
            <Pressable
              onPress={sheets.add}
              accessibilityRole="button"
              accessibilityLabel="Add page"
              className="h-10 flex-row items-center gap-1.5 rounded-full bg-primary px-3.5 active:opacity-80"
            >
              <MaterialCommunityIcons name="file-plus-outline" size={20} color={colors.white} />
              <Text className="text-sm font-bold text-white">Add page</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

// --- The page you write on -------------------------------------------------------------

/** A line drawn with rounded views: one short bar per step between points. Screen units. */
function ViewStroke({ points, width, color, scale }: { points: number[]; width: number; color: string; scale: number }) {
  const w = Math.max(1, width * scale);
  const bars: ViewStyle[] = [];
  if (points.length === 2) {
    bars.push({ left: points[0] * scale - w / 2, top: points[1] * scale - w / 2, width: w });
  }
  for (let i = 0; i + 3 < points.length; i += 2) {
    const x1 = points[i] * scale;
    const y1 = points[i + 1] * scale;
    const x2 = points[i + 2] * scale;
    const y2 = points[i + 3] * scale;
    const length = Math.hypot(x2 - x1, y2 - y1);
    bars.push({
      left: (x1 + x2) / 2 - (length + w) / 2,
      top: (y1 + y2) / 2 - w / 2,
      width: length + w,
      transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }],
    });
  }
  return (
    <>
      {bars.map((bar, i) => (
        <View
          key={i}
          style={[{ position: 'absolute', height: w, borderRadius: w / 2, backgroundColor: color }, bar]}
        />
      ))}
    </>
  );
}

/** The selected lines as a picture drawn from the top-left corner, and where it goes (page units). */
type SelectionLayer = { uri: string; x: number; y: number; strokes: Stroke[] };
/** Room round the selection's picture for the width of its lines (page units). */
const LAYER_MARGIN = 60;

/** Adds a point to a line, skipping ones too close to the last to matter. */
function addPoint(points: number[], x: number, y: number): number[] {
  const lx = points[points.length - 2];
  const ly = points[points.length - 1];
  return Math.hypot(x - lx, y - ly) < MIN_STEP ? points : [...points, x, y];
}

/** A pinch in progress, in screen pixels: where and how far apart the fingers started. */
type Pinch = {
  distance: number;
  midX: number;
  midY: number;
  /** The spot on the page between the fingers. */
  focusX: number;
  focusY: number;
  /** How much bigger the page is now than when they started, and how far they have moved. */
  ratio: number;
  dx: number;
  dy: number;
};

type Fingers = { distance: number; midX: number; midY: number };

/** The distance between the first two fingers and the point midway, or null with fewer. */
function twoFingers(e: GestureResponderEvent): Fingers | null {
  const [a, b] = e.nativeEvent.touches ?? [];
  if (!a || !b) return null;
  return fingersBetween(a.pageX, a.pageY, b.pageX, b.pageY);
}

function fingersBetween(ax: number, ay: number, bx: number, by: number): Fingers {
  return { distance: Math.max(1, Math.hypot(ax - bx, ay - by)), midX: (ax + bx) / 2, midY: (ay + by) / 2 };
}

/** The line being drawn: points in page units, and the pen's pressure (1–100) when it has one. */
type LiveLine = { p: number[]; f: number[] | null; straight: boolean };

/** Stops the browser scrolling, zooming, selecting text or showing a magnifier on the page. */
const WEB_PAGE_STYLE = (WEB
  ? { touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', cursor: 'crosshair' }
  : {}) as unknown as ViewStyle;
const WEB_HAND_STYLE = (WEB ? { cursor: 'grab' } : {}) as unknown as ViewStyle;

/** A touch this big (CSS pixels across) is a palm or the side of a hand, not a fingertip. */
const PALM_SIZE = 45;

/** A finger on the page that scrolls and zooms (web). */
type WebFinger = { x: number; y: number; startX: number; startY: number };

export type InkCanvasProps = { editor: InkEditor; pageScroll?: PageScroll };

// Android's page drawn with Skia (skia-ink-canvas.android.tsx), in builds that have Skia; null
// elsewhere. Loaded only then: an update can reach an older build without Skia, where loading it
// would fail.
const SkiaPage: ComponentType<InkCanvasProps> | null = SKIA_INK
  ? // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('./skia-ink-canvas') as typeof import('./skia-ink-canvas')).SkiaInkCanvas
  : null;

/**
 * The paper page to write on. In Android builds with Skia it is drawn with Skia: the line follows
 * the pen as it moves, the pen's pressure shapes it, a palm resting on the page doesn't write, and
 * text can be typed on it. Elsewhere it is the picture page below.
 */
export function InkCanvas(props: InkCanvasProps) {
  return SkiaPage ? <SkiaPage {...props} /> : <PictureInkCanvas {...props} />;
}

/**
 * The paper page. Write with a finger, a digital pen or a mouse. When the hand tool is
 * picked, touches scroll instead. With the select tool, a loop drawn round some writing (or a
 * tap on a line) selects it; drag inside the box to move it. Pinch with two fingers to zoom
 * (Ctrl + scroll with a mouse) and move around.
 */
function PictureInkCanvas({ editor, pageScroll }: InkCanvasProps) {
  const colors = useColors();
  const { ink, tool, selection, zoom, setZoom } = editor;
  const [width, setWidth] = useState(0);
  const scale = width / PAGE_WIDTH;
  // The line being drawn now. It lives in a ref so pen moves don't re-render the page; on the
  // web it is drawn straight into an SVG path, elsewhere `live` is set to show it with views.
  const liveLine = useRef<LiveLine | null>(null);
  const [live, setLive] = useState<number[] | null>(null);
  const livePen = useRef<SVGPathElement | null>(null);
  const liveHighlight = useRef<SVGPathElement | null>(null);
  const cursor = useRef<SVGCircleElement | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // While erasing: the page as it was when the eraser went down, as it is now, and where the eraser last was.
  const erasing = useRef<{ before: Ink; now: Ink; x: number; y: number } | null>(null);
  // The loop being drawn round writing to select it (page units).
  const [lasso, setLasso] = useState<number[] | null>(null);
  // Moving the selection: where the drag started, and how far it has gone (page units).
  const dragFrom = useRef<readonly [number, number] | null>(null);
  const [offset, setOffset] = useState<[number, number]>([0, 0]);

  // The selected lines are drawn as a picture of their own on top (the page's picture leaves
  // them out), so they move smoothly. That picture is drawn from the top-left corner and moved
  // into place, so moving the lines doesn't change it: nothing has to load after a move.
  const ready = width > 0;
  const { base, uri, layer, selected } = useMemo(() => {
    const chosen = new Set(selection);
    const picked = ink.strokes.filter((_, i) => chosen.has(i));
    const rest = picked.length > 0 ? { ...ink, strokes: ink.strokes.filter((_, i) => !chosen.has(i)) } : ink;
    const b = strokesBounds(picked);
    let selectionLayer: SelectionLayer | null = null;
    if (ready && b) {
      // Room round the lines for their width (at most 100), so nothing is cut off.
      const x = b.left - LAYER_MARGIN;
      const y = b.top - LAYER_MARGIN;
      const shifted = moveStrokes({ ...ink, strokes: picked }, picked.map((_, i) => i), -x, -y);
      selectionLayer = { uri: inkDataUri(shifted, { paper: false }), x, y, strokes: picked };
    }
    return { base: rest, selected: picked, uri: ready ? inkDataUri(rest) : null, layer: selectionLayer };
  }, [ink, selection, ready]);
  const bounds = strokesBounds(selected);
  const pad = Math.max(0, ...selected.map((s) => s.w / 2)) + 14;
  const count = base.strokes.length;

  // How many lines the picture showed when it last finished loading, and whether nothing was
  // selected then; newer lines are drawn on top until the picture catches up.
  const [shown, setShown] = useState({ count: 0, plain: true });

  // After selecting nothing, the page's picture still leaves out the lines that were selected
  // until its new picture has loaded; until then, keep showing them on top.
  const [lastLayer, setLastLayer] = useState<SelectionLayer | null>(null);
  if (layer && lastLayer !== layer) setLastLayer(layer);
  const shownLayer =
    layer ??
    (lastLayer && !shown.plain && lastLayer.strokes.every((s) => ink.strokes.includes(s)) ? lastLayer : null);

  // Zooming. The page is made wider than its frame and scrolled sideways inside it; up and
  // down, the screen scrolls. While pinching it is only stretched, and redrawn at the end.
  const [frame, setFrame] = useState(0);
  const [preview, setPreview] = useState<Pinch | null>(null);
  const across = useRef<ComponentRef<typeof ScrollView>>(null);
  const acrossX = useRef(0);
  const frameView = useRef<ComponentRef<typeof View>>(null);
  const pageView = useRef<ComponentRef<typeof View>>(null);
  const pinch = useRef<Pinch | null>(null);
  // Where the page's top-left corner is on screen, and how far the finger has gone from where it began.
  const corner = useRef({ x: 0, y: 0 });
  const began = useRef({ x: 0, y: 0 });
  const travel = useRef(0);
  // Fingers left over after a pinch (or a palm) draw nothing until all are lifted.
  const ignoring = useRef(false);
  const shownZoom = useRef(zoom);
  const pinchScroll = useRef<{ dx: number; dy: number } | null>(null);

  function scrollPage(dx: number, dy: number) {
    const node = scrollableNode(across.current);
    if (node) {
      node.scrollLeft += dx;
      acrossX.current = node.scrollLeft;
    } else {
      across.current?.scrollTo({ x: Math.max(0, acrossX.current + dx), animated: false });
    }
    pageScroll?.scrollBy(dy);
  }

  /** After the page has changed size: keeps the spot being zoomed where it was. */
  function keepPlace() {
    if (zoom === shownZoom.current) return;
    const ratio = zoom / shownZoom.current;
    shownZoom.current = zoom;
    // Zoomed with the buttons or the mouse: keep the middle of the frame and the top in place.
    const by = pinchScroll.current ?? {
      dx: (acrossX.current + frame / 2) * (ratio - 1),
      dy: (pageScroll?.offset() ?? 0) * (ratio - 1),
    };
    pinchScroll.current = null;
    requestAnimationFrame(() => scrollPage(by.dx, by.dy));
  }

  /** Drops what the first finger had started: it turned out to be half of a pinch. */
  function cancelTouch() {
    if (erasing.current) editor.preview(erasing.current.before);
    erasing.current = null;
    dragFrom.current = null;
    liveLine.current = null;
    stopHold();
    drawLive();
    setLasso(null);
    setOffset([0, 0]);
  }

  function beginPinch(fingers: Fingers) {
    pinch.current = {
      ...fingers,
      focusX: fingers.midX - corner.current.x,
      focusY: fingers.midY - corner.current.y,
      ratio: 1,
      dx: 0,
      dy: 0,
    };
  }

  function movePinch(fingers: Fingers) {
    const from = pinch.current;
    if (!from) return;
    const next = {
      ...from,
      ratio: clampZoom((zoom * fingers.distance) / from.distance) / zoom,
      dx: fingers.midX - from.midX,
      dy: fingers.midY - from.midY,
    };
    pinch.current = next;
    setPreview(next);
  }

  function endPinch() {
    const done = pinch.current;
    if (!done) return;
    pinch.current = null;
    setPreview(null);
    const next = clampZoom(zoom * done.ratio);
    const ratio = next / zoom;
    const by = { dx: done.focusX * (ratio - 1) - done.dx, dy: done.focusY * (ratio - 1) - done.dy };
    // Two fingers moved without spreading: just scroll.
    if (next === zoom) return scrollPage(by.dx, by.dy);
    pinchScroll.current = by;
    setZoom(next);
  }

  const drawing = tool !== 'hand';

  // --- Drawing, in page units (both the web and the app's own touch handling use these) ---

  /** Shows the line being drawn as it is now. */
  function drawLive() {
    const line = liveLine.current;
    if (!WEB) {
      setLive(line ? line.p : null);
      return;
    }
    const highlighter = tool === 'highlighter';
    livePen.current?.setAttribute('d', line && !highlighter ? livePenPath(line.p, line.f ?? undefined, editor.size) : '');
    liveHighlight.current?.setAttribute('d', line && highlighter ? strokePath(line.p) : '');
  }

  function stopHold() {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  }

  /** Straightens the line if the pen stays still for a moment and it is nearly straight already. */
  function armHold() {
    stopHold();
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      const line = liveLine.current;
      if (!line || line.straight) return;
      const p = straightened(line.p);
      if (!p) return;
      liveLine.current = { p, f: line.f ? [line.f[0], line.f[line.f.length - 1]] : null, straight: true };
      drawLive();
    }, HOLD_TO_STRAIGHTEN);
  }
  useEffect(() => stopHold, []);

  /** Rubs out along the way from where the eraser was to (x, y), so a quick swipe misses nothing. */
  function eraseTo(x: number, y: number) {
    const e = erasing.current;
    if (!e) return;
    const step = Math.max(2, editor.size / 2);
    const steps = Math.max(1, Math.ceil(Math.hypot(x - e.x, y - e.y) / step));
    let now = e.now;
    for (let i = 1; i <= steps; i++) {
      now = eraseAt(now, e.x + ((x - e.x) * i) / steps, e.y + ((y - e.y) * i) / steps, editor.size, editor.eraseWhole);
    }
    e.x = x;
    e.y = y;
    if (now !== e.now) {
      e.now = now;
      editor.preview(now);
    }
  }

  const insideSelection = (x: number, y: number) =>
    !!bounds && x >= bounds.left - pad && x <= bounds.right + pad && y >= bounds.top - pad && y <= bounds.bottom + pad;

  function beginAt(x: number, y: number, pressure: number | null) {
    if (tool === 'eraser') {
      erasing.current = { before: ink, now: ink, x, y };
      eraseTo(x, y);
    } else if (tool === 'select') {
      if (insideSelection(x, y)) {
        dragFrom.current = [x, y];
        setOffset([0, 0]);
      } else {
        // The old selection stays until the new loop is finished.
        setLasso([x, y]);
      }
    } else {
      liveLine.current = { p: [x, y], f: pressure === null ? null : [pressure], straight: false };
      drawLive();
      armHold();
    }
  }

  /** The pen moved to (x, y). `draw` = false leaves showing it until a batch of moves is done. */
  function moveTo(x: number, y: number, pressure: number | null, draw = true) {
    if (tool === 'eraser') return eraseTo(x, y);
    if (tool === 'select') {
      const from = dragFrom.current;
      if (from && bounds) setOffset(clampMove(bounds, x - from[0], y - from[1], ink.height));
      else setLasso((points) => (points ? addPoint(points, x, y) : points));
      return;
    }
    const line = liveLine.current;
    if (!line) return;
    if (line.straight) {
      // A straightened line: the pen moves its far end.
      line.p = [line.p[0], line.p[1], x, y];
      if (line.f) line.f = [line.f[0], pressure ?? line.f[1]];
    } else {
      const next = addPoint(line.p, x, y);
      if (next === line.p) return;
      line.p = next;
      if (line.f) line.f = [...line.f, pressure ?? line.f[line.f.length - 1]];
      armHold();
    }
    if (draw) drawLive();
  }

  function finishLine() {
    if (tool === 'eraser') {
      const e = erasing.current;
      erasing.current = null;
      if (e && e.now !== e.before) editor.remember(e.before);
      return;
    }
    if (tool === 'select') {
      if (dragFrom.current) {
        dragFrom.current = null;
        if (offset[0] !== 0 || offset[1] !== 0) editor.moveSelection(offset[0], offset[1]);
        setOffset([0, 0]);
        return;
      }
      if (!lasso) return;
      const b = strokesBounds([{ c: '', w: 0, p: lasso }]);
      // A tap (or a very small loop) picks the line under the finger.
      if (!b || Math.max(b.right - b.left, b.bottom - b.top) < 16) {
        const hit = strokeAt(ink, lasso[0], lasso[1], 16);
        editor.select(hit >= 0 ? [hit] : []);
      } else {
        editor.select(strokesInLasso(ink, lasso));
      }
      setLasso(null);
      return;
    }
    const line = liveLine.current;
    liveLine.current = null;
    stopHold();
    drawLive();
    if (!line) return;
    const highlighter = tool === 'highlighter';
    editor.addStroke({
      c: highlighter ? editor.highlighterColor : editor.penColor,
      w: editor.size,
      ...(highlighter ? { h: 1 as const } : {}),
      p: line.p,
      ...(line.f && !highlighter ? { f: line.f } : {}),
    });
  }

  // --- The app's own touch handling (phones and tablets running the app) ---

  const pointOf = (e: GestureResponderEvent) => {
    const x = Math.round(Math.min(PAGE_WIDTH, Math.max(0, e.nativeEvent.locationX / scale)));
    const y = Math.round(Math.min(ink.height, Math.max(0, e.nativeEvent.locationY / scale)));
    return [x, y] as const;
  };

  function start(e: GestureResponderEvent) {
    if (scale <= 0) return;
    const { pageX = 0, pageY = 0, locationX, locationY } = e.nativeEvent;
    corner.current = { x: pageX - locationX, y: pageY - locationY };
    began.current = { x: pageX, y: pageY };
    travel.current = 0;
    ignoring.current = false;
    const fingers = twoFingers(e);
    if (fingers) return beginPinch(fingers);
    if (!drawing) return;
    beginAt(...pointOf(e), null);
  }

  function move(e: GestureResponderEvent) {
    if (scale <= 0) return;
    const fingers = twoFingers(e);
    if (pinch.current) {
      if (fingers) return movePinch(fingers);
      // One finger lifted: the pinch is over, and the other one doesn't write.
      ignoring.current = true;
      return endPinch();
    }
    if (ignoring.current) return;
    if (fingers) {
      if (travel.current < PINCH_SLOP) {
        cancelTouch();
        return beginPinch(fingers);
      }
      // A palm (or a late second finger) ends the line rather than drawing a jump between them.
      finishLine();
      ignoring.current = true;
      return;
    }
    if (!drawing) return;
    const { pageX = 0, pageY = 0 } = e.nativeEvent;
    travel.current = Math.max(travel.current, Math.hypot(pageX - began.current.x, pageY - began.current.y));
    moveTo(...pointOf(e), null);
  }

  function finish() {
    if (pinch.current) return endPinch();
    if (ignoring.current) {
      ignoring.current = false;
      return;
    }
    finishLine();
  }

  // --- The web: pointer events, which tell a pen from a finger ---

  // The pointer writing now (pen, mouse, or a finger when fingers write), and where it is on screen.
  const writer = useRef<{ id: number; type: string; x: number; y: number } | null>(null);
  // Fingers scrolling or pinching, and touches taken for a palm (ignored until lifted).
  const fingers = useRef(new Map<number, WebFinger>());
  const palms = useRef(new Set<number>());
  const penLifted = useRef(0);
  // The fingers now on the page: when they came down, the most there were, and whether they moved.
  const fingerTap = useRef<{ at: number; most: number; moved: boolean; scrolled: boolean } | null>(null);
  // After a pinch, the finger still down doesn't scroll.
  const fingersDone = useRef(false);
  // Scrolling speed (px per ms) for a flick, and the frame of the glide after it.
  const velocity = useRef({ x: 0, y: 0, t: 0 });
  const glide = useRef<number | null>(null);

  const pressureOf = (e: PointerEvent) =>
    e.pointerType === 'pen' && e.pressure > 0 ? Math.min(100, Math.max(1, Math.round(e.pressure * 100))) : null;

  function pagePoint(e: PointerEvent, node: HTMLElement) {
    const r = node.getBoundingClientRect();
    const k = r.width > 0 ? PAGE_WIDTH / r.width : 1;
    const x = Math.round(Math.min(PAGE_WIDTH, Math.max(0, (e.clientX - r.left) * k)));
    const y = Math.round(Math.min(ink.height, Math.max(0, (e.clientY - r.top) * k)));
    return [x, y] as const;
  }

  /** The eraser's circle, or a dot where a hovering pen would write. Hidden with `at` null. */
  function showCursor(at: readonly [number, number] | null, hovering: boolean) {
    const c = cursor.current;
    if (!c) return;
    const kind = tool === 'eraser' ? 'eraser' : hovering && (tool === 'pen' || tool === 'highlighter') ? 'tip' : null;
    if (!at || !kind) {
      c.setAttribute('visibility', 'hidden');
      return;
    }
    c.setAttribute('visibility', 'visible');
    c.setAttribute('cx', String(at[0]));
    c.setAttribute('cy', String(at[1]));
    c.setAttribute('r', String(kind === 'eraser' ? editor.size : Math.max(1.5, editor.size / 2)));
    c.setAttribute('fill', kind === 'eraser' ? 'rgba(255,255,255,0.5)' : tool === 'highlighter' ? editor.highlighterColor : editor.penColor);
    c.setAttribute('fill-opacity', kind === 'tip' && tool === 'highlighter' ? String(HIGHLIGHTER_OPACITY) : '1');
    c.setAttribute('stroke', kind === 'eraser' ? colors.muted : 'none');
  }

  function stopGlide() {
    if (glide.current !== null) cancelAnimationFrame(glide.current);
    glide.current = null;
  }

  /** After a flick, the page keeps scrolling and slows down. */
  function startGlide() {
    let { x: vx, y: vy } = velocity.current;
    if (Math.hypot(vx, vy) < 0.3) return;
    let last = performance.now();
    const frameStep = (now: number) => {
      const dt = Math.min(32, now - last);
      last = now;
      scrollPage(-vx * dt, -vy * dt);
      const decay = Math.pow(0.95, dt / 16);
      vx *= decay;
      vy *= decay;
      glide.current = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(frameStep) : null;
    };
    glide.current = requestAnimationFrame(frameStep);
  }

  function twoWebFingers(): Fingers | null {
    const [a, b] = [...fingers.current.values()];
    return a && b ? fingersBetween(a.x, a.y, b.x, b.y) : null;
  }

  function addFinger(e: PointerEvent, node: HTMLElement) {
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY });
    const n = fingers.current.size;
    if (n === 1) {
      fingerTap.current = { at: performance.now(), most: 1, moved: false, scrolled: false };
      fingersDone.current = false;
      velocity.current = { x: 0, y: 0, t: performance.now() };
    } else if (fingerTap.current) {
      fingerTap.current.most = Math.max(fingerTap.current.most, n);
    }
    if (n === 2) {
      const r = node.getBoundingClientRect();
      corner.current = { x: r.left, y: r.top };
      const two = twoWebFingers();
      if (two) beginPinch(two);
    }
  }

  function moveFinger(e: PointerEvent) {
    const f = fingers.current.get(e.pointerId);
    if (!f) return;
    const dx = e.clientX - f.x;
    const dy = e.clientY - f.y;
    f.x = e.clientX;
    f.y = e.clientY;
    const tap = fingerTap.current;
    if (tap && Math.hypot(f.x - f.startX, f.y - f.startY) > FINGER_SLOP) tap.moved = true;
    if (pinch.current) {
      const two = twoWebFingers();
      if (two) movePinch(two);
      return;
    }
    if (fingers.current.size !== 1 || fingersDone.current || !tap?.moved) return;
    tap.scrolled = true;
    scrollPage(-dx, -dy);
    const now = performance.now();
    const dt = Math.max(1, now - velocity.current.t);
    velocity.current = { x: 0.8 * (dx / dt) + 0.2 * velocity.current.x, y: 0.8 * (dy / dt) + 0.2 * velocity.current.y, t: now };
  }

  function removeFinger(e: PointerEvent) {
    fingers.current.delete(e.pointerId);
    if (pinch.current && fingers.current.size < 2) {
      endPinch();
      fingersDone.current = true;
    }
    if (fingers.current.size > 0) return;
    const tap = fingerTap.current;
    fingerTap.current = null;
    fingersDone.current = false;
    if (!tap) return;
    if (!tap.moved && performance.now() - tap.at < TAP_TIME) {
      if (tap.most === 2) editor.undo();
      else if (tap.most === 3) editor.redo();
      return;
    }
    // Still moving when lifted: glide on.
    if (tap.scrolled && tap.most === 1 && performance.now() - velocity.current.t < 60) startGlide();
  }

  /** The pen came down while fingers were scrolling: they stop, and are ignored until lifted. */
  function dropFingers() {
    if (pinch.current) endPinch();
    for (const id of fingers.current.keys()) palms.current.add(id);
    fingers.current.clear();
    fingerTap.current = null;
  }

  function webDown(e: PointerEvent, node: HTMLElement) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    stopGlide();
    const touch = e.pointerType === 'touch';
    const pen = e.pointerType === 'pen';
    if (pen) editor.penOnly.sawPen();
    // A pen in use (now or just now) makes every touch a hand; with pen-only on, fingers scroll.
    const penOnly = editor.penOnly.on || pen;
    if (touch) {
      const palm = e.width > PALM_SIZE || e.height > PALM_SIZE;
      const penWriting = writer.current?.type === 'pen';
      const justLifted = penOnly && performance.now() - penLifted.current < AFTER_PEN;
      if (palm || penWriting || justLifted) {
        palms.current.add(e.pointerId);
        return;
      }
    }
    try {
      node.setPointerCapture(e.pointerId);
    } catch {
      // Capturing only keeps the moves coming when the pen leaves the page.
    }
    if (!drawing || (touch && (penOnly || fingers.current.size > 0))) return addFinger(e, node);
    if (touch && writer.current) {
      // A second finger while a finger writes: soon after the first, it is a pinch; later, a palm.
      const first = writer.current;
      writer.current = null;
      if (travel.current < PINCH_SLOP) {
        cancelTouch();
        fingers.current.set(first.id, { x: first.x, y: first.y, startX: first.x, startY: first.y });
        fingerTap.current = { at: performance.now(), most: 1, moved: false, scrolled: false };
        addFinger(e, node);
      } else {
        finishLine();
        palms.current.add(first.id);
        palms.current.add(e.pointerId);
      }
      return;
    }
    if (writer.current) return;
    if (fingers.current.size > 0) dropFingers();
    writer.current = { id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY };
    began.current = { x: e.clientX, y: e.clientY };
    travel.current = 0;
    const at = pagePoint(e, node);
    showCursor(at, false);
    beginAt(...at, pressureOf(e));
  }

  function webMove(e: PointerEvent, node: HTMLElement) {
    if (palms.current.has(e.pointerId)) return;
    if (fingers.current.has(e.pointerId)) return moveFinger(e);
    const w = writer.current;
    if (w && w.id === e.pointerId) {
      w.x = e.clientX;
      w.y = e.clientY;
      travel.current = Math.max(travel.current, Math.hypot(e.clientX - began.current.x, e.clientY - began.current.y));
      // A pen reports more often than the screen redraws; the in-between points make smoother lines.
      const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const each of coalesced.length > 0 ? coalesced : [e]) moveTo(...pagePoint(each, node), pressureOf(each), false);
      drawLive();
      showCursor(pagePoint(e, node), false);
      return;
    }
    // A pen hovering over the page (or a mouse): show where it would write.
    if (e.pointerType !== 'touch' && e.buttons === 0) showCursor(pagePoint(e, node), true);
  }

  function webUp(e: PointerEvent) {
    if (palms.current.delete(e.pointerId)) return;
    if (fingers.current.has(e.pointerId)) return removeFinger(e);
    const w = writer.current;
    if (!w || w.id !== e.pointerId) return;
    writer.current = null;
    if (w.type === 'pen') penLifted.current = performance.now();
    if (w.type === 'touch' || tool !== 'eraser') showCursor(null, false);
    finishLine();
  }

  // The listeners are added once; they call the newest handlers, which see the newest page.
  const handlers = useRef({ webDown, webMove, webUp, showCursor, scrollPage, fingersScroll: editor.fingersScroll });
  handlers.current = { webDown, webMove, webUp, showCursor, scrollPage, fingersScroll: editor.fingersScroll };

  useEffect(() => {
    if (!WEB) return;
    const node = pageView.current as unknown as HTMLElement | null;
    if (!node?.addEventListener) return;
    const down = (e: PointerEvent) => handlers.current.webDown(e, node);
    const moved = (e: PointerEvent) => handlers.current.webMove(e, node);
    const up = (e: PointerEvent) => handlers.current.webUp(e);
    const leave = (e: PointerEvent) => {
      if (e.buttons === 0) handlers.current.showCursor(null, false);
    };
    // Safari can still start scrolling, zooming or selecting from touches; the page handles them.
    const stop = (e: Event) => {
      if (e.cancelable) e.preventDefault();
    };
    node.addEventListener('pointerdown', down);
    node.addEventListener('pointermove', moved);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
    node.addEventListener('pointerleave', leave);
    node.addEventListener('touchstart', stop, { passive: false });
    node.addEventListener('touchmove', stop, { passive: false });
    node.addEventListener('contextmenu', stop);
    return () => {
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('pointermove', moved);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', up);
      node.removeEventListener('pointerleave', leave);
      node.removeEventListener('touchstart', stop);
      node.removeEventListener('touchmove', stop);
      node.removeEventListener('contextmenu', stop);
    };
  }, []);

  useEffect(() => {
    if (!WEB) return;
    const node = frameView.current as unknown as HTMLElement | null;
    if (!node?.addEventListener) return;
    const wheel = (e: WheelEvent) => {
      // A pinch on a laptop's touchpad arrives as Ctrl + scroll.
      if (e.ctrlKey) {
        e.preventDefault();
        setZoom((now) => now * Math.exp(-e.deltaY / 200));
        return;
      }
      // While writing, the screen doesn't scroll by itself; a mouse wheel or touchpad still does.
      if (!handlers.current.fingersScroll) {
        e.preventDefault();
        handlers.current.scrollPage(e.deltaX, e.deltaY);
      }
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [setZoom]);

  useEffect(() => stopGlide, []);

  // A new tool: the eraser's circle (or the pen's dot) from the last one goes.
  useEffect(() => {
    cursor.current?.setAttribute('visibility', 'hidden');
  }, [tool]);

  const liveColor = tool === 'highlighter' ? editor.highlighterColor : editor.penColor;
  // Lines saved but not in the picture yet (it is still loading).
  const waiting = selection.length === 0 && shown.plain ? base.strokes.slice(Math.min(shown.count, count)) : [];
  const total = ink.strokes.length;

  return (
    <View className="gap-2">
      <View ref={frameView} onLayout={(e: LayoutChangeEvent) => setFrame(e.nativeEvent.layout.width)}>
        <ScrollView
          ref={across}
          horizontal
          // While writing, touches on the page draw instead of scrolling; the hand tool scrolls.
          // On the web the page scrolls itself.
          scrollEnabled={!WEB && !drawing && !preview}
          onScroll={(e) => (acrossX.current = e.nativeEvent.contentOffset.x)}
          scrollEventThrottle={16}
          contentContainerStyle={{ flexGrow: 1 }}
        >
          <View
            ref={pageView}
            onLayout={(e: LayoutChangeEvent) => {
              setWidth(e.nativeEvent.layout.width);
              keepPlace();
            }}
            accessibilityLabel={`Handwriting page. ${total === 0 ? 'Nothing written yet.' : `${total} lines written.`}${
              selection.length > 0 ? ` ${selection.length} selected.` : ''
            }`}
            // On the web, pointer events (above) do all of this.
            onStartShouldSetResponder={(e) => !WEB && (drawing || !!twoFingers(e))}
            onMoveShouldSetResponder={(e) => !WEB && (drawing || !!twoFingers(e))}
            onResponderTerminationRequest={() => false}
            onResponderGrant={start}
            onResponderMove={move}
            onResponderRelease={finish}
            onResponderTerminate={finish}
            className="overflow-hidden rounded-xl border border-line"
            style={[
              { width: frame > 0 ? frame * zoom : '100%', height: ink.height * scale || 300 },
              WEB_PAGE_STYLE,
              drawing ? null : WEB_HAND_STYLE,
              preview
                ? {
                    transformOrigin: `${preview.focusX}px ${preview.focusY}px`,
                    transform: [{ translateX: preview.dx }, { translateY: preview.dy }, { scale: preview.ratio }],
                  }
                : null,
            ]}
          >
            {/* Nothing inside takes touches, so positions are always measured from the page itself. */}
            <View pointerEvents="none" style={{ position: 'absolute', inset: 0 }}>
              {uri ? (
                <Image
                  source={{ uri }}
                  style={{ width: '100%', height: '100%' }}
                  contentFit="fill"
                  transition={0}
                  accessible={false}
                  onLoad={() => setShown({ count, plain: selection.length === 0 })}
                />
              ) : null}
              {!WEB
                ? waiting.map((s, i) => (
                    <View key={`w${i}`} style={{ position: 'absolute', inset: 0, opacity: s.h ? HIGHLIGHTER_OPACITY : 1 }}>
                      <ViewStroke points={s.p} width={s.w} color={s.c} scale={scale} />
                    </View>
                  ))
                : null}
              {shownLayer ? (
                <Image
                  source={{ uri: shownLayer.uri }}
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    width: '100%',
                    height: '100%',
                    transform: [
                      { translateX: (shownLayer.x + (layer ? offset[0] : 0)) * scale },
                      { translateY: (shownLayer.y + (layer ? offset[1] : 0)) * scale },
                    ],
                  }}
                  contentFit="fill"
                  transition={0}
                  accessible={false}
                />
              ) : null}
              {bounds && !lasso ? (
                <View
                  style={{
                    position: 'absolute',
                    left: (bounds.left - pad + offset[0]) * scale,
                    top: (bounds.top - pad + offset[1]) * scale,
                    width: (bounds.right - bounds.left + pad * 2) * scale,
                    height: (bounds.bottom - bounds.top + pad * 2) * scale,
                    borderWidth: 1.5,
                    borderStyle: 'dashed',
                    borderColor: colors.primary,
                    borderRadius: 8,
                  }}
                />
              ) : null}
              {lasso ? (
                <View style={{ position: 'absolute', inset: 0, opacity: 0.7 }}>
                  <ViewStroke points={lasso} width={scale > 0 ? 2 / scale : 2} color={colors.primary} scale={scale} />
                </View>
              ) : null}
              {WEB ? (
                // The newest lines and the one being drawn, drawn the same way as the page's picture.
                <svg
                  viewBox={`0 0 ${PAGE_WIDTH} ${ink.height}`}
                  preserveAspectRatio="none"
                  style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible' }}
                >
                  <g fill="none" strokeLinecap="round" strokeLinejoin="round" strokeOpacity={HIGHLIGHTER_OPACITY}>
                    {waiting
                      .filter((s) => s.h)
                      .map((s, i) => (
                        <path key={`h${i}`} d={strokePath(s.p)} stroke={s.c} strokeWidth={s.w} />
                      ))}
                    <path ref={liveHighlight} stroke={editor.highlighterColor} strokeWidth={editor.size} />
                  </g>
                  {waiting
                    .filter((s) => !s.h)
                    .map((s, i) => (
                      <path key={`p${i}`} d={penPath(s)} fill={s.c} />
                    ))}
                  <path ref={livePen} fill={editor.penColor} />
                  <circle ref={cursor} visibility="hidden" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                </svg>
              ) : live ? (
                <View style={{ position: 'absolute', inset: 0, opacity: tool === 'highlighter' ? HIGHLIGHTER_OPACITY : 1 }}>
                  <ViewStroke points={live} width={editor.size} color={liveColor} scale={scale} />
                </View>
              ) : null}
            </View>
          </View>
        </ScrollView>
      </View>

      {editor.full ? (
        <Text className="px-1 text-center text-sm font-semibold text-alert">
          This note is full. Start a new handwritten note to keep writing.
        </Text>
      ) : null}

      <View className="flex-row justify-center gap-2">
        {editor.canAddSpace ? (
          <PageButton icon="arrow-expand-down" label="More space" onPress={editor.addSpace} />
        ) : null}
        {editor.canTrim ? <PageButton icon="arrow-collapse-up" label="Trim empty space" onPress={editor.trim} /> : null}
      </View>
    </View>
  );
}

// --- Reading a handwritten note -----------------------------------------------------------

/** A handwritten note's page. Tap it to see it full screen and zoom in. */
export function HandwrittenPage({ sheets, title }: { sheets: Ink[]; title: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const pages = sheets.map((ink, i) => ({
    ink,
    uri: inkDataUri(ink),
    name: sheets.length > 1 ? `${title} · Page ${i + 1} of ${sheets.length}` : title,
  }));
  return (
    <View className="gap-4">
      {pages.map((page, i) => (
        <View key={i} className="gap-1.5">
          {pages.length > 1 ? (
            <Text className="px-1 text-xs font-bold uppercase tracking-wider text-muted">
              Page {i + 1} of {pages.length}
            </Text>
          ) : null}
          <Pressable
            onPress={() => setOpen(i)}
            accessibilityRole="imagebutton"
            accessibilityLabel={`Handwritten page: ${page.name}. Tap to zoom.`}
            className="w-full overflow-hidden rounded-xl border border-line"
          >
            <Image
              source={{ uri: page.uri }}
              contentFit="contain"
              style={{ width: '100%', aspectRatio: PAGE_WIDTH / page.ink.height }}
              accessible={false}
            />
          </Pressable>
        </View>
      ))}
      <ImageViewer
        images={pages.map((p, i) => ({ key: String(i), uri: p.uri, name: p.name }))}
        index={open}
        onIndexChange={setOpen}
        onClose={() => setOpen(null)}
      />
    </View>
  );
}

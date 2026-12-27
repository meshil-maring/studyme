// Handwritten notes on Android's native page (AndroidX Ink, mobile/modules/ink-canvas), in builds
// that have it. The page keeps the lines, undo, the selection and the shapes itself; the note keeps
// its pages as before (Ink in src/lib/ink.ts): the page opens one with loadPage and sends it back
// after each change, so saving, more pages, previews and the AI work as with the other pages.
//
// useNativeInk wraps the editor the screens already have (useInkEditor): the toolbar and the tray
// then work the native page (undo, the selection, shapes, text), and InkCanvas draws it.

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Text, View } from 'react-native';

import { useKeyboardOverlap } from '@/components/notes/editor/use-keyboard-overlap';
import type { InkEditor } from '@/components/notes/handwriting';
import type { InkShapes, PagePicker, ShapeKind, ShapeStyle } from '@/components/notes/ink-toolbar';
import { RichTypingBox, type RichInkText, type RichTypingEditor } from '@/components/notes/rich-typing-box';
import { argbHex } from '@/lib/color';
import { confirm } from '@/lib/confirm';
import {
  hasInk,
  MAX_INK_LENGTH,
  MAX_TEXTS,
  parseInk,
  TEXT_SIZES,
  textPlacement,
  textsOf,
  withTexts,
  type Ink,
  type PenKind,
} from '@/lib/ink';
import { withRichLines } from '@/lib/ink-rich-text';

import {
  type InkCamera,
  type InkCanvasBrush,
  type InkCanvasHandle,
  type InkCanvasTool,
  type InkSelectionEvent,
  type InkTextTapEvent,
  InkCanvasView,
  inkNotePagesAvailable,
} from '../../../modules/ink-canvas';

/** Notes' pages are written on the native page: an Android build with it, new enough to open and save them. */
export const NATIVE_INK = inkNotePagesAvailable && InkCanvasView != null;

/** The text being typed in: its id on the page (0: a new one), the text, and where the page is. */
type Typing = { id: number; text: RichInkText; camera: InkCamera };

/** A tap this soon (ms) after typing stopped is the one that stopped it. */
const AFTER_TYPING = 400;

/** How solid a shape's fill is until another is chosen: light enough to write on. */
const FILL_OPACITY = 0.3;

/** The eraser's radius for the pen's own eraser (its end or button) while another tool is chosen. */
const PEN_ERASER = 16;

const PEN_BRUSH: Record<PenKind, InkCanvasBrush> = { fountain: 'fountain', ball: 'ballpoint', pencil: 'pencil' };

const NOTHING_SELECTED: InkSelectionEvent = { count: 0, color: '', shapes: 0, fillable: 0, cornered: 0, fill: '', fillOpacity: 0, corner: 0 };

/** What the native page needs from the editor, and the editor's tools need from the page. */
export type NativeInk = {
  page: RefObject<InkCanvasHandle | null>;
  shapes: InkShapes;
  /** The selection's look, for the tray's bubble; null with nothing selected. */
  shapeStyle: ShapeStyle | null;
  pagePicker: PagePicker;
  /** The selection's colour ('' with nothing selected or several colours). */
  selectionColor: string;
  // For the page (NativeInkCanvas).
  tool: InkCanvasTool;
  brush: InkCanvasBrush;
  shapeKind: ShapeKind;
  shapeFill: string;
  lineColor: string;
  typing: Typing | null;
  typingEditor: RichTypingEditor;
  onTextTap: (tap: InkTextTapEvent) => void;
  onCamera: (camera: InkCamera) => void;
  onHistory: (history: { canUndo: boolean; canRedo: boolean }) => void;
  onSelection: (selection: InkSelectionEvent) => void;
  onColorPick: (color: string) => void;
  /** The page as the native page sent it: kept, unless it is too long for a page. Gives the page kept, or null. */
  received: (json: string) => Ink | null;
  typingStopped: () => void;
};

/**
 * The editor for a note's handwriting, working Android's native page where the build has it (else
 * `base` itself). Its `native` tells InkCanvas, the toolbar and the tray to use the page.
 */
export function useNativeInk(base: InkEditor): InkEditor {
  const page = useRef<InkCanvasHandle>(null);
  const [history, setHistory] = useState({ canUndo: false, canRedo: false });
  const [selection, setSelection] = useState<InkSelectionEvent>(NOTHING_SELECTED);
  const selected = selection.count;
  const [shapeOn, setShapeOn] = useState(false);
  const [shapeKind, setShapeKind] = useState<ShapeKind>('rectangle');
  // The fill chosen last ('' none): new shapes get it too.
  const [shapeFill, setShapeFill] = useState({ color: '', opacity: FILL_OPACITY });
  // The colour given to selected shapes last: new shapes get it too, until the pen's colour changes.
  const [shapeColor, setShapeColor] = useState<{ color: string; overPen: string } | null>(null);
  // The eyedropper: waiting for a touch on the page, and what to tell when it comes.
  const [picking, setPicking] = useState(false);
  const pickDone = useRef<((color: string) => void) | null>(null);
  const [typing, setTypingState] = useState<Typing | null>(null);
  const typingRef = useRef<Typing | null>(null);
  const typingDone = useRef(0);
  const setTyping = (next: Typing | null) => {
    typingRef.current = next;
    setTypingState(next);
  };
  // The page grew too long to save: the change was taken back, and the toolbar says so.
  const [full, setFull] = useState(false);
  const tookBack = useRef(false);

  const typingEditor: RichTypingEditor = {
    editText: (change) => {
      const now = typingRef.current;
      if (now) setTyping({ ...now, text: { ...now.text, ...change } });
    },
    finishTyping: (last) => finishTyping(last),
    deleteText: () => finishTyping({ t: '' }),
  };

  /** Gives the text back to the page (empty: deleted, or never made), formatted as it was typed. */
  function finishTyping(last?: Partial<RichInkText>) {
    const now = typingRef.current;
    if (!now) return;
    setTyping(null);
    typingDone.current = Date.now();
    const text = { ...now.text, ...last };
    void page.current?.finishTextEdit(now.id, { ...text, ...withRichLines(text.t) });
  }
  const finishLatest = useRef(finishTyping);
  useEffect(() => {
    finishLatest.current = finishTyping;
  });

  // A page from elsewhere (another of the note's pages, say): typing on this one stops first. The
  // same function every time, as the screens load the note's pages with it from an effect.
  const baseLoad = base.load;
  const load = useCallback(
    (next: Ink) => {
      finishLatest.current();
      setSelection(NOTHING_SELECTED);
      baseLoad(next);
    },
    [baseLoad],
  );

  function onTextTap(tap: InkTextTapEvent) {
    // While typing, a tap only finishes it.
    if (typingRef.current) return finishTyping();
    if (Date.now() - typingDone.current < AFTER_TYPING) return;
    if (tap.text) {
      const { id, ...text } = tap.text;
      setTyping({ id, text, camera: tap.camera });
      void page.current?.beginTextEdit(id);
      return;
    }
    if (tap.texts >= MAX_TEXTS) {
      setFull(true);
      return;
    }
    const s = TEXT_SIZES[base.textSizeIndex];
    const at = textPlacement({ ...base.ink, height: tap.camera.pageHeight }, tap.x, tap.y, s);
    setTyping({ id: 0, text: { ...at, w: 0, s, c: base.textColor, t: '', l: [''] }, camera: tap.camera });
    void page.current?.beginTextEdit(0);
  }

  const shapes: InkShapes = {
    on: shapeOn,
    kind: shapeKind,
    toggle: () => {
      if (!shapeOn && base.tool !== 'pen') base.setTool('pen');
      setShapeOn(!shapeOn);
    },
    choose: setShapeKind,
  };

  const shapeStyle: ShapeStyle | null =
    selected > 0
      ? {
          color: selection.color,
          setColor: (color) => {
            if (selection.shapes > 0) setShapeColor({ color, overPen: base.penColor });
            void page.current?.styleSelection({ color });
          },
          fillable: selection.fillable,
          cornered: selection.cornered,
          fill: selection.fill,
          fillOpacity: selection.fill ? selection.fillOpacity : shapeFill.opacity,
          corner: selection.corner,
          setFill: (color, opacity) => {
            setShapeFill({ color, opacity });
            void page.current?.styleSelection({ fill: color ? argbHex(color, opacity) : '' });
          },
          setCorner: (corner) => void page.current?.styleSelection({ corner }),
        }
      : null;

  const pagePicker: PagePicker = {
    start: (done) => {
      finishTyping();
      pickDone.current = done;
      setPicking(true);
    },
    cancel: () => {
      pickDone.current = null;
      setPicking(false);
    },
  };

  const highlighter = base.tool === 'highlighter';
  const lineColor =
    shapeOn && shapeColor && shapeColor.overPen === base.penColor ? shapeColor.color : highlighter ? base.highlighterColor : base.penColor;
  const tool: InkCanvasTool = picking
    ? 'pick'
    : shapeOn
      ? 'shape'
      : base.tool === 'eraser'
        ? 'erase'
        : base.tool === 'select'
          ? 'select'
          : base.tool === 'text'
            ? 'text'
            : base.tool === 'pen' || highlighter
              ? 'draw'
              : 'pan';

  const native: NativeInk = {
    page,
    shapes,
    shapeStyle,
    pagePicker,
    selectionColor: selection.color,
    tool,
    brush: highlighter ? 'highlighter' : PEN_BRUSH[base.penKind],
    shapeKind,
    shapeFill: shapeFill.color ? argbHex(shapeFill.color, shapeFill.opacity) : '',
    lineColor,
    typing,
    typingEditor,
    onTextTap,
    onCamera: (camera) => {
      const now = typingRef.current;
      if (now) setTyping({ ...now, camera });
    },
    onHistory: setHistory,
    onSelection: setSelection,
    onColorPick: (color) => {
      const done = pickDone.current;
      pickDone.current = null;
      setPicking(false);
      done?.(color);
    },
    received: (json) => {
      if (json.length > MAX_INK_LENGTH) {
        // Too long to save: the change is taken back, and the page that comes after it is kept.
        tookBack.current = true;
        setFull(true);
        void page.current?.undo();
        return null;
      }
      if (tookBack.current) tookBack.current = false;
      else setFull(false);
      const ink = parseInk(json);
      base.preview(ink);
      return ink;
    },
    typingStopped: () => {
      typingDone.current = Date.now();
    },
  };

  const typingSize = typing ? TEXT_SIZES.indexOf(typing.text.s) : -1;
  const tools: InkEditor = {
    ...base,
    native,
    canUndo: history.canUndo || typing !== null,
    canRedo: history.canRedo,
    // Typing is finished first (it becomes a step of its own).
    undo: () => {
      finishTyping();
      void page.current?.undo();
    },
    redo: () => {
      finishTyping();
      void page.current?.redo();
    },
    clear: async () => {
      finishTyping();
      if (!hasInk(base.ink)) return;
      if (await confirm('Clear the page?', 'Everything written on this page will be removed. You can undo this.', 'Clear')) {
        await page.current?.clear();
      }
    },
    full: full || base.full,
    // The page moves itself: fingers never scroll the screen.
    fingersScroll: false,
    canType: true,
    // The text being typed in, for the toolbar's colour and sizes.
    textColor: typing ? typing.text.c : base.textColor,
    textSizeIndex: typingSize >= 0 ? typingSize : base.textSizeIndex,
    typingIndex: -1,
    setTextColor: (color) => {
      base.setTextColor(color);
      typingEditor.editText({ c: color });
    },
    setTextSize: (index) => {
      base.setTextSize(index);
      typingEditor.editText({ s: TEXT_SIZES[index] });
    },
    beginText: () => {},
    finishTyping: () => {
      finishTyping();
      return base.ink;
    },
    // The selection is the page's: how many things, not which.
    selection: Array.from({ length: selected }, (_, i) => i),
    textSelection: [],
    duplicateSelection: () => void page.current?.duplicateSelection(),
    deleteSelection: () => void page.current?.deleteSelection(),
    deselect: () => void page.current?.deselect(),
    recolorSelection: (color) => void page.current?.styleSelection({ color }),
    // Any other tool (the highlighter, eraser, lasso, hand) ends the shapes; a pen keeps them.
    setTool: (next) => {
      finishTyping();
      if (next !== 'pen') setShapeOn(false);
      base.setTool(next);
    },
    load,
  };
  return NATIVE_INK ? tools : base;
}

/** The page sent to the native page: a formatted text also takes the lines it draws. */
function pageJson(ink: Ink): string {
  const texts = textsOf(ink);
  if (!texts.some((t) => t.m)) return JSON.stringify(ink);
  return JSON.stringify(withTexts(ink, texts.map((t) => (t.m ? { ...t, ...withRichLines(t.t) } : t))));
}

/**
 * The native page of a note (see useNativeInk), filling the space it is given, with the box being
 * typed in over it. It opens the editor's page, and again whenever another page comes (not one it
 * sent itself, nor only a new paper or height, which go as they are).
 */
export function NativeInkCanvas({ editor }: { editor: InkEditor }) {
  const native = editor.native;
  if (!native || !InkCanvasView) return null;
  const eraser = editor.tool === 'eraser';
  return (
    <NativePage
      {...native}
      ink={editor.ink}
      size={eraser ? 3 : editor.size}
      opacity={editor.tool === 'highlighter' ? editor.highlighterOpacity : editor.penOpacity}
      eraserSize={eraser ? editor.size : PEN_ERASER}
      penOnly={editor.penOnly.on}
      full={editor.full}
      onPen={() => editor.setTool('pen')}
      onTextColor={editor.setTextColor}
    />
  );
}

type NativePageProps = NativeInk & {
  ink: Ink;
  size: number;
  opacity: number;
  eraserSize: number;
  penOnly: boolean;
  /** The page can take no more: the last change was taken back. */
  full: boolean;
  onPen: () => void;
  onTextColor: (color: string) => void;
};

function NativePage({
  page,
  tool,
  brush,
  shapeKind,
  shapeFill,
  lineColor,
  typing,
  typingEditor,
  onTextTap,
  onCamera,
  onHistory,
  onSelection,
  onColorPick,
  received,
  typingStopped,
  ink,
  size,
  opacity,
  eraserSize,
  penOnly,
  full,
  onPen,
  onTextColor,
}: NativePageProps) {
  const { ref: keyboardView, onLayout: measureKeyboard, overlap, shown: keyboardShown } = useKeyboardOverlap();
  const [areaHeight, setAreaHeight] = useState(0);
  // The page the native page has: the last it was given or sent, and the number it was opened with.
  const shown = useRef<Ink | null>(null);
  const opened = useRef(0);

  useEffect(() => {
    const last = shown.current;
    if (ink === last) return;
    shown.current = ink;
    // Only the paper or the page's height changed: they go as props.
    if (last && ink.strokes === last.strokes && ink.texts === last.texts) return;
    opened.current += 1;
    void page.current?.loadPage(pageJson(ink), opened.current);
  }, [ink, page]);

  const Canvas = InkCanvasView;
  if (!Canvas) return null;
  return (
    <View
      ref={keyboardView}
      collapsable={false}
      testID="ink-page-area"
      className="flex-1"
      style={{ overflow: 'hidden' }}
      onLayout={(e) => {
        setAreaHeight(e.nativeEvent.layout.height);
        measureKeyboard();
      }}
    >
      <Canvas
        ref={page}
        style={{ flex: 1 }}
        tool={tool}
        brush={brush}
        shape={shapeKind}
        shapeFill={shapeFill}
        color={lineColor}
        size={size}
        opacity={opacity}
        eraserSize={eraserSize}
        paper={ink.paper}
        pageHeight={ink.height}
        penOnly={penOnly}
        pageEvents
        onPageChanged={(e) => {
          // Sent for a page that has since been replaced (another of the note's pages, say).
          if (e.nativeEvent.seq !== opened.current) return;
          const kept = received(e.nativeEvent.page);
          if (kept) shown.current = kept;
        }}
        onHistory={(e) => onHistory(e.nativeEvent)}
        onSelection={(e) => onSelection(e.nativeEvent)}
        onColorPick={(e) => onColorPick(e.nativeEvent.color)}
        onTextTap={(e) => onTextTap(e.nativeEvent)}
        onCamera={(e) => onCamera(e.nativeEvent)}
        onStats={(e) => {
          if (__DEV__ && e.nativeEvent.kind === 'error') console.warn('[ink] page:', e.nativeEvent);
        }}
      />
      {full ? (
        <View pointerEvents="none" className="absolute left-3 right-3 top-3 rounded-xl bg-card px-3 py-2 shadow">
          <Text className="text-center text-sm font-semibold text-alert">This note is full. Start a new handwritten note to keep writing.</Text>
        </View>
      ) : null}
      {typing ? (
        <RichTypingBox
          key={typing.id || 'new'}
          editor={typingEditor}
          text={typing.text}
          camera={typing.camera}
          keyboard={{ overlap, shown: keyboardShown }}
          areaHeight={areaHeight}
          onDone={typingStopped}
          onPen={onPen}
          onScroll={(dy, room) => void page.current?.scrollPage(dy, room)}
          onColor={onTextColor}
        />
      ) : null}
    </View>
  );
}

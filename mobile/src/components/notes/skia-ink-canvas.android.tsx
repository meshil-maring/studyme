// Android's handwriting page, drawn with Skia. The page is the same Ink as everywhere else
// (src/lib/ink.ts); only how it is drawn and how touches are read differ from the picture page in
// handwriting.tsx:
//
// - The line being drawn is worked out and drawn on the UI thread as the pen moves, so it keeps up
//   with the pen, and a digital pen's pressure shapes it.
// - A pen is told from a finger. Once only the pen writes, a hand resting on the page is ignored,
//   fingers scroll and pinch to zoom, and two fingers tap to undo (three to redo). While a pen is
//   near the page, touches are taken for the hand holding it.
// - Text can be typed on the page with the Text tool.
//
// A page can be many screens tall, more than one drawing surface can hold, so the canvas covers a
// window round the part on screen and moves along as the screen scrolls.

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import {
  Canvas,
  Circle,
  DashPathEffect,
  Group,
  PaintStyle,
  Path,
  Picture,
  RoundedRect,
  Skia,
  StrokeCap,
  StrokeJoin,
  type SkCanvas,
  type SkParagraph,
  type SkPath,
  type SkPicture,
  type Transforms3d,
} from '@shopify/react-native-skia';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  PixelRatio,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type TextLayoutEvent,
} from 'react-native';
import {
  GestureDetector,
  GestureHandlerRootView,
  GestureStateManager,
  PointerType,
  useHoverGesture,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import type { InkCanvasProps, InkEditor } from '@/components/notes/handwriting';
import { AFTER_PEN, FINGER_SLOP, HOLD_TO_STRAIGHTEN, MIN_STEP, PINCH_SLOP, TAP_TIME } from '@/components/notes/ink-input';
import { clampZoom, fitWindow } from '@/components/notes/ink-zoom';
import { PageButton } from '@/components/notes/page-button';
import { useColors } from '@/components/ui';
import { penOutline } from '@/lib/freehand';
import {
  eraseAt,
  HIGHLIGHTER_OPACITY,
  itemsBounds,
  PENCIL_OPACITY,
  MAX_TEXT_LENGTH,
  PAGE_WIDTH,
  PAPER_COLORS,
  paperPaths,
  penPath,
  strokeAt,
  strokePath,
  strokesBounds,
  strokesInLasso,
  strokeOpacity,
  TEXT_BASELINE,
  TEXT_LINE_HEIGHT,
  TEXT_SIZES,
  textAt,
  textLineHeight,
  textPlacement,
  textsInLasso,
  textsOf,
  textWrapWidth,
  type Bounds,
  type Ink,
  type InkText,
  type Paper,
  type Stroke,
} from '@/lib/ink';
import { PHONE_FONT } from '@/lib/react-native-app-font';

/** A tap with the Text tool is quicker than this (ms). */
const TEXT_TAP_TIME = 500;
/** A tap this soon (ms) after typing stopped is the one that stopped it. */
const AFTER_TYPING = 400;
/** How near (page units) a tap has to be to a text to pick it. */
const TEXT_REACH = 6;
/** The most a canvas is, in device pixels: across or down, and in all (each pixel takes memory). */
const MAX_CANVAS_SIDE = 4096;
const MAX_CANVAS_PIXELS = 4_500_000;
/** How many screens tall the canvas is, so scrolling a little needs no move. */
const WINDOW_SCREENS = 1.6;
/** Room recorded round a picture (page units), for lines that reach past the page's edge. */
const ROOM = 1000;
/** For this long (ms) after the page scrolls itself sideways, it keeps count of where it is. */
const OWN_SCROLL = 150;

// What a touch on the page is doing (kept on the UI thread).
const IDLE = 0;
const DRAW = 1;
const ERASE = 2;
const LASSO = 3;
const DRAG = 4;

// The circle shown under the pen: none, where the pen would write, or the eraser.
const NO_CURSOR = 0;
const TIP = 1;
const ERASER = 2;

type Point = { x: number; y: number };
/** The line being drawn: its number, how it looks, and whether a pen's pressure shapes it. */
type Live = {
  seq: number;
  color: string;
  width: number;
  highlighter: boolean;
  pressured: boolean;
  straight: boolean;
  /** The pen: 'fountain', 'ball' or 'pencil'. */
  kind: string;
  /** How solid the line is made (1: fully). */
  opacity: number;
};
/** A finished line, drawn here until the page's picture has it. */
type Fresh = { seq: number; stroke: Stroke };
type Cursor = { x: number; y: number; kind: number };
/** A pinch in progress, in pixels on the page: where it started and how far it has gone. */
type Preview = { focusX: number; focusY: number; startX: number; startY: number; ratio: number; dx: number; dy: number };

/** What the gestures (on the UI thread) ask of the page (in JavaScript). */
type Handlers = {
  sawPen: () => void;
  stroke: (stroke: Stroke, seq: number) => void;
  armHold: (seq: number) => void;
  stopHold: () => void;
  eraseStart: (x: number, y: number) => void;
  eraseMove: (x: number, y: number) => void;
  eraseEnd: () => void;
  eraseCancel: () => void;
  lassoEnd: (points: number[]) => void;
  dragEnd: (dx: number, dy: number) => void;
  /** phase: 0 starts, 1 moves, 2 lets go, 3 is cancelled. */
  fingerScroll: (phase: number, x: number, y: number, time: number) => void;
  pinchStart: (x: number, y: number) => void;
  pinchMove: (ratio: number, x: number, y: number) => void;
  pinchEnd: () => void;
  undo: () => void;
  redo: () => void;
  textTap: (x: number, y: number) => void;
};
type PageHandlers = Handlers & {
  placeWindow: (offset?: number) => void;
  scrollPage: (dx: number, dy: number) => void;
  flushErase: () => void;
};

/**
 * The gestures' way into JavaScript: made once, so the gestures never change, and calling the
 * page's newest handlers (given with `setHandlers`), so those always see the newest page.
 */
function makeBridge() {
  let latest: PageHandlers | null = null;
  const forward: Handlers = {
    sawPen: () => latest?.sawPen(),
    stroke: (stroke, seq) => latest?.stroke(stroke, seq),
    armHold: (seq) => latest?.armHold(seq),
    stopHold: () => latest?.stopHold(),
    eraseStart: (x, y) => latest?.eraseStart(x, y),
    eraseMove: (x, y) => latest?.eraseMove(x, y),
    eraseEnd: () => latest?.eraseEnd(),
    eraseCancel: () => latest?.eraseCancel(),
    lassoEnd: (points) => latest?.lassoEnd(points),
    dragEnd: (dx, dy) => latest?.dragEnd(dx, dy),
    fingerScroll: (phase, x, y, time) => latest?.fingerScroll(phase, x, y, time),
    pinchStart: (x, y) => latest?.pinchStart(x, y),
    pinchMove: (ratio, x, y) => latest?.pinchMove(ratio, x, y),
    pinchEnd: () => latest?.pinchEnd(),
    undo: () => latest?.undo(),
    redo: () => latest?.redo(),
    textTap: (x, y) => latest?.textTap(x, y),
  };
  return {
    forward,
    setHandlers: (handlers: PageHandlers) => {
      latest = handlers;
    },
    handlersNow: () => latest,
  };
}

/** A value from React, kept on the UI thread for the gestures and the canvas. */
function useSynced<T>(value: T): SharedValue<T> {
  const shared = useSharedValue(value);
  useLayoutEffect(() => {
    shared.set(value);
  }, [shared, value]);
  return shared;
}

// --- Drawing on the UI thread -------------------------------------------------------------

type Outline = ReturnType<typeof penOutline>;

/** A pen's pressure (0–1) as a line keeps it (1–100). */
function pressureOf(pressure: number): number {
  'worklet';
  return Math.min(100, Math.max(1, Math.round(pressure * 100)));
}

/** strokeOpacity in lib/ink.ts, for the UI thread. */
function opacityOf(highlighter: boolean, kind: string | undefined, opacity: number | undefined): number {
  'worklet';
  return (highlighter ? HIGHLIGHTER_OPACITY : kind === 'pencil' ? PENCIL_OPACITY : 1) * (opacity ?? 1);
}

/** A filled path round a pen line's outline: the same shape lib/ink.ts draws (outlinePath). */
function outlineSkPath(outline: Outline): SkPath {
  'worklet';
  const builder = Skia.PathBuilder.Make();
  const n = outline.length;
  if (n < 2) return builder.detach();
  builder.moveTo(outline[0][0], outline[0][1]);
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    builder.quadTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  builder.close();
  return builder.detach();
}

/** A smooth path through a highlighter line's points: the same as strokePath in lib/ink.ts. */
function centerSkPath(p: number[]): SkPath {
  'worklet';
  const builder = Skia.PathBuilder.Make();
  if (p.length < 2) return builder.detach();
  builder.moveTo(p[0], p[1]);
  if (p.length === 2) {
    builder.lineTo(p[0] + 0.1, p[1]);
  } else if (p.length === 4) {
    builder.lineTo(p[2], p[3]);
  } else {
    for (let i = 2; i + 3 < p.length; i += 2) {
      builder.quadTo(p[i], p[i + 1], (p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2);
    }
    builder.lineTo(p[p.length - 2], p[p.length - 1]);
  }
  return builder.detach();
}

/** straightened() in lib/ink.ts, for the UI thread: the straight line, or null. */
function straightLine(p: number[]): number[] | null {
  'worklet';
  if (p.length < 4) return null;
  const ax = p[0];
  const ay = p[1];
  const bx = p[p.length - 2];
  const by = p[p.length - 1];
  const dx = bx - ax;
  const dy = by - ay;
  const length = Math.hypot(dx, dy);
  if (length < 40) return null;
  let farthest = 0;
  for (let i = 2; i + 3 < p.length; i += 2) {
    const t = Math.max(0, Math.min(1, ((p[i] - ax) * dx + (p[i + 1] - ay) * dy) / (length * length)));
    farthest = Math.max(farthest, Math.hypot(p[i] - (ax + t * dx), p[i + 1] - (ay + t * dy)));
  }
  return farthest <= Math.max(12, length * 0.08) ? [ax, ay, bx, by] : null;
}

/** A picture's room: the page and some way round it, in page units. */
function pictureRoom(height: number) {
  'worklet';
  return Skia.XYWHRect(-ROOM, -ROOM, PAGE_WIDTH + 2 * ROOM, height + 2 * ROOM);
}

// --- The page's pictures (JavaScript) -----------------------------------------------------

function record(height: number, draw: (canvas: SkCanvas) => void): SkPicture {
  const recorder = Skia.PictureRecorder();
  draw(recorder.beginRecording(pictureRoom(height)));
  return recorder.finishRecordingAsPicture();
}

let empty: SkPicture | null = null;
const emptyPicture = () => (empty ??= record(1, () => {}));

const skPaths = new WeakMap<Stroke, SkPath | null>();

/** A finished line as a Skia path (worked out once: a line never changes). */
function skPathOf(stroke: Stroke): SkPath | null {
  let path = skPaths.get(stroke);
  if (path === undefined) {
    const d = stroke.h ? strokePath(stroke.p) : penPath(stroke);
    path = d ? Skia.Path.MakeFromSVGString(d) : null;
    skPaths.set(stroke, path);
  }
  return path;
}

function drawHighlights(canvas: SkCanvas, strokes: Stroke[]) {
  const paint = Skia.Paint();
  paint.setAntiAlias(true);
  paint.setStyle(PaintStyle.Stroke);
  paint.setStrokeCap(StrokeCap.Round);
  paint.setStrokeJoin(StrokeJoin.Round);
  for (const stroke of strokes) {
    const path = stroke.h ? skPathOf(stroke) : null;
    if (!path) continue;
    paint.setColor(Skia.Color(stroke.c));
    paint.setAlphaf(strokeOpacity(stroke));
    paint.setStrokeWidth(stroke.w);
    canvas.drawPath(path, paint);
  }
}

function drawLines(canvas: SkCanvas, strokes: Stroke[]) {
  const paint = Skia.Paint();
  paint.setAntiAlias(true);
  for (const stroke of strokes) {
    const path = stroke.h ? null : skPathOf(stroke);
    if (!path) continue;
    paint.setColor(Skia.Color(stroke.c));
    paint.setAlphaf(strokeOpacity(stroke));
    canvas.drawPath(path, paint);
  }
}

const paragraphs = new WeakMap<InkText, SkParagraph>();

/** Typed text laid out as it was shown while it was typed: its lines, one under another. */
function paragraphOf(text: InkText): SkParagraph {
  let paragraph = paragraphs.get(text);
  if (!paragraph) {
    const builder = Skia.ParagraphBuilder.Make({
      strutStyle: {
        strutEnabled: true,
        fontFamilies: [PHONE_FONT],
        fontSize: text.s,
        heightMultiplier: TEXT_LINE_HEIGHT,
        halfLeading: true,
        forceStrutHeight: true,
      },
    });
    builder.pushStyle({ color: Skia.Color(text.c), fontFamilies: [PHONE_FONT], fontSize: text.s });
    builder.addText(text.l.join('\n'));
    paragraph = builder.build();
    // Its lines already break where they were shown, so nothing wraps again.
    paragraph.layout(100_000);
    paragraphs.set(text, paragraph);
  }
  return paragraph;
}

function drawTexts(canvas: SkCanvas, texts: InkText[]) {
  for (const text of texts) {
    const paragraph = paragraphOf(text);
    const first = paragraph.getLineMetrics()[0];
    // The first line's baseline goes where every picture of the page puts it (TEXT_BASELINE).
    paragraph.paint(canvas, text.x, text.y + text.s * TEXT_BASELINE - (first ? first.baseline : text.s));
  }
}

function paperPicture(paper: Paper, height: number): SkPicture {
  return record(height, (canvas) => {
    const sheet = Skia.Paint();
    sheet.setColor(Skia.Color(PAPER_COLORS.sheet));
    canvas.drawRect(Skia.XYWHRect(0, 0, PAGE_WIDTH, height), sheet);
    for (const line of paperPaths(paper, height)) {
      const path = Skia.Path.MakeFromSVGString(line.d);
      if (!path) continue;
      const paint = Skia.Paint();
      paint.setAntiAlias(true);
      paint.setStyle(PaintStyle.Stroke);
      paint.setStrokeWidth(line.width);
      paint.setColor(Skia.Color(line.color));
      if (line.round) paint.setStrokeCap(StrokeCap.Round);
      canvas.drawPath(path, paint);
    }
  });
}

// --- The page --------------------------------------------------------------------------------

/**
 * The paper page on Android, drawn with Skia. Write with a finger or a digital pen; with the hand
 * tool, touches scroll. With the select tool, a loop drawn round some writing (or a tap on it)
 * selects it; drag inside the box to move it. With the Text tool, tap the page to type. Pinch
 * with two fingers to zoom and move around.
 */
export function SkiaInkCanvas({ editor, pageScroll }: InkCanvasProps) {
  const colors = useColors();
  const { ink, tool, selection, textSelection, zoom, setZoom, typingIndex } = editor;
  const { height: screenHeight } = useWindowDimensions();
  const density = PixelRatio.get();
  const [frame, setFrame] = useState(0);
  const pageWidth = frame * zoom;
  const scale = pageWidth / PAGE_WIDTH;
  const pageHeight = ink.height * scale;
  const drawing = tool !== 'hand' && tool !== 'text';
  const typing = typingIndex >= 0;
  const typed = typing ? textsOf(ink)[typingIndex] : undefined;

  // The canvas: as wide as the frame (a little wider when zoomed in, for scrolling sideways), and
  // up to WINDOW_SCREENS screens tall, as far as memory allows.
  const winW = Math.round(Math.min(pageWidth, frame * 1.25, MAX_CANVAS_SIDE / density));
  const winH =
    winW > 0
      ? Math.round(
          Math.min(
            pageHeight,
            Math.max(
              screenHeight,
              Math.min(MAX_CANVAS_SIDE / density, MAX_CANVAS_PIXELS / (winW * density * density), screenHeight * WINDOW_SCREENS),
            ),
          ),
        )
      : 0;
  const ready = winW > 0 && winH > 0;

  // The page's pictures, in page units. What is selected is drawn on its own on top (so it moves
  // smoothly), and the text being typed in isn't drawn (the box being typed in shows it).
  const paper = useMemo(() => paperPicture(ink.paper, ink.height), [ink.paper, ink.height]);
  const layers = useMemo(() => {
    const chosen = new Set(selection);
    const chosenTexts = new Set(textSelection);
    const texts = textsOf(ink);
    const rest = ink.strokes.filter((_, i) => !chosen.has(i));
    const picked = ink.strokes.filter((_, i) => chosen.has(i));
    const restTexts = texts.filter((_, i) => !chosenTexts.has(i) && i !== typingIndex);
    const pickedTexts = texts.filter((_, i) => chosenTexts.has(i) && i !== typingIndex);
    const bounds = itemsBounds(picked, pickedTexts);
    // Room round the selection for the width of its lines.
    const pad = Math.max(0, ...picked.map((s) => s.w / 2)) + 14;
    const box: Bounds | null = bounds
      ? { left: bounds.left - pad, top: bounds.top - pad, right: bounds.right + pad, bottom: bounds.bottom + pad }
      : null;
    return {
      highlights: record(ink.height, (canvas) => drawHighlights(canvas, rest)),
      lines: record(ink.height, (canvas) => drawLines(canvas, rest)),
      texts: record(ink.height, (canvas) => drawTexts(canvas, restTexts)),
      chosen: record(ink.height, (canvas) => {
        drawHighlights(canvas, picked);
        drawLines(canvas, picked);
        drawTexts(canvas, pickedTexts);
      }),
      bounds,
      box,
    };
  }, [ink, selection, textSelection, typingIndex]);

  // What the gestures need to know, on the UI thread.
  const toolNow = useSynced(tool);
  const penOnly = useSynced(editor.penOnly.on);
  const scaleNow = useSynced(scale);
  const heightNow = useSynced(ink.height);
  const sizeNow = useSynced(editor.size);
  const penColor = useSynced(editor.penColor);
  const highlighterColor = useSynced(editor.highlighterColor);
  const penKind = useSynced(editor.penKind);
  const penOpacity = useSynced(editor.penOpacity);
  const highlighterOpacity = useSynced(editor.highlighterOpacity);
  const box = useSynced(layers.box);
  const bounds = useSynced(layers.bounds);

  // The touch on the page (UI thread): what it is doing, which pointer writes and whether it is a
  // pen, where it started on screen and how far it has gone, and the pen's pressure now.
  const mode = useSharedValue(IDLE);
  const writer = useSharedValue(-1);
  const writerPen = useSharedValue(false);
  const start = useSharedValue<Point>({ x: 0, y: 0 });
  const travel = useSharedValue(0);
  const pressure = useSharedValue(0);
  // The line being drawn (points in page units, and pressures), and lines finished but not yet in the page's picture.
  const live = useSharedValue<Live>({
    seq: 0,
    color: '#000000',
    width: 1,
    highlighter: false,
    pressured: false,
    straight: false,
    kind: 'fountain',
    opacity: 1,
  });
  const liveP = useSharedValue<number[]>([]);
  const liveF = useSharedValue<number[]>([]);
  const seq = useSharedValue(0);
  const fresh = useSharedValue<Fresh[]>([]);
  // The loop drawn round writing to select it; moving the selection: from where, and how far.
  const lasso = useSharedValue<number[]>([]);
  const dragFrom = useSharedValue<Point>({ x: 0, y: 0 });
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  // A pen near the page (hovering over it, or writing), and when it last lifted.
  const penNear = useSharedValue(false);
  const penUpAt = useSharedValue(0);
  const cursor = useSharedValue<Cursor>({ x: 0, y: 0, kind: NO_CURSOR });
  const pinching = useSharedValue(false);
  const fingers = useSharedValue(0);
  // Where the canvas is on the page (pixels).
  const winX = useSharedValue(0);
  const winY = useSharedValue(0);
  const highlightsPicture = useSharedValue(emptyPicture());
  const linesPicture = useSharedValue(emptyPicture());
  const textsPicture = useSharedValue(emptyPicture());
  const chosenPicture = useSharedValue(emptyPicture());

  // The newest line the page's pictures have (finished lines are drawn on their own until then).
  const [handled, setHandled] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [{ forward: bridge, setHandlers, handlersNow }] = useState(makeBridge);

  const across = useRef<ComponentRef<typeof ScrollView>>(null);
  const acrossX = useRef(0);
  const acrossMovedAt = useRef(0);
  // Where the page starts in the screen's scrolling content, and where the canvas is.
  const top = useRef(0);
  const place = useRef<Point>({ x: 0, y: 0 });
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // While erasing: the page as it was, as it is now, where the eraser was, and where it has gone since.
  const erasing = useRef<{ before: Ink; now: Ink; x: number; y: number; to: Point | null } | null>(null);
  const eraseFrame = useRef<number | null>(null);
  const pinch = useRef<Preview | null>(null);
  const pinchScroll = useRef<{ dx: number; dy: number } | null>(null);
  const shownZoom = useRef(zoom);
  // A finger scrolling: where it was, when, and how fast it went (px per ms); and the glide after a flick.
  const finger = useRef({ x: 0, y: 0, t: 0, vx: 0, vy: 0 });
  const glide = useRef<number | null>(null);
  const typingDone = useRef(0);

  // --- Gestures (UI thread) ---

  /** A point on screen (pixels from the page's corner) in page units, on the page. */
  function pagePoint(px: number, py: number): Point {
    'worklet';
    const k = scaleNow.get();
    return {
      x: Math.round(Math.min(PAGE_WIDTH, Math.max(0, px / k))),
      y: Math.round(Math.min(heightNow.get(), Math.max(0, py / k))),
    };
  }

  /** The pointer came down at (x, y): `force` is a pen's pressure (1–100), or 0. */
  function begin(x: number, y: number, force: number) {
    'worklet';
    const t = toolNow.get();
    if (t === 'eraser') {
      mode.set(ERASE);
      cursor.set({ x, y, kind: ERASER });
      scheduleOnRN(bridge.eraseStart, x, y);
      return;
    }
    if (t === 'select') {
      const b = box.get();
      if (b && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) {
        mode.set(DRAG);
        dragFrom.set({ x, y });
      } else {
        // The old selection stays until the new loop is finished.
        mode.set(LASSO);
        lasso.set([x, y]);
      }
      return;
    }
    if (t !== 'pen' && t !== 'highlighter') return;
    const highlighter = t === 'highlighter';
    const id = seq.get() + 1;
    seq.set(id);
    const pressured = force > 0 && !highlighter;
    live.set({
      seq: id,
      color: highlighter ? highlighterColor.get() : penColor.get(),
      width: sizeNow.get(),
      highlighter,
      pressured,
      straight: false,
      kind: highlighter ? 'fountain' : penKind.get(),
      opacity: highlighter ? highlighterOpacity.get() : penOpacity.get(),
    });
    liveP.set([x, y]);
    liveF.set(pressured ? [force] : []);
    pressure.set(force);
    cursor.set({ x, y, kind: NO_CURSOR });
    mode.set(DRAW);
    scheduleOnRN(bridge.armHold, id);
  }

  /** The pointer moved to (x, y). */
  function moveTo(x: number, y: number) {
    'worklet';
    const m = mode.get();
    if (m === ERASE) {
      cursor.set({ x, y, kind: ERASER });
      scheduleOnRN(bridge.eraseMove, x, y);
      return;
    }
    if (m === DRAG) {
      const b = bounds.get();
      if (!b) return;
      const from = dragFrom.get();
      // As clampMove in lib/ink.ts: the selection stays on the page.
      dragX.set(Math.round(Math.min(Math.max(0, PAGE_WIDTH - b.right), Math.max(Math.min(0, -b.left), x - from.x))));
      dragY.set(Math.round(Math.min(Math.max(0, heightNow.get() - b.bottom), Math.max(Math.min(0, -b.top), y - from.y))));
      return;
    }
    if (m === LASSO) {
      const p = lasso.get();
      if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) < MIN_STEP) return;
      lasso.modify((points) => {
        'worklet';
        points.push(x, y);
        return points;
      });
      return;
    }
    if (m !== DRAW) return;
    const line = live.get();
    const force = pressure.get();
    if (line.straight) {
      // A straightened line: the pen moves its far end.
      const p = liveP.get();
      liveP.set([p[0], p[1], x, y]);
      if (line.pressured) {
        const f = liveF.get();
        liveF.set([f[0], force || f[f.length - 1]]);
      }
      return;
    }
    const p = liveP.get();
    if (Math.hypot(x - p[p.length - 2], y - p[p.length - 1]) < MIN_STEP) return;
    if (line.pressured) {
      liveF.modify((f) => {
        'worklet';
        f.push(force || f[f.length - 1]);
        return f;
      });
    }
    liveP.modify((points) => {
      'worklet';
      points.push(x, y);
      return points;
    });
    scheduleOnRN(bridge.armHold, line.seq);
  }

  /** The pointer lifted: what it did is kept. */
  function endWrite() {
    'worklet';
    const m = mode.get();
    mode.set(IDLE);
    writer.set(-1);
    if (m === ERASE) {
      // A pen keeps showing the eraser while it hovers; a finger's goes.
      if (!writerPen.get()) cursor.set({ x: 0, y: 0, kind: NO_CURSOR });
      scheduleOnRN(bridge.eraseEnd);
    } else if (m === DRAG) {
      // The selection stays moved until the page's picture has it there (see showLayers).
      scheduleOnRN(bridge.dragEnd, dragX.get(), dragY.get());
    } else if (m === LASSO) {
      const points = lasso.get().slice();
      lasso.set([]);
      scheduleOnRN(bridge.lassoEnd, points);
    } else if (m === DRAW) {
      const line = live.get();
      const p = liveP.get().slice();
      const base: Stroke = line.highlighter
        ? { c: line.color, w: line.width, h: 1, p }
        : line.pressured
          ? { c: line.color, w: line.width, p, f: liveF.get().slice() }
          : { c: line.color, w: line.width, p };
      // The same fields as penKindField and opacityField in lib/ink.ts give.
      const stroke: Stroke = {
        ...base,
        ...(!line.highlighter && (line.kind === 'ball' || line.kind === 'pencil') ? { k: line.kind } : {}),
        ...(line.opacity < 1 ? { o: Math.round(line.opacity * 100) / 100 } : {}),
      };
      fresh.modify((list) => {
        'worklet';
        list.push({ seq: line.seq, stroke });
        return list;
      });
      live.set({ ...line, seq: 0 });
      liveP.set([]);
      liveF.set([]);
      scheduleOnRN(bridge.stroke, stroke, line.seq);
    }
  }

  /** What the pointer had started goes (it was half of a pinch, say, or the system took it back). */
  function dropWrite() {
    'worklet';
    const m = mode.get();
    mode.set(IDLE);
    writer.set(-1);
    if (m === ERASE) {
      cursor.set({ x: 0, y: 0, kind: NO_CURSOR });
      scheduleOnRN(bridge.eraseCancel);
    } else if (m === DRAG) {
      dragX.set(0);
      dragY.set(0);
    } else if (m === LASSO) {
      lasso.set([]);
    } else if (m === DRAW) {
      live.set({ ...live.get(), seq: 0 });
      liveP.set([]);
      liveF.set([]);
      scheduleOnRN(bridge.stopHold);
    }
  }

  /** Held still: straightens the line being drawn, if it is nearly straight already. */
  function straighten(id: number) {
    'worklet';
    const line = live.get();
    if (line.seq !== id || line.straight || mode.get() !== DRAW) return;
    const p = straightLine(liveP.get());
    if (!p) return;
    live.set({ ...line, straight: true });
    liveP.set(p);
    if (line.pressured) {
      const f = liveF.get();
      liveF.set([f[0], f[f.length - 1]]);
    }
  }

  // Writing: a pen always; a finger unless only the pen writes or a pen is near.
  const write = usePanGesture({
    enabled: drawing,
    minDistance: 0,
    onTouchesDown: (e) => {
      'worklet';
      const touch = e.changedTouches[0];
      if (!touch) return;
      if (writer.get() < 0 && mode.get() === IDLE) {
        writer.set(touch.id);
        start.set({ x: touch.absoluteX, y: touch.absoluteY });
        travel.set(0);
        return;
      }
      // While a pen writes, other touches are the hand holding it.
      if (mode.get() === IDLE || writerPen.get()) return;
      // A second finger while a finger writes: soon after the first, a pinch (or a tap with two
      // fingers) is starting, and the line goes; later it is more likely a palm, and the line ends.
      if (travel.get() < PINCH_SLOP) dropWrite();
      else endWrite();
      GestureStateManager.fail(e.handlerTag);
    },
    onBegin: (e) => {
      'worklet';
      // Only a pen reports its pressure.
      const pen = !!e.stylusData;
      if (!pen && (penOnly.get() || penNear.get() || Date.now() - penUpAt.get() < AFTER_PEN)) {
        GestureStateManager.fail(e.handlerTag);
        return;
      }
      if (scaleNow.get() <= 0) {
        GestureStateManager.fail(e.handlerTag);
        return;
      }
      if (pen) scheduleOnRN(bridge.sawPen);
      writerPen.set(pen);
      const at = pagePoint(e.x, e.y);
      begin(at.x, at.y, pen ? pressureOf(e.stylusData.pressure) : 0);
    },
    onUpdate: (e) => {
      'worklet';
      if (writerPen.get() && e.stylusData) pressure.set(pressureOf(e.stylusData.pressure));
    },
    onTouchesMove: (e) => {
      'worklet';
      const id = writer.get();
      if (id < 0 || mode.get() === IDLE) return;
      // The pointer writing, wherever any other touches are.
      for (const touch of e.allTouches) {
        if (touch.id !== id) continue;
        const from = start.get();
        travel.set(Math.max(travel.get(), Math.hypot(touch.absoluteX - from.x, touch.absoluteY - from.y)));
        const at = pagePoint(touch.x, touch.y);
        moveTo(at.x, at.y);
        return;
      }
    },
    onTouchesUp: (e) => {
      'worklet';
      const id = writer.get();
      if (id < 0 || !e.changedTouches.some((touch) => touch.id === id)) return;
      if (writerPen.get()) penUpAt.set(Date.now());
      endWrite();
      // A hand still resting on the page writes nothing; the pen coming down again starts afresh.
      if (e.numberOfTouches > 0) GestureStateManager.fail(e.handlerTag);
    },
    onTouchesCancel: () => {
      'worklet';
      if (mode.get() !== IDLE) dropWrite();
    },
    onFinalize: () => {
      'worklet';
      if (mode.get() !== IDLE) dropWrite();
      writer.set(-1);
    },
  });

  // Once only the pen writes, one finger scrolls (never the hand holding a pen).
  const scroll = usePanGesture({
    enabled: drawing && editor.penOnly.on,
    minDistance: FINGER_SLOP,
    maxPointers: 1,
    onBegin: (e) => {
      'worklet';
      if (e.stylusData || penNear.get() || (mode.get() !== IDLE && writerPen.get()) || Date.now() - penUpAt.get() < AFTER_PEN) {
        GestureStateManager.fail(e.handlerTag);
      }
    },
    onActivate: (e) => {
      'worklet';
      scheduleOnRN(bridge.fingerScroll, 0, e.absoluteX, e.absoluteY, Date.now());
    },
    onUpdate: (e) => {
      'worklet';
      scheduleOnRN(bridge.fingerScroll, 1, e.absoluteX, e.absoluteY, Date.now());
    },
    onDeactivate: (e) => {
      'worklet';
      scheduleOnRN(bridge.fingerScroll, e.canceled ? 3 : 2, e.absoluteX, e.absoluteY, Date.now());
    },
  });

  // Two fingers zoom and move around (not a palm and the pen in it).
  const zooming = usePinchGesture({
    onActivate: (e) => {
      'worklet';
      if (penNear.get() || (mode.get() !== IDLE && writerPen.get())) {
        GestureStateManager.fail(e.handlerTag);
        return;
      }
      if (mode.get() !== IDLE) dropWrite();
      pinching.set(true);
      scheduleOnRN(bridge.pinchStart, e.focalX, e.focalY);
    },
    onUpdate: (e) => {
      'worklet';
      if (pinching.get()) scheduleOnRN(bridge.pinchMove, e.scale, e.focalX, e.focalY);
    },
    onFinalize: () => {
      'worklet';
      if (!pinching.get()) return;
      pinching.set(false);
      scheduleOnRN(bridge.pinchEnd);
    },
  });

  // A quick tap with two fingers undoes; with three, redoes.
  const fingerTap = useTapGesture({
    enabled: !typing,
    minPointers: 2,
    maxDuration: TAP_TIME,
    maxDistance: FINGER_SLOP,
    onTouchesDown: (e) => {
      'worklet';
      fingers.set(Math.max(fingers.get(), e.numberOfTouches));
    },
    onActivate: () => {
      'worklet';
      // The hand holding a pen isn't asking to undo.
      if (penNear.get() || Date.now() - penUpAt.get() < 1000) return;
      scheduleOnRN(fingers.get() >= 3 ? bridge.redo : bridge.undo);
    },
    onFinalize: () => {
      'worklet';
      fingers.set(0);
    },
  });

  // With the Text tool, a tap types: in the text tapped, or in a new one there.
  const textTap = useTapGesture({
    enabled: tool === 'text' && !typing,
    maxDuration: TEXT_TAP_TIME,
    maxDistance: FINGER_SLOP,
    onActivate: (e) => {
      'worklet';
      const k = scaleNow.get();
      if (k > 0) scheduleOnRN(bridge.textTap, e.x / k, e.y / k);
    },
  });

  /** A pointer hovering over the page: a pen shows where it would write (or erase). */
  function hovered(type: PointerType, px: number, py: number) {
    'worklet';
    if (type !== PointerType.STYLUS) return;
    penNear.set(true);
    if (mode.get() !== IDLE || scaleNow.get() <= 0) return;
    const t = toolNow.get();
    const at = pagePoint(px, py);
    cursor.set({ x: at.x, y: at.y, kind: t === 'eraser' ? ERASER : t === 'pen' || t === 'highlighter' ? TIP : NO_CURSOR });
  }

  const hover = useHoverGesture({
    onActivate: (e) => {
      'worklet';
      hovered(e.pointerType, e.x, e.y);
    },
    onUpdate: (e) => {
      'worklet';
      hovered(e.pointerType, e.x, e.y);
    },
    onFinalize: () => {
      'worklet';
      penNear.set(false);
      if (mode.get() === IDLE) cursor.set({ x: 0, y: 0, kind: NO_CURSOR });
    },
  });

  const gestures = useSimultaneousGestures(write, scroll, zooming, fingerTap, textTap, hover);

  // --- What the canvas draws (UI thread) ---

  const rootTransform = useDerivedValue<Transforms3d>(() => [
    { translateX: -winX.get() },
    { translateY: -winY.get() },
    { scale: scaleNow.get() },
  ]);
  const dragTransform = useDerivedValue<Transforms3d>(() => [{ translateX: dragX.get() }, { translateY: dragY.get() }]);
  // The selection's box goes while a new loop is drawn.
  const boxOpacity = useDerivedValue(() => (mode.get() === LASSO ? 0 : 1));
  const lassoPath = useDerivedValue(() => {
    const p = lasso.get();
    const builder = Skia.PathBuilder.Make();
    if (p.length >= 2) {
      builder.moveTo(p[0], p[1]);
      for (let i = 2; i + 1 < p.length; i += 2) builder.lineTo(p[i], p[i + 1]);
    }
    return builder.detach();
  });
  const cursorX = useDerivedValue(() => cursor.get().x);
  const cursorY = useDerivedValue(() => cursor.get().y);
  const tipRadius = useDerivedValue(() => (cursor.get().kind === TIP ? Math.max(1.5, sizeNow.get() / 2) : 0));
  const tipColor = useDerivedValue(() => (toolNow.get() === 'highlighter' ? highlighterColor.get() : penColor.get()));
  const tipOpacity = useDerivedValue(() =>
    toolNow.get() === 'highlighter'
      ? opacityOf(true, undefined, highlighterOpacity.get())
      : opacityOf(false, penKind.get(), penOpacity.get()),
  );
  const eraserRadius = useDerivedValue(() => (cursor.get().kind === ERASER ? sizeNow.get() : 0));

  // Highlighter lines finished but not yet in the page's picture, and the one being drawn.
  const freshHighlights = useDerivedValue(() => {
    const recorder = Skia.PictureRecorder();
    const canvas = recorder.beginRecording(pictureRoom(heightNow.get()));
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    paint.setStyle(PaintStyle.Stroke);
    paint.setStrokeCap(StrokeCap.Round);
    paint.setStrokeJoin(StrokeJoin.Round);
    for (const item of fresh.get()) {
      if (!item.stroke.h) continue;
      paint.setColor(Skia.Color(item.stroke.c));
      paint.setAlphaf(opacityOf(true, undefined, item.stroke.o));
      paint.setStrokeWidth(item.stroke.w);
      canvas.drawPath(centerSkPath(item.stroke.p), paint);
    }
    const line = live.get();
    if (line.seq > 0 && line.highlighter) {
      paint.setColor(Skia.Color(line.color));
      paint.setAlphaf(opacityOf(true, undefined, line.opacity));
      paint.setStrokeWidth(line.width);
      canvas.drawPath(centerSkPath(liveP.get()), paint);
    }
    return recorder.finishRecordingAsPicture();
  });

  // Pen lines finished but not yet in the page's picture, and the one being drawn.
  const freshLines = useDerivedValue(() => {
    const recorder = Skia.PictureRecorder();
    const canvas = recorder.beginRecording(pictureRoom(heightNow.get()));
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    for (const item of fresh.get()) {
      const s = item.stroke;
      if (s.h) continue;
      paint.setColor(Skia.Color(s.c));
      paint.setAlphaf(opacityOf(false, s.k, s.o));
      canvas.drawPath(outlineSkPath(penOutline(s.p, s.f, s.w, true, s.k ?? 'fountain')), paint);
    }
    const line = live.get();
    const p = liveP.get();
    if (line.seq > 0 && !line.highlighter && p.length >= 2) {
      paint.setColor(Skia.Color(line.color));
      paint.setAlphaf(opacityOf(false, line.kind, line.opacity));
      canvas.drawPath(
        outlineSkPath(penOutline(p, line.pressured ? liveF.get() : null, line.width, false, line.kind)),
        paint,
      );
    }
    return recorder.finishRecordingAsPicture();
  });

  const windowStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: winX.get() }, { translateY: winY.get() }],
  }));

  // --- JavaScript side ---

  function stopHold() {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  }

  function stopGlide() {
    if (glide.current !== null) cancelAnimationFrame(glide.current);
    glide.current = null;
  }

  /** Scrolls the page sideways in its frame, and the screen up or down (pixels). */
  function scrollPage(dx: number, dy: number) {
    if (dx !== 0) {
      const x = Math.min(Math.max(0, pageWidth - frame), Math.max(0, acrossX.current + dx));
      if (x !== acrossX.current) {
        acrossX.current = x;
        acrossMovedAt.current = Date.now();
        across.current?.scrollTo({ x, animated: false });
      }
    }
    if (dy !== 0) pageScroll?.scrollBy(dy);
  }

  /** After a flick, the page keeps scrolling and slows down (speeds in pixels per ms). */
  function startGlide(vx0: number, vy0: number) {
    stopGlide();
    let vx = vx0;
    let vy = vy0;
    if (Math.hypot(vx, vy) < 0.3) return;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(32, now - last);
      last = now;
      handlersNow()?.scrollPage(-vx * dt, -vy * dt);
      const decay = Math.pow(0.95, dt / 16);
      vx *= decay;
      vy *= decay;
      glide.current = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : null;
    };
    glide.current = requestAnimationFrame(step);
  }

  /** After the page has changed size: keeps the spot being zoomed where it was. */
  function keepPlace() {
    if (zoom === shownZoom.current) return;
    const ratio = zoom / shownZoom.current;
    shownZoom.current = zoom;
    // Zoomed with the buttons: keep the middle of the frame and the top of the screen in place.
    const by = pinchScroll.current ?? {
      dx: (acrossX.current + frame / 2) * (ratio - 1),
      dy: Math.max(0, (pageScroll?.offset() ?? 0) - top.current) * (ratio - 1),
    };
    pinchScroll.current = null;
    requestAnimationFrame(() => handlersNow()?.scrollPage(by.dx, by.dy));
  }

  /** Moves the canvas, if need be, to cover the part of the page on screen. */
  function placeWindow(offset = pageScroll?.offset() ?? 0) {
    if (!ready) return;
    const x = fitWindow(place.current.x, winW, pageWidth, acrossX.current, acrossX.current + frame);
    const y = fitWindow(place.current.y, winH, pageHeight, offset - top.current, offset - top.current + screenHeight);
    if (x === place.current.x && y === place.current.y) return;
    place.current = { x, y };
    winX.set(x);
    winY.set(y);
  }

  /** Rubs out along the way from where the eraser was to where it is now, so a quick swipe misses nothing. */
  function flushErase() {
    if (eraseFrame.current !== null) cancelAnimationFrame(eraseFrame.current);
    eraseFrame.current = null;
    const e = erasing.current;
    const to = e?.to;
    if (!e || !to) return;
    e.to = null;
    const step = Math.max(2, editor.size / 2);
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - e.x, to.y - e.y) / step));
    let now = e.now;
    for (let i = 1; i <= steps; i++) {
      now = eraseAt(now, e.x + ((to.x - e.x) * i) / steps, e.y + ((to.y - e.y) * i) / steps, editor.size, editor.eraseWhole);
    }
    e.x = to.x;
    e.y = to.y;
    if (now !== e.now) {
      e.now = now;
      editor.preview(now);
    }
  }

  const handlers: PageHandlers = {
    sawPen: () => editor.penOnly.sawPen(),
    stroke: (stroke, id) => {
      stopHold();
      editor.addStroke(stroke);
      setHandled(id);
    },
    armHold: (id) => {
      stopHold();
      holdTimer.current = setTimeout(() => {
        holdTimer.current = null;
        scheduleOnUI(straighten, id);
      }, HOLD_TO_STRAIGHTEN);
    },
    stopHold,
    eraseStart: (x, y) => {
      const page = editor.page();
      erasing.current = { before: page, now: page, x, y, to: { x, y } };
      flushErase();
    },
    eraseMove: (x, y) => {
      const e = erasing.current;
      if (!e) return;
      e.to = { x, y };
      // Once a frame at most: rubbing out redraws the page.
      if (eraseFrame.current === null) eraseFrame.current = requestAnimationFrame(() => handlersNow()?.flushErase());
    },
    eraseEnd: () => {
      flushErase();
      const e = erasing.current;
      erasing.current = null;
      if (e && e.now !== e.before) editor.remember(e.before);
    },
    eraseCancel: () => {
      if (eraseFrame.current !== null) cancelAnimationFrame(eraseFrame.current);
      eraseFrame.current = null;
      const e = erasing.current;
      erasing.current = null;
      if (e && e.now !== e.before) editor.preview(e.before);
    },
    lassoEnd: (points) => {
      const page = editor.page();
      const b = strokesBounds([{ c: '', w: 0, p: points }]);
      // A tap (or a very small loop) picks what is under it: typed text first (it is on top), then a line.
      if (!b || Math.max(b.right - b.left, b.bottom - b.top) < 16) {
        const text = textAt(page, points[0], points[1], TEXT_REACH);
        if (text >= 0) return editor.select([], [text]);
        const hit = strokeAt(page, points[0], points[1], 16);
        return editor.select(hit >= 0 ? [hit] : []);
      }
      editor.select(strokesInLasso(page, points), textsInLasso(page, points));
    },
    dragEnd: (dx, dy) => editor.moveSelection(dx, dy),
    fingerScroll: (phase, x, y, time) => {
      const f = finger.current;
      if (phase === 0) {
        stopGlide();
        finger.current = { x, y, t: time, vx: 0, vy: 0 };
        return;
      }
      if (phase === 1) {
        const dx = x - f.x;
        const dy = y - f.y;
        const dt = Math.max(1, time - f.t);
        finger.current = { x, y, t: time, vx: 0.8 * (dx / dt) + 0.2 * f.vx, vy: 0.8 * (dy / dt) + 0.2 * f.vy };
        scrollPage(-dx, -dy);
        return;
      }
      // Still moving when lifted: glide on.
      if (phase === 2 && time - f.t < 60) startGlide(f.vx, f.vy);
    },
    pinchStart: (x, y) => {
      stopGlide();
      const next = { focusX: x, focusY: y, startX: x, startY: y, ratio: 1, dx: 0, dy: 0 };
      pinch.current = next;
      setPreview(next);
    },
    pinchMove: (ratio, x, y) => {
      const from = pinch.current;
      if (!from) return;
      const next = { ...from, ratio: clampZoom(zoom * ratio) / zoom, dx: x - from.startX, dy: y - from.startY };
      pinch.current = next;
      setPreview(next);
    },
    pinchEnd: () => {
      const done = pinch.current;
      pinch.current = null;
      setPreview(null);
      if (!done) return;
      const next = clampZoom(zoom * done.ratio);
      const ratio = next / zoom;
      const by = { dx: done.focusX * (ratio - 1) - done.dx, dy: done.focusY * (ratio - 1) - done.dy };
      // Two fingers moved without spreading: just scroll.
      if (next === zoom) return scrollPage(by.dx, by.dy);
      pinchScroll.current = by;
      setZoom(next);
    },
    undo: () => editor.undo(),
    redo: () => editor.redo(),
    textTap: (x, y) => {
      if (Date.now() - typingDone.current < AFTER_TYPING || editor.typingIndex >= 0) return;
      const page = editor.page();
      const hit = textAt(page, x, y, TEXT_REACH);
      const boxTop = hit >= 0 ? textsOf(page)[hit].y : textPlacement(page, x, y, TEXT_SIZES[editor.textSizeIndex]).y;
      editor.beginText(hit >= 0 ? hit : { x, y });
      // Keep the box above where the keyboard comes up (and below the toolbar).
      const onScreen = top.current + boxTop * scale - (pageScroll?.offset() ?? 0);
      if (onScreen < screenHeight * 0.15 || onScreen > screenHeight * 0.4) pageScroll?.scrollBy(onScreen - screenHeight * 0.25);
    },
    placeWindow,
    scrollPage,
    flushErase,
  };

  useLayoutEffect(() => {
    setHandlers(handlers);
  });

  // The newest pictures of the page go up together with dropping the lines drawn on their own
  // that they now have, and with putting a moved selection back where the picture has it.
  useLayoutEffect(() => {
    const { highlights, lines, texts, chosen } = layers;
    const upTo = handled;
    scheduleOnUI(() => {
      'worklet';
      highlightsPicture.set(highlights);
      linesPicture.set(lines);
      textsPicture.set(texts);
      chosenPicture.set(chosen);
      dragX.set(0);
      dragY.set(0);
      const list = fresh.get();
      if (list.some((item) => item.seq <= upTo)) fresh.set(list.filter((item) => item.seq > upTo));
    });
  }, [layers, handled, highlightsPicture, linesPicture, textsPicture, chosenPicture, dragX, dragY, fresh]);

  useLayoutEffect(() => {
    handlersNow()?.placeWindow();
  }, [handlersNow, winW, winH, pageWidth, pageHeight]);

  useEffect(() => pageScroll?.subscribe((offset) => handlersNow()?.placeWindow(offset)), [handlersNow, pageScroll]);

  // A new tool: the eraser's circle (or the pen's dot) from the last one goes.
  useEffect(() => {
    cursor.set({ x: 0, y: 0, kind: NO_CURSOR });
  }, [tool, cursor]);

  useEffect(
    () => () => {
      handlersNow()?.stopHold();
      if (eraseFrame.current !== null) cancelAnimationFrame(eraseFrame.current);
      if (glide.current !== null) cancelAnimationFrame(glide.current);
    },
    [handlersNow],
  );

  const total = ink.strokes.length;
  const textCount = textsOf(ink).length;
  const selectedCount = selection.length + textSelection.length;
  const written =
    total === 0 && textCount === 0
      ? 'Nothing written yet.'
      : `${total} ${total === 1 ? 'line' : 'lines'} written${textCount > 0 ? `, ${textCount} typed` : ''}.`;

  return (
    <View
      className="gap-2"
      onLayout={(e: LayoutChangeEvent) => {
        top.current = e.nativeEvent.layout.y;
        handlersNow()?.placeWindow();
      }}
    >
      <GestureHandlerRootView style={{ width: '100%' }}>
        <View onLayout={(e: LayoutChangeEvent) => setFrame(e.nativeEvent.layout.width)}>
          <ScrollView
            ref={across}
            horizontal
            // While writing, touches on the page write (and once only the pen writes, fingers
            // scroll it themselves); with the hand and Text tools, it scrolls.
            scrollEnabled={!drawing && !preview}
            onScroll={(e) => {
              // Its own scrolling's events come late: until they stop, the page keeps count.
              if (Date.now() - acrossMovedAt.current > OWN_SCROLL) acrossX.current = e.nativeEvent.contentOffset.x;
              handlersNow()?.placeWindow();
            }}
            scrollEventThrottle={16}
            contentContainerStyle={{ flexGrow: 1 }}
            keyboardShouldPersistTaps="handled"
          >
            <GestureDetector gesture={gestures}>
              <View
                onLayout={() => keepPlace()}
                accessibilityLabel={`Handwriting page. ${written}${selectedCount > 0 ? ` ${selectedCount} selected.` : ''}`}
                className="overflow-hidden rounded-xl border border-line"
                style={{ width: frame > 0 ? pageWidth : '100%', height: pageHeight || 300, backgroundColor: PAPER_COLORS.sheet }}
              >
                <View
                  pointerEvents="box-none"
                  style={[
                    { position: 'absolute', left: 0, top: 0, width: pageWidth, height: pageHeight },
                    // While pinching, the page is only stretched; it is drawn again at the end.
                    preview
                      ? {
                          transformOrigin: `${preview.focusX}px ${preview.focusY}px`,
                          transform: [{ translateX: preview.dx }, { translateY: preview.dy }, { scale: preview.ratio }],
                        }
                      : null,
                  ]}
                >
                  {ready ? (
                    <Animated.View
                      pointerEvents="none"
                      style={[{ position: 'absolute', left: 0, top: 0, width: winW, height: winH }, windowStyle]}
                    >
                      <Canvas style={{ width: winW, height: winH }}>
                        <Group transform={rootTransform}>
                          <Picture picture={paper} />
                          <Picture picture={highlightsPicture} />
                          <Picture picture={freshHighlights} />
                          <Picture picture={linesPicture} />
                          <Picture picture={freshLines} />
                          <Picture picture={textsPicture} />
                          <Group transform={dragTransform}>
                            <Picture picture={chosenPicture} />
                            {layers.box ? (
                              <RoundedRect
                                x={layers.box.left}
                                y={layers.box.top}
                                width={layers.box.right - layers.box.left}
                                height={layers.box.bottom - layers.box.top}
                                r={8 / scale}
                                style="stroke"
                                strokeWidth={1.5 / scale}
                                color={colors.primary}
                                opacity={boxOpacity}
                              >
                                <DashPathEffect intervals={[6 / scale, 4 / scale]} />
                              </RoundedRect>
                            ) : null}
                          </Group>
                          <Path
                            path={lassoPath}
                            style="stroke"
                            strokeWidth={2 / scale}
                            strokeCap="round"
                            strokeJoin="round"
                            color={colors.primary}
                            opacity={0.7}
                          />
                          <Circle cx={cursorX} cy={cursorY} r={tipRadius} color={tipColor} opacity={tipOpacity} />
                          <Circle cx={cursorX} cy={cursorY} r={eraserRadius} color="rgba(255,255,255,0.5)" />
                          <Circle
                            cx={cursorX}
                            cy={cursorY}
                            r={eraserRadius}
                            style="stroke"
                            strokeWidth={1.5 / scale}
                            color={colors.muted}
                          />
                        </Group>
                      </Canvas>
                    </Animated.View>
                  ) : null}
                  {typed && scale > 0 ? (
                    <TypingBox
                      key={typingIndex}
                      editor={editor}
                      text={typed}
                      scale={scale}
                      onDone={() => {
                        typingDone.current = Date.now();
                      }}
                    />
                  ) : null}
                </View>
              </View>
            </GestureDetector>
          </ScrollView>
        </View>
      </GestureHandlerRootView>

      {editor.full ? (
        <Text className="px-1 text-center text-sm font-semibold text-alert">
          This note is full. Start a new handwritten note to keep writing.
        </Text>
      ) : null}

      <View className="flex-row justify-center gap-2">
        {editor.canAddSpace ? <PageButton icon="arrow-expand-down" label="More space" onPress={editor.addSpace} /> : null}
        {editor.canTrim ? <PageButton icon="arrow-collapse-up" label="Trim empty space" onPress={editor.trim} /> : null}
      </View>
    </View>
  );
}

/** Height of the row of buttons on a box being typed in. */
const TYPING_BUTTONS = 44;

/**
 * The box being typed in, where its text is on the page and the size it is drawn there. The
 * lines are taken as the phone shows them (the same font, size and width), so the text wraps the
 * same way wherever the page is drawn.
 */
function TypingBox({ editor, text, scale, onDone }: { editor: InkEditor; text: InkText; scale: number; onDone: () => void }) {
  const colors = useColors();
  const [draft, setDraft] = useState(text.t);
  const draftRef = useRef(text.t);
  // Done (with ✓, the bin, or by typing elsewhere): later events from the box change nothing.
  const finished = useRef(false);
  useEffect(
    () => () => {
      finished.current = true;
    },
    [],
  );

  const fontSize = text.s * scale;
  const lineHeight = textLineHeight(text.s) * scale;
  const width = textWrapWidth(text.x) * scale;
  const look = {
    fontFamily: PHONE_FONT,
    fontSize,
    lineHeight,
    color: text.c,
    padding: 0,
    margin: 0,
    includeFontPadding: false,
  } as const;
  // Near the top of the page, the buttons go under the box.
  const above = text.y * scale >= TYPING_BUTTONS;

  function change(next: string) {
    if (finished.current) return;
    draftRef.current = next;
    setDraft(next);
    editor.editText(next ? { t: next } : { t: '', l: [''], w: 0 });
  }

  /** The lines as the phone shows them, from a copy of the text laid out the same way. */
  function measured(e: TextLayoutEvent) {
    const now = draftRef.current;
    if (finished.current || !now) return;
    const { lines } = e.nativeEvent;
    const joined = lines.map((line) => line.text).join('');
    // Lines worked out for an older version of the text.
    if (joined !== now && joined !== `${now}\n`) return;
    editor.editText({
      l: lines.map((line) => line.text.replace(/\n$/, '')),
      w: Math.round(Math.max(0, ...lines.map((line) => line.width)) / scale),
    });
  }

  function finish() {
    if (finished.current) return;
    finished.current = true;
    onDone();
    editor.finishTyping({ t: draftRef.current });
  }

  function remove() {
    if (finished.current) return;
    finished.current = true;
    onDone();
    editor.deleteText();
  }

  const buttons = (
    <View className="flex-row justify-end gap-2" style={{ height: TYPING_BUTTONS, alignItems: 'center' }}>
      <Pressable
        onPress={remove}
        accessibilityRole="button"
        accessibilityLabel="Delete this text"
        className="h-9 w-9 items-center justify-center rounded-full border border-line bg-card active:bg-surface"
      >
        <MaterialCommunityIcons name="delete-outline" size={20} color={colors.alert} />
      </Pressable>
      <Pressable
        onPress={finish}
        accessibilityRole="button"
        accessibilityLabel="Done typing"
        className="h-9 w-9 items-center justify-center rounded-full bg-primary active:opacity-80"
      >
        <MaterialCommunityIcons name="check" size={20} color={colors.white} />
      </Pressable>
    </View>
  );

  return (
    <View
      pointerEvents="box-none"
      style={{ position: 'absolute', left: text.x * scale, top: text.y * scale - (above ? TYPING_BUTTONS : 0), width }}
    >
      {above ? buttons : null}
      <View>
        <TextInput
          value={draft}
          onChangeText={change}
          onBlur={finish}
          multiline
          autoFocus
          maxLength={MAX_TEXT_LENGTH}
          scrollEnabled={false}
          allowFontScaling={false}
          textBreakStrategy="simple"
          underlineColorAndroid="transparent"
          cursorColor={text.c}
          placeholder="Type here"
          placeholderTextColor={colors.faint}
          accessibilityLabel="Text on the page"
          style={[look, { width, minHeight: lineHeight, textAlignVertical: 'top' }]}
        />
        {/* A copy laid out the same way, to read where its lines break. */}
        <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width, opacity: 0 }}>
          <Text
            onTextLayout={measured}
            allowFontScaling={false}
            textBreakStrategy="simple"
            android_hyphenationFrequency="none"
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            style={[look, { width }]}
          >
            {draft}
          </Text>
        </View>
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: -6,
            top: -4,
            right: -6,
            bottom: -4,
            borderWidth: 1.5,
            borderStyle: 'dashed',
            borderColor: colors.primary,
            borderRadius: 6,
          }}
        />
      </View>
      {above ? null : buttons}
    </View>
  );
}

import * as Clipboard from 'expo-clipboard';
import { router, Stack } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useKeyboardOverlap } from '@/components/notes/editor/use-keyboard-overlap';
import { type InkEditor, useInkEditor } from '@/components/notes/handwriting';
import { InkToolbar, InkTray, type InkShapes, type PagePicker, type ShapeKind, type ShapeStyle } from '@/components/notes/ink-toolbar';
import { RichTypingBox, type RichInkText, type RichTypingEditor } from '@/components/notes/rich-typing-box';
import { argbHex } from '@/lib/color';
import { MAX_TEXTS, TEXT_SIZES, textPlacement, withTexts, type PenKind } from '@/lib/ink';
import { withRichLines } from '@/lib/ink-rich-text';

import {
  type InkCamera,
  type InkCanvasBrush,
  type InkCanvasHandle,
  type InkCanvasTool,
  type InkSelectionEvent,
  type InkStatsEvent,
  type InkTextTapEvent,
  InkCanvasView,
} from '../../../modules/ink-canvas';

/**
 * The text being typed in: its id on the native page (0: a new one), the text, and where the page
 * is. It is written like a plain note (headings, lists, bold…) and the page draws it formatted.
 */
type Typing = { id: number; text: RichInkText; camera: InkCamera };

/** A tap this soon (ms) after typing stopped is the one that stopped it (as on the Skia page). */
const AFTER_TYPING = 400;

/** How solid a shape's fill is until another is chosen: light enough to write on. */
const FILL_OPACITY = 0.3;

const NOTHING_SELECTED: InkSelectionEvent = { count: 0, color: '', shapes: 0, fillable: 0, cornered: 0, fill: '', fillOpacity: 0, corner: 0 };

/**
 * URL: /dev/ink-poc — the test screen of the native handwriting page (the proof of concept in
 * docs/handwriting/NATIVE_INK_ASSESSMENT.md). Nothing written here is saved. Only Android
 * development and preview builds have the page; elsewhere the screen says so.
 */
export default function InkPocScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Native ink test' }} />
      {InkCanvasView ? <InkPoc Canvas={InkCanvasView} /> : <Missing />}
    </>
  );
}

function Missing() {
  return (
    <View className="flex-1 items-center justify-center gap-4 bg-page p-8">
      <Text className="text-center text-base text-ink">
        This build doesn’t have the native handwriting page. It comes with the Android development build made for the
        proof of concept.
      </Text>
      <Pressable
        onPress={() => router.back()}
        accessibilityRole="button"
        className="rounded-2xl bg-primary px-5 py-3 active:opacity-80"
      >
        <Text className="font-bold text-white">Back</Text>
      </Pressable>
    </View>
  );
}

const PEN_BRUSH: Record<PenKind, InkCanvasBrush> = { fountain: 'fountain', ball: 'ballpoint', pencil: 'pencil' };

/** The eraser's radius for the pen's own eraser (its end or button) while another tool is chosen. */
const PEN_ERASER = 16;

type Canvas = NonNullable<typeof InkCanvasView>;

function InkPoc({ Canvas }: { Canvas: Canvas }) {
  const insets = useSafeAreaInsets();
  const editor = useInkEditor();
  const page = useRef<InkCanvasHandle>(null);
  const [lines, setLines] = useState(0);
  const [history, setHistory] = useState({ canUndo: false, canRedo: false });
  const [stats, setStats] = useState<InkStatsEvent | null>(null);
  const [results, setResults] = useState<string[]>([]);
  const [panel, setPanel] = useState(true);
  const [stock, setStock] = useState(false);
  const [cache, setCache] = useState(true);
  const [prediction, setPrediction] = useState(true);
  // What the native selection holds (how many things, its shapes' look); the lines themselves stay on the native side.
  const [selection, setSelection] = useState<InkSelectionEvent>(NOTHING_SELECTED);
  const selected = selection.count;
  // The shape tool belongs to this page only: it draws with the pen chosen in the tray.
  const [shapeOn, setShapeOn] = useState(false);
  const [shapeKind, setShapeKind] = useState<ShapeKind>('rectangle');
  // The fill chosen last ('' none): new shapes get it too.
  const [shapeFill, setShapeFill] = useState({ color: '', opacity: FILL_OPACITY });
  // The colour given to selected shapes last: new shapes get it too, until the pen's colour changes.
  const [shapeColor, setShapeColor] = useState<{ color: string; overPen: string } | null>(null);
  // The eyedropper: waiting for a touch on the page, and what to tell when it comes.
  const [picking, setPicking] = useState(false);
  const pickDone = useRef<((color: string) => void) | null>(null);
  // Typing: React Native's typing box over the page; the native page keeps and draws the texts.
  const [typing, setTypingState] = useState<Typing | null>(null);
  const typingRef = useRef<Typing | null>(null);
  const typingDone = useRef(0);
  const setTyping = (next: Typing | null) => {
    typingRef.current = next;
    setTypingState(next);
  };
  // The keyboard toolbar of the box sits on the keyboard, over the bottom of the page.
  const keyboard = useKeyboardOverlap();
  const [areaHeight, setAreaHeight] = useState(0);
  const typingEditor: RichTypingEditor = {
    editText: (change) => {
      const now = typingRef.current;
      if (now) setTyping({ ...now, text: { ...now.text, ...change } });
    },
    finishTyping: (last) => finishTyping(last),
    deleteText: () => finishTyping({ t: '' }),
  };

  /**
   * Gives the text back to the page (empty: deleted, or never made), with its lines to draw
   * however typing stopped: ✓, a tap elsewhere, another tool, undo.
   */
  function finishTyping(last?: Partial<RichInkText>) {
    const now = typingRef.current;
    if (!now) return;
    setTyping(null);
    typingDone.current = Date.now();
    const text = { ...now.text, ...last };
    void page.current?.finishTextEdit(now.id, { ...text, ...withRichLines(text.t) });
  }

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
    if (tap.texts >= MAX_TEXTS) return;
    const s = TEXT_SIZES[editor.textSizeIndex];
    const at = textPlacement({ ...editor.ink, height: tap.camera.pageHeight }, tap.x, tap.y, s);
    setTyping({ id: 0, text: { ...at, w: 0, s, c: editor.textColor, t: '', l: [''] }, camera: tap.camera });
    void page.current?.beginTextEdit(0);
  }

  const shapes: InkShapes = {
    on: shapeOn,
    kind: shapeKind,
    toggle: () => {
      if (!shapeOn && editor.tool !== 'pen') editor.setTool('pen');
      setShapeOn(!shapeOn);
    },
    choose: setShapeKind,
  };

  // The selection's colour, and its shapes' fill and corners, set from the tray's bubble.
  const shapeStyle: ShapeStyle | null =
    selection.count > 0
      ? {
          color: selection.color,
          setColor: (color) => {
            if (selection.shapes > 0) setShapeColor({ color, overPen: editor.penColor });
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

  // The app's toolbar and tray, working the native page: undo, redo and clear go to it.
  const tools: InkEditor = {
    ...editor,
    canUndo: history.canUndo || typing !== null,
    canRedo: history.canRedo,
    // Typing is finished first (it becomes a step of its own), as on the regular page.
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
      await page.current?.clear();
    },
    // The toolbar's text colour and sizes read and change the text being typed in.
    canType: true,
    ink: typing ? withTexts(editor.ink, [typing.text]) : editor.ink,
    typingIndex: typing ? 0 : -1,
    setTextColor: (color) => {
      editor.setTextColor(color);
      typingEditor.editText({ c: color });
    },
    setTextSize: (index) => {
      editor.setTextSize(index);
      typingEditor.editText({ s: TEXT_SIZES[index] });
    },
    // The tray's lasso bubble counts and works the native page's selection.
    selection: Array.from({ length: selected }, (_, i) => i),
    textSelection: [],
    duplicateSelection: () => void page.current?.duplicateSelection(),
    deleteSelection: () => void page.current?.deleteSelection(),
    deselect: () => void page.current?.deselect(),
    // Any other tool (the highlighter, eraser, lasso, hand) ends the shapes; a pen keeps them.
    setTool: (next) => {
      finishTyping();
      if (next !== 'pen') setShapeOn(false);
      editor.setTool(next);
    },
  };

  const highlighter = editor.tool === 'highlighter';
  const lineColor =
    shapeOn && shapeColor && shapeColor.overPen === editor.penColor ? shapeColor.color : highlighter ? editor.highlighterColor : editor.penColor;
  const tool: InkCanvasTool = picking
    ? 'pick'
    : shapeOn
      ? 'shape'
      : editor.tool === 'eraser'
        ? 'erase'
        : editor.tool === 'select'
          ? 'select'
          : editor.tool === 'text'
            ? 'text'
            : editor.tool === 'pen' || highlighter
              ? 'draw'
              : 'pan';

  const brush: InkCanvasBrush = highlighter ? 'highlighter' : PEN_BRUSH[editor.penKind];

  // In development the page also reports to the dev server's terminal, so what the phone sees
  // can be read there without copying it off the phone.
  useEffect(() => {
    if (__DEV__) console.log('[ink-poc] opened');
  }, []);

  function onStats(event: InkStatsEvent) {
    if (event.kind === 'stats') {
      setStats(event);
      if (__DEV__) console.log(`[ink-poc] brush ${brush}, size ${editor.size}\n${describeStats(event).join('\n')}`);
      return;
    }
    if (__DEV__) console.log(`[ink-poc] ${describe(event)}`);
    setResults((list) => [describe(event), ...list].slice(0, 8));
    void page.current?.requestStats();
  }

  const report = [`${lines} lines`, ...(stats ? describeStats(stats) : []), ...results];

  return (
    <View className="flex-1 bg-page">
      <View className="bg-page px-2 py-1">
        <InkToolbar editor={tools} shapes={shapes} />
      </View>
      <View
        ref={keyboard.ref}
        collapsable={false}
        testID="ink-page-area"
        className="flex-1"
        style={{ overflow: 'hidden' }}
        onLayout={(e) => {
          setAreaHeight(e.nativeEvent.layout.height);
          keyboard.onLayout();
        }}
      >
        <Canvas
          ref={page}
          style={{ flex: 1 }}
          tool={tool}
          brush={brush}
          shape={shapeKind}
          shapeFill={shapeFill.color ? argbHex(shapeFill.color, shapeFill.opacity) : ''}
          color={lineColor}
          size={editor.tool === 'eraser' ? 3 : editor.size}
          opacity={highlighter ? editor.highlighterOpacity : editor.penOpacity}
          eraserSize={editor.tool === 'eraser' ? editor.size : PEN_ERASER}
          paper={editor.ink.paper}
          pageHeight={editor.ink.height}
          penOnly={editor.penOnly.on}
          stockBrushes={stock}
          cache={cache}
          prediction={prediction}
          onStrokesChanged={(e) => {
            setLines(e.nativeEvent.count);
            // Fresh measurements after each line, for the panel and the dev server's terminal.
            void page.current?.requestStats();
          }}
          onHistory={(e) => setHistory(e.nativeEvent)}
          onSelection={(e) => setSelection(e.nativeEvent)}
          onColorPick={(e) => {
            const done = pickDone.current;
            pickDone.current = null;
            setPicking(false);
            done?.(e.nativeEvent.color);
          }}
          onStats={(e) => onStats(e.nativeEvent)}
          onTextTap={(e) => onTextTap(e.nativeEvent)}
          onCamera={(e) => {
            const now = typingRef.current;
            if (now) setTyping({ ...now, camera: e.nativeEvent });
          }}
        />
        {panel ? (
          <View
            className="absolute left-2 right-2 top-2 rounded-2xl border border-line bg-card p-3"
            style={{ maxHeight: '48%', opacity: 0.96 }}
          >
            <View className="mb-2 flex-row items-center gap-2">
              <Text className="flex-1 text-sm font-bold text-ink">Proof of concept · AndroidX Ink</Text>
              <Chip label="Copy" onPress={() => void Clipboard.setStringAsync(report.join('\n'))} />
              <Chip label="Hide" onPress={() => setPanel(false)} />
            </View>
            <View className="flex-row flex-wrap gap-2">
              <Chip label="+2,000 lines" onPress={() => void page.current?.fill(2000)} />
              <Chip label="+5,000 lines" onPress={() => void page.current?.fill(5000)} />
              <Chip label="Save as v3" onPress={() => void page.current?.exportDraft()} />
              <Chip label="Reopen v3" onPress={() => void page.current?.reloadDraft()} />
              <Chip label="Measure" onPress={() => void page.current?.requestStats()} />
              <Chip
                label="Reset"
                onPress={() => {
                  void page.current?.resetStats();
                  setResults([]);
                  void page.current?.requestStats();
                }}
              />
            </View>
            <View className="mt-2 flex-row flex-wrap gap-2">
              <Chip label={stock ? 'Stock pens' : 'Our pens'} selected={stock} onPress={() => setStock((s) => !s)} />
              <Chip label="Recorded pictures" selected={cache} onPress={() => setCache((c) => !c)} />
              <Chip label="Prediction" selected={prediction} onPress={() => setPrediction((p) => !p)} />
            </View>
            <ScrollView className="mt-2" contentContainerClassName="gap-1">
              {report.map((line, i) => (
                <Text key={i} className="text-xs text-ink" selectable>
                  {line}
                </Text>
              ))}
            </ScrollView>
          </View>
        ) : (
          <View className="absolute right-2 top-2">
            <Chip label="Test panel" onPress={() => setPanel(true)} />
          </View>
        )}
        <InkTray
          editor={tools}
          bottom={Math.max(insets.bottom, 8) + 8}
          pens={!shapeOn}
          shapeStyle={shapeStyle}
          pagePicker={pagePicker}
        />
        {/* Over the test panel, so what is typed can be seen; its toolbar sits on the keyboard. */}
        {typing ? (
          <RichTypingBox
            key={typing.id || 'new'}
            editor={typingEditor}
            text={typing.text}
            camera={typing.camera}
            keyboard={keyboard}
            areaHeight={areaHeight}
            onDone={() => {
              typingDone.current = Date.now();
            }}
            onPen={() => tools.setTool('pen')}
            onScroll={(dy, room) => void page.current?.scrollPage(dy, room)}
            onColor={tools.setTextColor}
          />
        ) : null}
      </View>
    </View>
  );
}

function Chip({ label, selected, onPress }: { label: string; selected?: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? undefined : { selected }}
      className={`rounded-full px-3 py-1.5 active:opacity-70 ${selected ? 'bg-primary' : 'bg-line'}`}
    >
      <Text className={`text-xs font-bold ${selected ? 'text-white' : 'text-ink'}`}>{label}</Text>
    </Pressable>
  );
}

const n = (v: unknown) => (typeof v === 'number' ? Math.round(v).toLocaleString('en') : String(v));
const kb = (v: unknown) => (typeof v === 'number' ? `${(v / 1024).toFixed(1)} KB` : String(v));
const ms = (v: unknown) => `${typeof v === 'number' ? v.toFixed(v < 10 ? 1 : 0) : String(v)} ms`;

/** One line about a fill, a save, a reopen or a failure. */
function describe(e: InkStatsEvent): string {
  switch (e.kind) {
    case 'fill':
      return (
        `Filled ${n(e.lines)} lines (${n(e.points)} points): made ${ms(e.makeMs)}, shapes ${ms(e.shapeMs)} ` +
        `on ${n(e.threads)} threads, added ${ms(e.addMs)}, first frame ${ms(e.firstDrawMs)}, in all ${ms(e.totalMs)}`
      );
    case 'reload':
      return (
        `Reopened ${n(e.lines)} lines (${n(e.points)} points): read ${ms(e.parseMs)}, shapes ${ms(e.shapeMs)} ` +
        `on ${n(e.threads)} threads, first frame ${ms(e.firstDrawMs)}, in all ${ms(e.totalMs)}`
      );
    case 'export':
      return (
        `Saved ${n(e.lines)} lines, ${n(e.points)} points as v3: ${kb(e.v3Chars)}` +
        `${e.overPageLimit ? ' (over today’s 400,000-character page limit)' : ''}; ` +
        `today’s format ${kb(e.v1Chars)}, AndroidX Ink’s own ${kb(e.inkBytes)} (${kb(e.inkBase64Chars)} as text). ` +
        `Took ${ms(e.readMs)} to read, ${ms(e.encodeMs)} to write, ${ms(e.decodeMs)} to read back` +
        `${e.roundTrip ? '' : ' — READ BACK DIFFERENT'}`
      );
    case 'error':
      return `${String(e.action)} failed: ${String(e.message)}`;
    default:
      return JSON.stringify(e);
  }
}

/** The measurements as short lines. */
function describeStats(s: InkStatsEvent): string[] {
  const saved = s.brushSavedBytes as Record<string, number> | undefined;
  return [
    `Pen: ${n(s.strokes)} lines written, ${n(s.cancelled)} cancelled; pen used: ${s.stylusSeen ? 'yes' : 'no'}`,
    `Samples: ${n(s.samples)} from ${n(s.events)} touch events, ${n(s.kept)} kept ` +
      `(last line ${n(s.lastSamples)} from ${n(s.lastEvents)}, ${n(s.lastKept)} kept)`,
    `Frames writing: ${n(s.writingFrames)}, ${n(s.writingJanky)} late, worst ${ms(s.writingWorstMs)}`,
    `Frames moving the page: ${n(s.movingFrames)}, ${n(s.movingJanky)} late, worst ${ms(s.movingWorstMs)}`,
    `Frames otherwise: ${n(s.otherFrames)}, ${n(s.otherJanky)} late, worst ${ms(s.otherWorstMs)}`,
    `Page drawing: ${n(s.draws)} frames, average ${ms(s.drawAvgMs)}, worst ${ms(s.drawWorstMs)}`,
    `Recording: ${n(s.records)} chunks, average ${ms(s.recordAvgMs)}, worst ${ms(s.recordWorstMs)} ` +
      `(${n(s.recordWorstLines)} lines); ${n(s.chunks)} chunks now; pictures ${s.cache ? 'on' : 'off'}`,
    `Memory: native ${n(s.nativeHeapMb)} MB, Java ${n(s.javaHeapMb)} MB; ${n(s.lines)} lines, ${n(s.points)} points`,
    `Page ${n(s.pageHeight)} high, zoom ${String(s.zoom)}; prediction ${s.prediction ? 'on' : 'off'}`,
    `Brushes saved as data: ${saved ? Object.entries(saved).map(([k, v]) => `${k} ${v} B`).join(', ') : '?'}` +
      `${s.brushError ? `; failed: ${String(s.brushError)}` : ''}`,
    `${String(s.device)}, Android API ${String(s.sdk)}${s.frameStats ? '' : ' (no frame times)'}`,
  ];
}

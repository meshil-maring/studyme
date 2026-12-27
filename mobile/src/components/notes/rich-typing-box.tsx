// The box typed in on the native handwriting page (the test screen, src/app/dev/ink-poc.tsx),
// written like a plain note: the keyboard toolbar's menus ( /  \  <  >  @  + ) work in it, the
// text is styled as it is typed, and the page draws it formatted once typing is done (RichText in
// modules/ink-canvas, from the lines inkRichLines works out).

import { useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, PanResponder, Pressable, Text, TextInput, View, useWindowDimensions, type TextInputInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useUpdateAiUsage } from '@/components/ai/ai-usage';
import { ColorPanel, PANEL, Slider } from '@/components/notes/color-picker';
import { CommandMenu } from '@/components/notes/editor/command-menu';
import { CommandToolbar, TOOLBAR_HEIGHT, TOOLBAR_MARGIN } from '@/components/notes/editor/command-toolbar';
import { useLiveMarkdown } from '@/components/notes/editor/live-markdown-text';
import { RichEditor, richEditorAvailable, type RichEditorHandle } from '@/components/notes/editor/rich-editor';
import { LIGHT_LOOK, useEditorLook } from '@/components/notes/editor/look';
import { useCommandBar } from '@/components/notes/editor/use-command-bar';
import { Bubble, BubbleButton, ColorBubbleButton, PEN_PRESETS } from '@/components/notes/ink-toolbar';
import type { TypingEditor } from '@/components/notes/typing-box';
import { useColors } from '@/components/ui';
import { Tabler } from '@/components/ui/tabler';
import { useRichTextEditor } from '@/components/ui/rich-text-input';
import { toast } from '@/lib/dialogs';
import type { EditorCommand } from '@/lib/editor-commands';
import { MAX_TEXT_LENGTH, TEXT_LINE_HEIGHT, textLineHeight, textMovedBy, textWrapWidth, type InkText } from '@/lib/ink';
import { PHONE_FONT } from '@/lib/react-native-app-font';
import { AiRequestError, runAi } from '@/services/ai-api';

/**
 * A text on the native page: as InkText, and `r`, its lines as the page draws them (JSON). The
 * screen works `r` out from the text when typing is done, however it is done (withRichLines).
 */
export type RichInkText = InkText & { r?: string };

/** What the box changes as it is typed in. */
export type RichTypingEditor = TypingEditor;

/**
 * Commands of the toolbar's menus the handwriting page can't do yet: attachments (the page has
 * no pictures or files), tables and marks. They show as coming soon.
 */
export const PAGE_UNAVAILABLE: ReadonlySet<string> = new Set(['table', 'mark', 'plugins', 'photos', 'camera', 'video', 'file', 'scan', 'record']);

/** How long after a sheet (voice typing, a note to link) closes the box takes the cursor back. */
const REFOCUS_MS = 250;

/** Where the page is on screen, as the native page reports it (dp). */
type Camera = { scale: number; scrollX: number; scrollY: number; pageWidth: number; pageHeight: number };

/** Space kept between the box and the toolbar on the keyboard, or the top of the page's view (dp). */
const REVEAL_GAP = 12;

/** How far (page units) a screen reader's steps move the box, and widen or narrow it. */
const MOVE_STEP = 40;
const WIDTH_STEP = 40;

/** How far (dp) the dashed frame stands out round the text, which is all the box shows. */
const FRAME_PAD = 6;
/** The frame's sides (dp): a little more on the left, where the cursor stands. */
const FRAME_SIDES = FRAME_PAD + 2 + FRAME_PAD;
/** The whole box is at most this part of the screen's width, and the narrowest its text is (dp). */
const MAX_SCREEN_PART = 0.9;
const MIN_TEXT_WIDTH = 60;
/** A line of text shorter than this reads as a topic for the AI. */
const TOPIC_LENGTH = 120;
/** The frame while a drag moves the box. */
const HANDLE_BLUE = '#1414ff';
/** How much of the view (dp) the box's bubble takes at the bottom while the keyboard is down, with its margin. */
const TOOLS_HEIGHT = 44 + 8 + 12;

/**
 * The width a text was given (page units), when its lines show it: it has more lines than it has
 * paragraphs, so it wraps, and opens again as wide as it was. Null: the box is as wide as the text.
 */
export function givenWidth(text: Pick<InkText, 't' | 'l' | 'w'>): number | null {
  const paragraphs = text.t.split('\n').length;
  return text.l.length > paragraphs && text.w > 0 ? text.w + 1 : null;
}

/**
 * How far (dp) to move the page up (less than 0: down) so a box from `top` to `bottom` shows
 * between the top of the view and `limit`, where the toolbar on the keyboard starts; 0 if it does.
 * A box taller than the room shows its bottom, where typing usually goes on.
 */
export function scrollToShow(box: { top: number; bottom: number }, limit: number, gap = REVEAL_GAP): number {
  const lowest = limit - gap;
  if (box.bottom > lowest) return Math.round(box.bottom - lowest);
  if (box.top < gap) return Math.round(Math.max(box.top - gap, box.bottom - lowest));
  return 0;
}

/**
 * The box being typed in, where its text is on the page, with the toolbar on the keyboard. Put it
 * in the view the page fills; `keyboard` says how much of that view the keyboard covers.
 */
export function RichTypingBox({
  editor,
  text,
  camera,
  keyboard,
  areaHeight,
  onDone,
  onPen,
  onScroll,
  onColor,
}: {
  editor: RichTypingEditor;
  text: RichInkText;
  camera: Camera;
  keyboard: { overlap: number; shown: boolean };
  /** The height of the view the page fills, for the room the menus have. */
  areaHeight: number;
  /** Typing stopped (just before the page is told). */
  onDone: () => void;
  /** "Doodle": back to writing with the pen. */
  onPen: () => void;
  /**
   * The page should move up by `dy` (dp; less than 0, down) to show the box above the toolbar on
   * the keyboard; `room` (dp) is how much of the view the keyboard and the toolbar cover.
   */
  onScroll: (dy: number, room: number) => void;
  /** Changes the text's colour (the bubble's Colour, with the keyboard down). */
  onColor?: (color: string) => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const look = useEditorLook();
  const { width: screenWidth } = useWindowDimensions();
  const input = useRef<TextInputInstance>(null);
  const nativeInput = useRef<RichEditorHandle>(null);
  const [draft, setDraft] = useState(text.t);
  const draftRef = useRef(text.t);
  const [focused, setFocused] = useState(false);
  // Done (with ✓ or Delete in the bubble, Back, or by tapping elsewhere): later events from the box change nothing.
  // Putting the keyboard away (or a sheet taking it) keeps the box open.
  const done = useRef(false);
  const refocus = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      done.current = true;
      if (refocus.current) clearTimeout(refocus.current);
    },
    [],
  );

  function change(next: string) {
    if (done.current) return;
    draftRef.current = next;
    setDraft(next);
    editor.editText({ t: next });
  }

  const rich = useRichTextEditor({
    value: draft,
    onChangeText: change,
    label: 'Text on the page',
    voice: 'note',
    marks: true,
    onSheetClosed: () => {
      if (refocus.current) clearTimeout(refocus.current);
      refocus.current = setTimeout(() => {
        if (!done.current) void (nativeInput.current ?? input.current)?.focus();
      }, REFOCUS_MS);
    },
  });

  function finish() {
    if (done.current) return;
    done.current = true;
    onDone();
    editor.finishTyping({ t: draftRef.current });
  }

  function remove() {
    if (done.current) return;
    done.current = true;
    onDone();
    editor.deleteText();
  }

  // AI in the bubble: what is typed is the topic (or, if longer, the text) the AI writes a note from,
  // which then takes its place in the box (undo brings the words back).
  const updateUsage = useUpdateAiUsage();
  const [writing, setWriting] = useState(false);
  async function writeWithAi() {
    if (writing || done.current) return;
    const words = draftRef.current.trim();
    if (!words) {
      toast('Type a topic first, then tap ✦ to make a note on it');
      return;
    }
    setWriting(true);
    try {
      const topic = words.length <= TOPIC_LENGTH && !words.includes('\n');
      const result = await runAi('make_note', topic ? { topic: words, length: 'short' } : { topic: '', source: words, length: 'short' });
      updateUsage(result.usage);
      if (done.current) return;
      const title = result.title.trim();
      const note = `${title ? `# ${title}\n\n` : ''}${result.body.trim()}`.slice(0, MAX_TEXT_LENGTH);
      rich.run(() => ({ text: note, selection: { start: note.length, end: note.length } }));
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      toast(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWriting(false);
    }
  }

  function act(command: EditorCommand) {
    switch (command.action) {
      case 'link':
        rich.startLink();
        break;
      case 'voice':
        if (rich.startVoice) {
          rich.startVoice();
        } else {
          toast('Voice typing isn’t available on this phone');
        }
        break;
      case 'doodle':
        finish();
        onPen();
        break;
    }
  }
  const bar = useCommandBar({ editor: rich, onAction: act, unavailable: PAGE_UNAVAILABLE });

  const fontSize = text.s * camera.scale;
  const lineHeight = textLineHeight(text.s) * camera.scale;
  // As wide as the text (the placeholder while it is empty) and room to type on, up to the widest
  // it may be: the page's edge, 90% of the screen for the whole box, and the screen's right side.
  // The page wraps the finished text at that widest too (w). Or as wide as
  // the bubble's width slider made it (page units), up to that widest; the page wraps the text there.
  const [natural, setNatural] = useState(0);
  const [chosenWidth, setChosenWidth] = useState<number | null>(() => givenWidth(text));
  const boxLeft = text.x * camera.scale - camera.scrollX;
  const widest = Math.max(
    MIN_TEXT_WIDTH,
    Math.min(
      textWrapWidth(text.x) * camera.scale,
      screenWidth * MAX_SCREEN_PART - FRAME_SIDES,
      screenWidth * (1 - (1 - MAX_SCREEN_PART) / 2) - boxLeft - FRAME_PAD,
    ),
  );
  const width =
    chosenWidth !== null
      ? Math.max(MIN_TEXT_WIDTH, Math.min(widest, chosenWidth * camera.scale))
      : richEditorAvailable && natural > 0
        ? Math.min(widest, Math.max(MIN_TEXT_WIDTH, natural + fontSize * 0.6))
        : widest;
  const wrapAt = camera.scale > 0 ? Math.round((chosenWidth !== null ? width : widest) / camera.scale) : 0;
  // The bubble's width slider: from the narrowest the box may be (0) to the widest (1).
  const widthShare = widest > MIN_TEXT_WIDTH ? Math.min(1, Math.max(0, (width - MIN_TEXT_WIDTH) / (widest - MIN_TEXT_WIDTH))) : 1;
  const widthPercent = Math.round(widthShare * 100);
  // The page is paper, light in either theme; list markers are in the text's own colour.
  const pageLook = useMemo(() => ({ ...LIGHT_LOOK, accent: text.c }), [text.c]);
  // The native box shows the text formatted itself; React Native's is given it styled.
  const live = useLiveMarkdown(richEditorAvailable ? '' : draft, pageLook, { fontSize, lineHeight: TEXT_LINE_HEIGHT });
  const { value, ...inputProps } = rich.inputProps;

  const barShown = focused && keyboard.shown;
  const open = barShown ? bar.open : null;
  // The menus float above the toolbar, which sits on the keyboard.
  const overBar = keyboard.overlap + TOOLBAR_HEIGHT + TOOLBAR_MARGIN;
  // Once the keyboard has been up, putting it away keeps the box open, with a bubble at the bottom
  // of what to do with it (as a selected shape's): move, delete, AI, resize, colour, done. Tapping
  // the text brings the keyboard back.
  const [typedOnce, setTypedOnce] = useState(false);
  if (barShown && !typedOnce) setTypedOnce(true);
  const toolsShown = typedOnce && !barShown;
  const [moveMode, setMoveMode] = useState(false);
  const [widthOpen, setWidthOpen] = useState(false);
  const [colorOpen, setColorOpen] = useState(false);
  if (barShown && (moveMode || widthOpen)) {
    setMoveMode(false);
    setWidthOpen(false);
  }
  const toolsBottom = keyboard.overlap + Math.max(insets.bottom, 8) + 8;
  // What covers the bottom of the page's view: the keyboard, and its toolbar while it shows, or the bubble.
  const covered = barShown ? overBar : toolsShown ? toolsBottom + TOOLS_HEIGHT + (widthOpen ? TOOLS_HEIGHT : 0) : keyboard.overlap;
  // With the bubble showing, the phone's Back is done with the text (a second Back leaves the page).
  const finishLater = useRef(finish);
  useEffect(() => {
    finishLater.current = finish;
  });
  useEffect(() => {
    if (!toolsShown) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      finishLater.current();
      return true;
    });
    return () => back.remove();
  }, [toolsShown]);

  // Moving the box (Move in the bubble): it is dragged, and follows the finger over the page.
  const [boxHeight, setBoxHeight] = useState(0);
  const [moving, setMoving] = useState(false);
  const dragFrom = useRef<{ x: number; y: number } | null>(null);
  // The handlers below read what this render shows only once it is on screen, never while rendering.
  const latest = useRef({ text, camera, editor, onScroll, width, widest });
  useEffect(() => {
    latest.current = { text, camera, editor, onScroll, width, widest };
  });
  // The page wraps the text where the box does.
  useEffect(() => {
    if (wrapAt > 0 && !done.current) latest.current.editor.editText({ w: wrapAt });
  }, [wrapAt]);

  function moveBy(dx: number, dy: number) {
    const { text: now, camera: page, editor: target } = latest.current;
    if (done.current) return;
    target.editText(textMovedBy(now, dx, dy, page.pageHeight));
  }

  // eslint-disable-next-line react-hooks/refs
  const [mover] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      // The page under the box doesn't take the drag over.
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        const { text: now } = latest.current;
        dragFrom.current = { x: now.x, y: now.y };
        setMoving(true);
      },
      onPanResponderMove: (_, gesture) => {
        const from = dragFrom.current;
        const { text: now, camera: page, editor: target } = latest.current;
        if (!from || done.current || page.scale <= 0) return;
        target.editText(textMovedBy({ ...now, ...from }, gesture.dx / page.scale, gesture.dy / page.scale, page.pageHeight));
      },
      onPanResponderRelease: () => {
        dragFrom.current = null;
        setMoving(false);
      },
      onPanResponderTerminate: () => {
        dragFrom.current = null;
        setMoving(false);
      },
    }),
  );

  /** Makes the box `units` wide (page units), as narrow as a few letters at least and no wider than it may be. */
  function resizeTo(units: number) {
    const { camera: page, widest: most } = latest.current;
    if (done.current || page.scale <= 0) return;
    setChosenWidth(Math.round(Math.min(most / page.scale, Math.max(MIN_TEXT_WIDTH / page.scale, units))));
  }

  // The box stays above the toolbar on the keyboard: when it grows, is moved, or the keyboard
  // comes up, the page moves to show it. Moving the page by hand is left alone.
  useEffect(() => {
    if (moving || boxHeight <= 0 || areaHeight <= 0) return;
    const { text: now, camera: page, onScroll: scroll } = latest.current;
    // From the frame's top edge to its bottom edge.
    const textTop = now.y * page.scale - page.scrollY;
    const dy = scrollToShow({ top: textTop - FRAME_PAD, bottom: textTop + boxHeight + FRAME_PAD }, areaHeight - covered);
    if (dy !== 0) scroll(dy, covered);
  }, [moving, boxHeight, areaHeight, covered]);

  // Screen readers work the box from its frame: moves by steps, wider and narrower, AI, done and
  // delete (by touch, these are in the bubble at the bottom while the keyboard is down).
  const frameActions = [
    { name: 'moveUp', label: 'Move up' },
    { name: 'moveDown', label: 'Move down' },
    { name: 'moveLeft', label: 'Move left' },
    { name: 'moveRight', label: 'Move right' },
    { name: 'wider', label: 'Wider' },
    { name: 'narrower', label: 'Narrower' },
    { name: 'ai', label: 'Write a note with AI' },
    { name: 'done', label: 'Done typing' },
    { name: 'delete', label: 'Delete this text' },
  ];
  function frameAction(name: string) {
    if (name === 'done') return finish();
    if (name === 'delete') return remove();
    if (name === 'ai') return void writeWithAi();
    if (name === 'wider' || name === 'narrower') {
      const { width: now, camera: page } = latest.current;
      if (page.scale > 0) resizeTo(now / page.scale + (name === 'wider' ? WIDTH_STEP : -WIDTH_STEP));
      return;
    }
    const step = { moveUp: [0, -MOVE_STEP], moveDown: [0, MOVE_STEP], moveLeft: [-MOVE_STEP, 0], moveRight: [MOVE_STEP, 0] }[name];
    if (step) moveBy(step[0], step[1]);
  }

  return (
    <>
      {/* The page's own size and place on screen, so the box sits where its text is (and can be touched). */}
      <View
        pointerEvents="box-none"
        style={{
          position: 'absolute',
          left: -camera.scrollX,
          top: -camera.scrollY,
          width: camera.pageWidth * camera.scale,
          height: camera.pageHeight * camera.scale,
        }}
      >
        <View
          pointerEvents="box-none"
          testID="typing-box"
          onLayout={(e) => setBoxHeight(e.nativeEvent.layout.height)}
          style={{ position: 'absolute', left: text.x * camera.scale, top: text.y * camera.scale, flexDirection: 'row', alignItems: 'flex-start' }}
        >
          {/* The dashed frame round the text; screen readers work the box from it. */}
          <View
            pointerEvents="none"
            accessible
            accessibilityLabel="Text box"
            accessibilityHint="Close the keyboard for its buttons: move, delete, AI, width, colour and done"
            accessibilityActions={frameActions}
            onAccessibilityAction={(e) => frameAction(e.nativeEvent.actionName)}
            style={{
              position: 'absolute',
              left: -FRAME_PAD - 2,
              top: -FRAME_PAD,
              right: -FRAME_PAD,
              bottom: -FRAME_PAD,
              borderWidth: 2,
              // Solid blue while a drag anywhere on it moves it.
              borderStyle: moveMode ? 'solid' : 'dashed',
              borderColor: moveMode ? HANDLE_BLUE : pageLook.text,
              borderRadius: 10,
            }}
          />
          <View style={{ width }}>
            {richEditorAvailable ? (
              <RichEditor
                ref={nativeInput}
                value={draft}
                selection={inputProps.selection}
                onSelectionChange={inputProps.onSelectionChange}
                onChangeText={bar.type}
                onFocus={() => {
                  inputProps.onFocus();
                  setFocused(true);
                }}
                onBlur={() => {
                  setFocused(false);
                  bar.close();
                }}
                look={pageLook}
                textColor={text.c}
                fontSize={fontSize}
                lineHeight={TEXT_LINE_HEIGHT}
                fontScaling={false}
                fontFamily={PHONE_FONT}
                autoFocus
                maxLength={MAX_TEXT_LENGTH}
                placeholder="Enter a topic or write a note…"
                placeholderColor={colors.faint}
                minHeight={lineHeight}
                onContentWidth={setNatural}
                accessibilityLabel="Text on the page"
                style={{ width }}
              />
            ) : (
            <TextInput
              ref={input}
              {...inputProps}
              {...(live ? {} : { value })}
              onChangeText={bar.type}
              onFocus={() => {
                inputProps.onFocus();
                setFocused(true);
              }}
              onBlur={() => {
                setFocused(false);
                bar.close();
              }}
              multiline
              autoFocus
              maxLength={MAX_TEXT_LENGTH}
              scrollEnabled={false}
              allowFontScaling={false}
              textBreakStrategy="simple"
              underlineColorAndroid="transparent"
              cursorColor={text.c}
              placeholder="Enter a topic or write a note…"
              placeholderTextColor={colors.faint}
              accessibilityLabel="Text on the page"
              style={{
                fontFamily: PHONE_FONT,
                fontSize,
                // Styled, each line brings its own height.
                ...(live ? {} : { lineHeight }),
                color: text.c,
                padding: 0,
                margin: 0,
                includeFontPadding: false,
                width,
                minHeight: lineHeight,
                textAlignVertical: 'top',
              }}
            >
              {live}
            </TextInput>
            )}
          </View>
          {/* Move on in the bubble: the whole box is the handle, over the text (the corners stay on top). */}
          {moveMode ? (
            <View
              {...mover.panHandlers}
              testID="move-box"
              style={{ position: 'absolute', left: -FRAME_PAD - 2, top: -FRAME_PAD, right: -FRAME_PAD, bottom: -FRAME_PAD }}
            />
          ) : null}
        </View>
      </View>

      {toolsShown ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: toolsBottom, alignItems: 'center', paddingHorizontal: 12 }}>
          {widthOpen ? (
            <Bubble>
              <View className="flex-row items-center gap-2 px-2 py-1" style={{ width: 300, maxWidth: '100%' }}>
                <Tabler name="arrows-horizontal" size={20} color={PANEL.muted} />
                <View className="flex-1">
                  <Slider
                    label={`Box width ${widthPercent}%`}
                    value={widthShare}
                    valueText={`${widthPercent}%`}
                    onChange={(v) => resizeTo((MIN_TEXT_WIDTH + v * (widest - MIN_TEXT_WIDTH)) / Math.max(camera.scale, 0.01))}
                    track={<View style={{ flex: 1, backgroundColor: PANEL.raised }} />}
                    thumbColor={PANEL.accent}
                  />
                </View>
                <Text className="w-10 text-right text-xs font-semibold" style={{ color: PANEL.text }}>
                  {widthPercent}%
                </Text>
              </View>
            </Bubble>
          ) : null}
          <Bubble>
            <BubbleButton icon="arrows-move" label="Move the box" selected={moveMode} onPress={() => setMoveMode((on) => !on)} />
            <BubbleButton icon="trash" label="Delete the text" onPress={remove} />
            <BubbleButton icon="sparkles" label="Write a note with AI" busy={writing} onPress={() => void writeWithAi()} />
            <BubbleButton icon="arrows-horizontal" label="Box width" selected={widthOpen} onPress={() => setWidthOpen((on) => !on)} />
            {onColor ? <ColorBubbleButton color={text.c} selected={colorOpen} onPress={() => setColorOpen(true)} /> : null}
            <BubbleButton icon="check" label="Done with this text" onPress={finish} />
          </Bubble>
        </View>
      ) : null}
      {onColor ? (
        <ColorPanel visible={colorOpen} onClose={() => setColorOpen(false)} label="Text colour" color={text.c} presets={PEN_PRESETS} onPick={onColor} />
      ) : null}

      {open ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: overBar + 6 }} pointerEvents="box-none">
          {/* Tapping away closes the menu, leaving the cursor where it was. */}
          <Pressable style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} onPress={bar.close} accessibilityLabel="Close the menu" />
          <CommandMenu
            menu={open}
            look={look}
            recent={bar.recent}
            anchorX={bar.keyCenters[open] ?? screenWidth / 2}
            screenWidth={screenWidth}
            maxHeight={areaHeight - overBar - 18}
            unavailable={PAGE_UNAVAILABLE}
            onRun={bar.run}
          />
        </View>
      ) : null}

      {barShown ? (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: keyboard.overlap }}>
          <CommandToolbar
            look={look}
            open={open}
            onToggle={bar.toggle}
            onKeyCenter={bar.keyCenter}
            canUndo={rich.canUndo}
            canRedo={rich.canRedo}
            onUndo={rich.undo}
            onRedo={rich.redo}
          />
        </View>
      ) : null}

      {rich.sheets}
    </>
  );
}

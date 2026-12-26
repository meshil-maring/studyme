// The box typed in on the native handwriting page (the test screen, src/app/dev/ink-poc.tsx),
// written like a plain note: the keyboard toolbar's menus ( /  \  <  >  @  + ) work in it, the
// text is styled as it is typed, and the page draws it formatted once typing is done (RichText in
// modules/ink-canvas, from the lines inkRichLines works out).

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, PanResponder, Pressable, TextInput, View, useWindowDimensions, type TextInputInstance } from 'react-native';

import { useUpdateAiUsage } from '@/components/ai/ai-usage';
import { CommandMenu } from '@/components/notes/editor/command-menu';
import { CommandToolbar, TOOLBAR_HEIGHT, TOOLBAR_MARGIN } from '@/components/notes/editor/command-toolbar';
import { useLiveMarkdown } from '@/components/notes/editor/live-markdown-text';
import { RichEditor, richEditorAvailable, type RichEditorHandle } from '@/components/notes/editor/rich-editor';
import { LIGHT_LOOK, useEditorLook } from '@/components/notes/editor/look';
import { useCommandBar } from '@/components/notes/editor/use-command-bar';
import type { TypingEditor } from '@/components/notes/typing-box';
import { useColors } from '@/components/ui';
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

/** How far (page units) the move handle's screen reader actions move the box. */
const MOVE_STEP = 40;

/** How far (dp) the dashed frame stands out round the box, and the move handle above the frame. */
const FRAME_PAD = 6;
const HANDLE_TOUCH = 28;
/** How far the box reaches above its text: half the handle's touch area above the frame. */
const ABOVE_TEXT = FRAME_PAD + HANDLE_TOUCH / 2;

/** The AI button's size (dp), and a line of text shorter than this reads as a topic. */
const AI_BUTTON = { width: 46, height: 32 };
/** The room (dp) right of the text: the gap, the thin line, the gap and the AI button. */
const AI_ROOM = 10 + 1.5 + 10 + AI_BUTTON.width;
/** The frame's sides (dp): a little more on the left, where the cursor stands. */
const FRAME_SIDES = FRAME_PAD + 2 + FRAME_PAD;
/** The whole box is at most this part of the screen's width, and the narrowest its text is (dp). */
const MAX_SCREEN_PART = 0.9;
const MIN_TEXT_WIDTH = 60;
const TOPIC_LENGTH = 120;
/** The design's colours: a blue handle, and a light violet button with a deep violet sparkle. */
const HANDLE_BLUE = '#1414ff';
const AI_FILL = '#ede9fe';
const AI_EDGE = '#a78bfa';
const AI_INK = '#4f1df5';
const DIVIDER = '#d4d4d8';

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
}) {
  const colors = useColors();
  const look = useEditorLook();
  const { width: screenWidth } = useWindowDimensions();
  const input = useRef<TextInputInstance>(null);
  const nativeInput = useRef<RichEditorHandle>(null);
  const [draft, setDraft] = useState(text.t);
  const draftRef = useRef(text.t);
  const [focused, setFocused] = useState(false);
  // Done (with ✓, the bin, or by typing elsewhere): later events from the box change nothing.
  const done = useRef(false);
  // A sheet (voice typing, a note to link) took the keyboard: the box stays open meanwhile.
  const away = useRef(false);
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
        away.current = false;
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

  // The AI button: what is typed is the topic (or, if longer, the text) the AI writes a note from,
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
        away.current = true;
        rich.startLink();
        break;
      case 'voice':
        if (rich.startVoice) {
          away.current = true;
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
  // it may be: the page's edge, 90% of the screen for the whole box, and the screen's right side,
  // so the AI button shows. The page wraps the finished text at that widest too (w).
  const [natural, setNatural] = useState(0);
  const boxLeft = text.x * camera.scale - camera.scrollX;
  const widest = Math.max(
    MIN_TEXT_WIDTH,
    Math.min(
      textWrapWidth(text.x) * camera.scale,
      screenWidth * MAX_SCREEN_PART - AI_ROOM - FRAME_SIDES,
      screenWidth * (1 - (1 - MAX_SCREEN_PART) / 2) - boxLeft - AI_ROOM - FRAME_PAD,
    ),
  );
  const width = richEditorAvailable && natural > 0 ? Math.min(widest, Math.max(MIN_TEXT_WIDTH, natural + fontSize * 0.6)) : widest;
  const wrapAt = camera.scale > 0 ? Math.round(widest / camera.scale) : 0;
  // The page is paper, light in either theme; list markers are in the text's own colour.
  const pageLook = useMemo(() => ({ ...LIGHT_LOOK, accent: text.c }), [text.c]);
  // The native box shows the text formatted itself; React Native's is given it styled.
  const live = useLiveMarkdown(richEditorAvailable ? '' : draft, pageLook, { fontSize, lineHeight: TEXT_LINE_HEIGHT });
  const { value, ...inputProps } = rich.inputProps;

  const barShown = focused && keyboard.shown;
  const open = barShown ? bar.open : null;
  // The menus float above the toolbar, which sits on the keyboard.
  const overBar = keyboard.overlap + TOOLBAR_HEIGHT + TOOLBAR_MARGIN;
  // What covers the bottom of the page's view: the keyboard, and its toolbar while it shows.
  const covered = barShown ? overBar : keyboard.overlap;

  // Moving the box: the move button is dragged, and the box follows the finger over the page.
  const [boxHeight, setBoxHeight] = useState(0);
  const [moving, setMoving] = useState(false);
  const dragFrom = useRef<{ x: number; y: number } | null>(null);
  // The handlers below read what this render shows only once it is on screen, never while rendering.
  const latest = useRef({ text, camera, editor, onScroll });
  useEffect(() => {
    latest.current = { text, camera, editor, onScroll };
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

  // The box stays above the toolbar on the keyboard: when it grows, is moved, or the keyboard
  // comes up, the page moves to show it. Moving the page by hand is left alone.
  useEffect(() => {
    if (moving || boxHeight <= 0 || areaHeight <= 0) return;
    const { text: now, camera: page, onScroll: scroll } = latest.current;
    // From the move handle above the frame to the frame's bottom edge.
    const textTop = now.y * page.scale - page.scrollY;
    const dy = scrollToShow({ top: textTop - ABOVE_TEXT, bottom: textTop + boxHeight + FRAME_PAD }, areaHeight - covered);
    if (dy !== 0) scroll(dy, covered);
  }, [moving, boxHeight, areaHeight, covered]);

  // The blue handle on the frame's top edge moves the box. Screen readers get the moves as steps,
  // and Done and Delete (tapping elsewhere and emptying the box do those by touch).
  const moveHandle = (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, top: -ABOVE_TEXT, alignItems: 'center' }}>
      <View
        {...mover.panHandlers}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Move this text"
        accessibilityHint="Drag to move the text on the page"
        accessibilityActions={[
          { name: 'moveUp', label: 'Move up' },
          { name: 'moveDown', label: 'Move down' },
          { name: 'moveLeft', label: 'Move left' },
          { name: 'moveRight', label: 'Move right' },
          { name: 'done', label: 'Done typing' },
          { name: 'delete', label: 'Delete this text' },
        ]}
        onAccessibilityAction={(e) => {
          const name = e.nativeEvent.actionName;
          if (name === 'done') return finish();
          if (name === 'delete') return remove();
          const step = { moveUp: [0, -MOVE_STEP], moveDown: [0, MOVE_STEP], moveLeft: [-MOVE_STEP, 0], moveRight: [MOVE_STEP, 0] }[name];
          if (step) moveBy(step[0], step[1]);
        }}
        hitSlop={8}
        style={{ width: 64, height: HANDLE_TOUCH, alignItems: 'center', justifyContent: 'center' }}
      >
        <View style={{ width: moving ? 48 : 40, height: 9, borderRadius: 5, backgroundColor: HANDLE_BLUE }} />
      </View>
    </View>
  );

  // Right of the text: a thin line, then the AI button that makes a note from what is typed.
  const aiButton = (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginLeft: 10, minHeight: lineHeight }}>
      <View style={{ width: 1.5, height: AI_BUTTON.height - 4, borderRadius: 1, backgroundColor: DIVIDER }} />
      <Pressable
        onPress={() => void writeWithAi()}
        disabled={writing}
        accessibilityRole="button"
        accessibilityLabel="Make a note with AI"
        accessibilityHint="The AI writes a note on the topic you typed"
        accessibilityState={{ busy: writing }}
        hitSlop={6}
        style={({ pressed }) => ({
          marginLeft: 10,
          width: AI_BUTTON.width,
          height: AI_BUTTON.height,
          borderRadius: 12,
          borderWidth: 1.5,
          borderColor: AI_EDGE,
          backgroundColor: AI_FILL,
          alignItems: 'center',
          justifyContent: 'center',
          // Faded until there is a topic to write about.
          opacity: pressed ? 0.7 : draft.trim() ? 1 : 0.45,
        })}
      >
        {writing ? <ActivityIndicator size="small" color={AI_INK} /> : <MaterialCommunityIcons name="creation" size={20} color={AI_INK} />}
      </Pressable>
    </View>
  );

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
          {/* The dashed frame round the text and the AI button, as in the design. */}
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              left: -FRAME_PAD - 2,
              top: -FRAME_PAD,
              right: -FRAME_PAD,
              bottom: -FRAME_PAD,
              borderWidth: 2,
              borderStyle: 'dashed',
              borderColor: pageLook.text,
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
                  if (!away.current) finish();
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
                if (!away.current) finish();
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
          {aiButton}
          {moveHandle}
        </View>
      </View>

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

// The box typed in on the native handwriting page (the test screen, src/app/dev/ink-poc.tsx),
// written like a plain note: the keyboard toolbar's menus ( /  \  <  >  @  + ) work in it, the
// text is styled as it is typed, and the page draws it formatted once typing is done (RichText in
// modules/ink-canvas, from the lines inkRichLines works out).

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, Pressable, TextInput, View, useWindowDimensions, type TextInputInstance } from 'react-native';

import { CommandMenu } from '@/components/notes/editor/command-menu';
import { CommandToolbar, TOOLBAR_HEIGHT, TOOLBAR_MARGIN } from '@/components/notes/editor/command-toolbar';
import { useLiveMarkdown } from '@/components/notes/editor/live-markdown-text';
import { RichEditor, richEditorAvailable, type RichEditorHandle } from '@/components/notes/editor/rich-editor';
import { LIGHT_LOOK, useEditorLook } from '@/components/notes/editor/look';
import { useCommandBar } from '@/components/notes/editor/use-command-bar';
import { TYPING_BUTTONS, TypingButtons, TypingFrame, type TypingEditor } from '@/components/notes/typing-box';
import { useColors } from '@/components/ui';
import { useRichTextEditor } from '@/components/ui/rich-text-input';
import { toast } from '@/lib/dialogs';
import type { EditorCommand } from '@/lib/editor-commands';
import { MAX_TEXT_LENGTH, TEXT_LINE_HEIGHT, textLineHeight, textMovedBy, textWrapWidth, type InkText } from '@/lib/ink';
import { PHONE_FONT } from '@/lib/react-native-app-font';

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

/** How far (page units) the move button's screen reader actions move the box. */
const MOVE_STEP = 40;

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
  const width = textWrapWidth(text.x) * camera.scale;
  // The page is paper, light in either theme; list markers are in the text's own colour.
  const pageLook = useMemo(() => ({ ...LIGHT_LOOK, accent: text.c }), [text.c]);
  // The native box shows the text formatted itself; React Native's is given it styled.
  const live = useLiveMarkdown(richEditorAvailable ? '' : draft, pageLook, { fontSize, lineHeight: TEXT_LINE_HEIGHT });
  const { value, ...inputProps } = rich.inputProps;
  // Near the top of the page, the buttons go under the box.
  const above = text.y * camera.scale >= TYPING_BUTTONS;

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
    const top = now.y * page.scale - page.scrollY - (now.y * page.scale >= TYPING_BUTTONS ? TYPING_BUTTONS : 0);
    const dy = scrollToShow({ top, bottom: top + boxHeight }, areaHeight - covered);
    if (dy !== 0) scroll(dy, covered);
  }, [moving, boxHeight, areaHeight, covered]);

  const moveButton = (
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
      ]}
      onAccessibilityAction={(e) => {
        const step = { moveUp: [0, -MOVE_STEP], moveDown: [0, MOVE_STEP], moveLeft: [-MOVE_STEP, 0], moveRight: [MOVE_STEP, 0] }[e.nativeEvent.actionName];
        if (step) moveBy(step[0], step[1]);
      }}
      hitSlop={6}
      className="h-9 w-9 items-center justify-center rounded-full border border-line bg-card"
      style={moving ? { backgroundColor: colors.primary, borderColor: colors.primary } : undefined}
    >
      <MaterialCommunityIcons name="cursor-move" size={20} color={moving ? colors.white : colors.primary} />
    </View>
  );
  const buttons = <TypingButtons onDelete={remove} onDone={finish} left={moveButton} />;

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
          style={{ position: 'absolute', left: text.x * camera.scale, top: text.y * camera.scale - (above ? TYPING_BUTTONS : 0), width }}
        >
          {above ? buttons : null}
          <View>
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
                placeholder="Type here, or / for styles"
                placeholderColor={colors.faint}
                minHeight={lineHeight}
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
              placeholder="Type here, or / for styles"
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
            <TypingFrame />
          </View>
          {above ? null : buttons}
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

// A note's text box that shows the note formatted as it is typed, on Android builds that have the
// native box (modules/ink-canvas, editor/RichEditText.kt): the marks ("**", "# ", ":::") are hidden,
// and bullets, checkboxes, boxes, dividing lines and tables are drawn. The text stays the note's
// Markdown, so everything else (saving, commands, undo) works on it as before. The web has its own
// (rich-editor.web.tsx). Where the build doesn't have the box (iOS, production builds for now), the
// app keeps its own text boxes.

import { useContext, useMemo, useState, type Ref } from 'react';
import { Keyboard, processColor, type ColorValue, type StyleProp, type ViewStyle } from 'react-native';

import type { EditorLook } from '@/components/notes/editor/look';
import { TextWithTables, type TextBoxProps } from '@/components/notes/table/tables-in-text';
import type { EditorShortcut } from '@/lib/editor-commands';
import { AppFontContext } from '@/lib/react-native-app-font';
import type { Edit, Selection } from '@/lib/rich-text';

import {
  blurRichEditor,
  RichEditorNativeView,
  richEditorAvailable,
  tablesAvailable,
  type RichEditorColors,
  type RichEditorHandle,
} from '../../../../modules/ink-canvas';

export { richEditorAvailable, type RichEditorHandle };

/** The keyboard down, from whichever text box has the cursor: the app's own or the formatted one. */
export function dismissKeyboard() {
  Keyboard.dismiss();
  blurRichEditor();
}

const color = (value: ColorValue) => {
  const processed = processColor(value);
  return typeof processed === 'number' ? processed : undefined;
};

/** The box's colours from the editor's look (light or dark), the words in `text` if given. */
export function richEditorColors(look: EditorLook, text?: string): RichEditorColors {
  const colors: Record<string, number | undefined> = {
    text: color(text ?? look.text),
    accent: color(look.accent),
    secondary: color(look.secondary),
    faint: color(look.syntax),
    link: color(look.link),
    highlight: color(look.highlight),
    code: color(look.code),
    line: color(look.syntax),
    chipFill: color(look.tiles.neutral.fill),
    chipInk: color(look.tiles.neutral.ink),
    tick: color(look.page),
    goodFill: color(look.tiles.green.fill),
    goodBar: color(look.tiles.green.ink),
    badFill: color(look.tiles.red.fill),
    badBar: color(look.tiles.red.ink),
    noteFill: color(look.tiles.purple.fill),
    noteBar: color(look.tiles.purple.ink),
    cursor: color(look.accent),
  };
  return Object.fromEntries(Object.entries(colors).filter(([, v]) => v !== undefined)) as RichEditorColors;
}

type Props = {
  value: string;
  onChangeText: (text: string) => void;
  /** Where the cursor goes, after a command or undo; undefined: where the student puts it. */
  selection?: Selection;
  onSelectionChange?: (e: { nativeEvent: { selection: Selection } }) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  /** The web: a computer's keyboard shortcut. False when it does nothing here. */
  onShortcut?: (key: EditorShortcut) => boolean;
  /**
   * Takes a change made to a table of the text (a row added, a column's width…), as a command's. With
   * it the tables can be worked in: cells to tap and write in, with their own toolbar; without it
   * they are only drawn.
   */
  onEdit?: (edit: Edit) => void;
  look: EditorLook;
  /** The words' colour, if not the look's. */
  textColor?: string;
  fontSize?: number;
  /** Each line this many times its size (a text box on a handwritten page); else the note page's. */
  lineHeight?: number;
  /** Whether the text follows the phone's font size setting. */
  fontScaling?: boolean;
  /** The font, if not the app's. */
  fontFamily?: string;
  placeholder?: string;
  placeholderColor?: string;
  /** The box is at least this tall (it grows with its text). */
  minHeight?: number;
  /** How wide (dp) the text is when no line wraps (the placeholder while it is empty). */
  onContentWidth?: (width: number) => void;
  autoFocus?: boolean;
  maxLength?: number;
  accessibilityLabel: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
  ref?: Ref<RichEditorHandle>;
};

/**
 * The formatted text box. Only for builds that have it: check `richEditorAvailable` first. It is
 * as tall as its text (at least `minHeight`); it doesn't scroll itself.
 */
export function RichEditor({ onEdit, ...props }: Props) {
  return onEdit && tablesAvailable ? <TextWithTables {...props} Box={TextBox} onEdit={onEdit} /> : <TextBox {...props} />;
}

const ALIGN = { left: 0, center: 1, right: 2 } as const;

function TextBox({
  value,
  onChangeText,
  selection,
  onSelectionChange,
  onFocus,
  onBlur,
  look,
  textColor,
  fontSize = 18,
  lineHeight,
  fontScaling = true,
  fontFamily,
  placeholder,
  placeholderColor,
  minHeight = 0,
  onContentWidth,
  autoFocus = false,
  maxLength,
  accessibilityLabel,
  testID,
  style,
  cell,
  gaps,
  onGaps,
  onEnterGap,
  ref,
}: TextBoxProps) {
  const Native = RichEditorNativeView;
  const appFont = useContext(AppFontContext);
  // How many of the box's changes the text passed back to it takes in.
  const [changes, setChanges] = useState(0);
  const [height, setHeight] = useState(0);
  const colors = useMemo(() => richEditorColors(look, textColor), [look, textColor]);
  if (!Native) return null;
  // Until the box says how tall its text is: one line.
  const oneLine = Math.ceil(fontSize * (lineHeight ?? 28 / 18));
  return (
    <Native
      ref={ref}
      value={value}
      eventCount={changes}
      selection={selection ?? null}
      colors={colors}
      fontSize={fontSize}
      fontScaling={fontScaling}
      lineHeight={lineHeight}
      fontFamily={fontFamily ?? appFont}
      placeholder={placeholder}
      placeholderColor={placeholderColor ? color(placeholderColor) : color(look.secondary)}
      maxLength={maxLength}
      autoFocus={autoFocus}
      cellAlign={cell ? ALIGN[cell.align] : undefined}
      cellBold={cell?.bold}
      tableGaps={gaps}
      onTableGaps={onGaps ? (e) => onGaps(e.nativeEvent.places) : undefined}
      onTableEnter={onEnterGap ? (e) => onEnterGap(e.nativeEvent.table, 'below') : undefined}
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      onChangeText={(e) => {
        setChanges(e.nativeEvent.eventCount);
        onChangeText(e.nativeEvent.text);
      }}
      onSelectionChange={(e) => onSelectionChange?.({ nativeEvent: { selection: { start: e.nativeEvent.start, end: e.nativeEvent.end } } })}
      onFocusChange={(e) => (e.nativeEvent.focused ? onFocus?.() : onBlur?.())}
      onContentSize={(e) => {
        setHeight(Math.ceil(e.nativeEvent.height));
        onContentWidth?.(e.nativeEvent.width);
      }}
      style={[style, { height: Math.max(minHeight, height || oneLine) }]}
    />
  );
}

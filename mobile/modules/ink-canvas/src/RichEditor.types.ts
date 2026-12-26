import type { ViewProps } from 'react-native';

/** The text after the student changed it, and how many changes they have made in the box. */
export type RichEditorChangeEvent = { text: string; eventCount: number };
export type RichEditorSelectionEvent = { start: number; end: number };
/**
 * How tall the text is (dp): the box is made that tall, as it doesn't scroll. And how wide it is
 * when no line wraps (the placeholder's width while it is empty), for a box as wide as its text.
 */
export type RichEditorSizeEvent = { height: number; width: number };

/** The box's colours, as processColor gives them. */
export type RichEditorColors = Partial<
  Record<
    | 'text'
    | 'accent'
    | 'secondary'
    | 'faint'
    | 'link'
    | 'highlight'
    | 'code'
    | 'line'
    | 'chipFill'
    | 'chipInk'
    | 'tick'
    | 'goodFill'
    | 'goodBar'
    | 'badFill'
    | 'badBar'
    | 'noteFill'
    | 'noteBar'
    | 'cursor',
    number
  >
>;

export type RichEditorProps = ViewProps & {
  /** The note's text as written (Markdown); the box shows it formatted. */
  value: string;
  /** How many of the box's changes (onChangeText's eventCount) `value` takes in. */
  eventCount: number;
  /** Where to put the cursor, with `value` (after a command); null: where the student puts it. */
  selection?: { start: number; end: number } | null;
  colors?: RichEditorColors;
  fontSize?: number;
  /** Whether the text follows the phone's font size setting (sp) or not (dp). */
  fontScaling?: boolean;
  /** Each line this many times its size (a text box on a handwritten page); else the note page's. */
  lineHeight?: number;
  fontFamily?: string;
  placeholder?: string;
  placeholderColor?: number;
  editable?: boolean;
  maxLength?: number;
  autoFocus?: boolean;
  onChangeText?: (event: { nativeEvent: RichEditorChangeEvent }) => void;
  onSelectionChange?: (event: { nativeEvent: RichEditorSelectionEvent }) => void;
  /** The cursor came into the box (focused) or left it. One event: React Native has onFocus and onBlur for every view. */
  onFocusChange?: (event: { nativeEvent: { focused: boolean } }) => void;
  onContentSize?: (event: { nativeEvent: RichEditorSizeEvent }) => void;
};

export type RichEditorHandle = {
  focus(): Promise<void>;
  blur(): Promise<void>;
};

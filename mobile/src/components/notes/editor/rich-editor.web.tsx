// The web's text box that shows a note formatted as it is typed (rich-editor.tsx has Android's, and
// says what it does): the marks ("**", "# ", ":::") are hidden, and bullets, checkboxes, boxes,
// dividing lines and tables are drawn. The text stays the note's Markdown. The editing is in
// markdown-view.ts; this puts it on the screen and keeps it in step with the app's text.

import type { EditorView } from '@codemirror/view';
import { useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, type ComponentProps, type CSSProperties } from 'react';
import { View } from 'react-native';

import type { EditorLook } from '@/components/notes/editor/look';
import { createMarkdownView, measureTablesAgain, setMarkdown, setShown, type Measure } from '@/components/notes/editor/markdown-view';
import type { RichEditor as NativeRichEditor } from '@/components/notes/editor/rich-editor';
import { TextWithTables, type TextBoxProps } from '@/components/notes/table/tables-in-text';
import { AppFontContext, PHONE_FONT } from '@/lib/react-native-app-font';

import type { RichEditorHandle } from '../../../../modules/ink-canvas';

export type { RichEditorHandle };

/** Every browser has it. */
export const richEditorAvailable = true;

/**
 * Nothing to do in a browser: the sheet about to open takes the cursor (and puts a phone's keyboard
 * down), and gives it back to the text when it closes, which it can only do if the text had it.
 */
export function dismissKeyboard() {}

/** The box's colours from the editor's look (light or dark), as the CSS variables markdown-view.ts uses. */
function lookVariables(look: EditorLook, text?: string): Record<`--re-${string}`, string> {
  return {
    '--re-text': text ?? look.text,
    '--re-accent': look.accent,
    '--re-secondary': look.secondary,
    '--re-link': look.link,
    '--re-highlight': look.highlight,
    '--re-code': look.code,
    '--re-line': look.syntax,
    '--re-page': look.page,
    '--re-chip': look.tiles.neutral.fill,
    '--re-chip-ink': look.tiles.neutral.ink,
    '--re-good-fill': look.tiles.green.fill,
    '--re-good-ink': look.tiles.green.ink,
    '--re-bad-fill': look.tiles.red.fill,
    '--re-bad-ink': look.tiles.red.ink,
    '--re-note-fill': look.tiles.purple.fill,
    '--re-note-ink': look.tiles.purple.ink,
  };
}

/** Measures words in the font they are drawn in. */
function measureIn(host: HTMLElement): Measure {
  const canvas = document.createElement('canvas').getContext('2d');
  return (words, style) => {
    const { fontSize, fontFamily } = getComputedStyle(host);
    if (!canvas) return words.length * parseFloat(fontSize) * 0.55;
    canvas.font = `${style.italic ? 'italic ' : ''}${style.bold ? 700 : 400} ${fontSize} ${style.code ? 'monospace' : fontFamily}`;
    return canvas.measureText(words).width;
  };
}

/** The same props as the Android box, whose ones for a handwritten page's text box it doesn't use. */
export function RichEditor({ onEdit, ...props }: ComponentProps<typeof NativeRichEditor>) {
  return onEdit ? <TextWithTables {...props} Box={TextBox} onEdit={onEdit} /> : <TextBox {...props} />;
}

function TextBox({
  value,
  onChangeText,
  selection,
  onSelectionChange,
  onFocus,
  onBlur,
  onShortcut,
  look,
  textColor,
  fontSize = 18,
  lineHeight = 28 / 18,
  fontFamily,
  placeholder,
  placeholderColor,
  minHeight = 0,
  autoFocus = false,
  accessibilityLabel,
  testID,
  style,
  cell,
  gaps,
  onGaps,
  onEnterGap,
  ref,
}: TextBoxProps) {
  const appFont = useContext(AppFontContext);
  const family = fontFamily ?? appFont ?? PHONE_FONT;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // Texts typed here that the app hasn't passed back yet: one of them coming back is old news.
  const sent = useRef<string[]>([]);
  // What the view starts with, and the handlers it calls: always the last ones given.
  const align = cell?.align;
  const bold = cell?.bold ?? false;
  const shown = useMemo(() => ({ cell: align ? { align, bold } : null, gaps: gaps ?? null }), [align, bold, gaps]);
  const latest = useRef({ value, onChangeText, onSelectionChange, onFocus, onBlur, onShortcut, onGaps, onEnterGap, shown });
  useLayoutEffect(() => {
    latest.current = { value, onChangeText, onSelectionChange, onFocus, onBlur, onShortcut, onGaps, onEnterGap, shown };
  });

  useLayoutEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const made = createMarkdownView({
      parent,
      text: latest.current.value,
      label: accessibilityLabel,
      placeholder,
      measure: measureIn(parent),
      onChange: (text) => {
        sent.current.push(text);
        latest.current.onChangeText(text);
      },
      onSelect: (now) => latest.current.onSelectionChange?.({ nativeEvent: { selection: now } }),
      onFocus: () => latest.current.onFocus?.(),
      onBlur: () => latest.current.onBlur?.(),
      onShortcut: (key) => latest.current.onShortcut?.(key) ?? false,
      shown: latest.current.shown,
      onGaps: (places) => latest.current.onGaps?.(places),
      onEnterGap: (table, from) => latest.current.onEnterGap?.(table, from),
    });
    view.current = made;
    sent.current = [];
    if (autoFocus) made.focus();
    return () => {
      view.current = null;
      made.destroy();
    };
  }, [accessibilityLabel, placeholder, autoFocus]);

  // A cell's side, or how much room the tables need.
  useLayoutEffect(() => {
    if (view.current) setShown(view.current, shown);
  }, [shown]);

  // The app's text, and where a command or undo puts the cursor.
  useLayoutEffect(() => {
    const now = view.current;
    if (!now) return;
    const known = sent.current.indexOf(value);
    if (known >= 0) sent.current.splice(0, known + 1);
    // Typing went on since the app got this text: the box is ahead of it.
    if (known >= 0 && sent.current.length > 0 && !selection) return;
    sent.current = [];
    setMarkdown(now, value, selection);
    // Back to the text, from the toolbar's button or menu.
    if (selection) now.focus();
  }, [value, selection]);

  // The columns of tables follow the font, also once it has loaded.
  useEffect(() => {
    let cancelled = false;
    const again = () => {
      if (!cancelled && view.current) measureTablesAgain(view.current);
    };
    again();
    void document.fonts?.ready.then(again);
    return () => {
      cancelled = true;
    };
  }, [fontSize, family]);

  useImperativeHandle(
    ref,
    (): RichEditorHandle => ({
      focus: async () => view.current?.focus(),
      blur: async () => view.current?.contentDOM.blur(),
    }),
    [],
  );

  const variables = {
    ...lookVariables(look, textColor),
    '--re-placeholder': placeholderColor ?? look.secondary,
    '--re-size': `${fontSize}px`,
    '--re-line-height': String(lineHeight),
    '--re-min-height': `${minHeight}px`,
    '--re-font': family,
    fontSize,
    fontFamily: family,
  } as CSSProperties;
  return (
    <View style={style} testID={testID}>
      <div ref={host} style={variables} />
    </View>
  );
}

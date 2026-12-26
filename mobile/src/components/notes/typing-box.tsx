// The box typed in on a handwritten page, shared by the Skia page (skia-ink-canvas.android.tsx)
// and the native page's test screen (src/app/dev/ink-poc.tsx), which keeps its texts in Kotlin.

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, Text, TextInput, View, type TextLayoutEvent } from 'react-native';

import type { InkEditor } from '@/components/notes/handwriting';
import { useColors } from '@/components/ui';
import { MAX_TEXT_LENGTH, textLineHeight, textWrapWidth, type InkText } from '@/lib/ink';
import { PHONE_FONT } from '@/lib/react-native-app-font';

/** What the box changes as it is typed in: the text, and the page once typing is done. */
export type TypingEditor = Pick<InkEditor, 'editText' | 'deleteText'> & {
  finishTyping: (last?: Partial<InkText>) => unknown;
};

/** Height of the row of buttons on a box being typed in. */
export const TYPING_BUTTONS = 44;

/** The bin and the tick on a box being typed in, at its right; `left` goes at its left. */
export function TypingButtons({ onDelete, onDone, left }: { onDelete: () => void; onDone: () => void; left?: ReactNode }) {
  const colors = useColors();
  return (
    <View className="flex-row gap-2" style={{ height: TYPING_BUTTONS, alignItems: 'center' }}>
      {left}
      <View className="flex-1" />
      <Pressable
        onPress={onDelete}
        accessibilityRole="button"
        accessibilityLabel="Delete this text"
        className="h-9 w-9 items-center justify-center rounded-full border border-line bg-card active:bg-surface"
      >
        <MaterialCommunityIcons name="delete-outline" size={20} color={colors.alert} />
      </Pressable>
      <Pressable
        onPress={onDone}
        accessibilityRole="button"
        accessibilityLabel="Done typing"
        className="h-9 w-9 items-center justify-center rounded-full bg-primary active:opacity-80"
      >
        <MaterialCommunityIcons name="check" size={20} color={colors.white} />
      </Pressable>
    </View>
  );
}

/** The dashed line round a box being typed in. */
export function TypingFrame() {
  const colors = useColors();
  return (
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
  );
}

/**
 * The box being typed in, where its text is on the page and the size it is drawn there. The
 * lines are taken as the phone shows them (the same font, size and width), so the text wraps the
 * same way wherever the page is drawn.
 */
export function TypingBox({ editor, text, scale, onDone }: { editor: TypingEditor; text: InkText; scale: number; onDone: () => void }) {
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

  const buttons = <TypingButtons onDelete={remove} onDone={finish} />;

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
        <TypingFrame />
      </View>
      {above ? null : buttons}
    </View>
  );
}

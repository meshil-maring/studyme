import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps } from 'react';
import { useEffect, useState } from 'react';
import { Keyboard, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { scaled, useColors } from '@/components/ui';
import type { RichTextEditor, RichTextTool } from '@/components/ui/rich-text-input';

type BarIcon = ComponentProps<typeof MaterialCommunityIcons>['name'];

/**
 * Tools that add a block or go somewhere else: they live under "+" (with the attachments), so the
 * bar keeps to writing and formatting.
 */
export const ADD_MENU_TOOLS = new Set(['Table', 'Advantages box', 'Limitations box', 'Key points box', 'Link to a note', 'Mark this place']);

/** Whether the phone's keyboard is up. */
export function useKeyboardShown() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setShown(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setShown(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return shown;
}

function BarButton({
  icon,
  label,
  onPress,
  active = false,
  disabled = false,
}: {
  icon: BarIcon;
  label: string;
  onPress: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      className={`h-12 w-11 items-center justify-center rounded-lg active:bg-line ${disabled ? 'opacity-40' : ''}`}
    >
      <MaterialCommunityIcons name={icon} size={scaled(24)} color={active ? colors.primary : colors.muted} />
    </Pressable>
  );
}

/**
 * The bar along the bottom of the note page on Android, which rides on top of the keyboard: add,
 * voice, picture and handwriting first, then the text's formatting (for a plain note), and a key
 * to put the keyboard away.
 */
export function NoteKeyboardBar({
  editor,
  preview,
  onTogglePreview,
  onAdd,
  onImage,
  onHandwrite,
  onShowKeyboard,
}: {
  /** The note's text, for a plain note; null when the text is in several boxes (Cornell). */
  editor: RichTextEditor | null;
  preview: boolean;
  onTogglePreview: () => void;
  onAdd: () => void;
  onImage: () => void;
  /** Null when the note can't be handwritten. */
  onHandwrite: (() => void) | null;
  /** Puts the cursor back in the text; null when there is no one box to go to. */
  onShowKeyboard: (() => void) | null;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const keyboardShown = useKeyboardShown();
  const formatting = editor?.tools.filter((tool: RichTextTool) => !ADD_MENU_TOOLS.has(tool.label)) ?? [];

  return (
    <View
      className="flex-row items-center border-t border-line bg-surface"
      // With the keyboard down, keep clear of the gesture bar.
      style={{ paddingBottom: keyboardShown ? 0 : insets.bottom }}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        className="flex-1"
        contentContainerClassName="items-center px-1"
      >
        <BarButton icon="plus" label="Add to the note" onPress={onAdd} />
        {editor?.startVoice ? <BarButton icon="microphone-outline" label="Voice typing" onPress={editor.startVoice} /> : null}
        <BarButton icon="image-outline" label="Add an image" onPress={onImage} />
        {onHandwrite ? <BarButton icon="draw" label="Write by hand" onPress={onHandwrite} /> : null}
        {editor ? (
          <>
            <View className="mx-1 h-6 w-px" style={{ backgroundColor: colors.line }} />
            {formatting.map((tool) => (
              <BarButton key={tool.label} icon={tool.icon} label={tool.label} disabled={preview} onPress={() => editor.applyTool(tool)} />
            ))}
            <BarButton
              icon={preview ? 'pencil-outline' : 'eye-outline'}
              label={preview ? 'Back to writing' : 'Preview'}
              active={preview}
              onPress={onTogglePreview}
            />
          </>
        ) : null}
      </ScrollView>
      {keyboardShown ? (
        <BarButton icon="keyboard-close-outline" label="Hide the keyboard" onPress={() => Keyboard.dismiss()} />
      ) : onShowKeyboard ? (
        <BarButton icon="keyboard-outline" label="Show the keyboard" onPress={onShowKeyboard} />
      ) : null}
    </View>
  );
}

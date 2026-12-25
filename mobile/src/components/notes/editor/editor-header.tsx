import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps } from 'react';
import { Pressable, TextInput, View, type TextStyle } from 'react-native';

import type { EditorLook } from '@/components/notes/editor/look';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

function HeaderButton({
  icon,
  label,
  look,
  onPress,
  disabled = false,
}: {
  icon: ComponentProps<typeof MaterialCommunityIcons>['name'];
  label: string;
  look: EditorLook;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      className="h-12 w-11 items-center justify-center rounded-full active:opacity-60"
      style={{ opacity: disabled ? 0.35 : 1 }}
    >
      <MaterialCommunityIcons name={icon} size={26} color={look.text} />
    </Pressable>
  );
}

/**
 * The note page's top bar: back (which keeps the note), the note's title (typed in place), undo and
 * redo for its text, and its settings.
 */
export function EditorHeader({
  look,
  title,
  onChangeTitle,
  placeholder,
  onBack,
  onSettings,
  history,
  saving = false,
}: {
  look: EditorLook;
  title: string;
  onChangeTitle: (title: string) => void;
  placeholder: string;
  onBack: () => void;
  onSettings: () => void;
  /** Undo and redo for the note's text; null when the page has none (handwriting has its own). */
  history: { canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void } | null;
  saving?: boolean;
}) {
  return (
    <View className="flex-row items-center gap-1 px-1" style={{ minHeight: 56 }}>
      <HeaderButton icon={saving ? 'timer-sand' : 'arrow-left'} label="Back (keeps the note)" look={look} onPress={onBack} />
      <TextInput
        value={title}
        onChangeText={(text) => onChangeTitle(text.replace(/\n/g, ' '))}
        placeholder={placeholder}
        placeholderTextColor={look.secondary}
        accessibilityLabel="Title"
        returnKeyType="done"
        numberOfLines={1}
        // minWidth 0: a long title shrinks, so the buttons beside it stay on the screen.
        style={[NO_WEB_FOCUS_RING, { color: look.text, fontSize: 21, fontWeight: '700', paddingVertical: 6, minWidth: 0 }]}
        className="flex-1 px-1"
      />
      {history ? (
        <>
          <HeaderButton icon="undo-variant" label="Undo" look={look} disabled={!history.canUndo} onPress={history.undo} />
          <HeaderButton icon="redo-variant" label="Redo" look={look} disabled={!history.canRedo} onPress={history.redo} />
        </>
      ) : null}
      <HeaderButton icon="cog-outline" label="Note settings" look={look} onPress={onSettings} />
    </View>
  );
}

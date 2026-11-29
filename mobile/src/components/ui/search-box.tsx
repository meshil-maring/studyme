import { Pressable, TextInput, View, type TextStyle } from 'react-native';

import { Icon, useColors } from '@/components/ui';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

/** A rounded search field with a clear (×) button once something is typed. */
export function SearchBox({
  value,
  onChangeText,
  placeholder,
  className = '',
  autoFocus = false,
  compact = false,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  className?: string;
  /** Opens the keyboard as soon as the box shows. */
  autoFocus?: boolean;
  /** A shorter box, for a header row. */
  compact?: boolean;
}) {
  const colors = useColors();
  return (
    <View className={`flex-row items-center gap-2 bg-surface ${compact ? 'h-[38px] rounded-2xl px-3' : 'rounded-2xl px-4'} ${className}`}>
      <Icon name="search" size={22} color={colors.muted} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.faint}
        accessibilityLabel={placeholder}
        returnKeyType="search"
        autoFocus={autoFocus}
        autoCorrect={false}
        style={NO_WEB_FOCUS_RING}
        className={`min-w-0 flex-1 text-base text-ink ${compact ? 'py-1' : 'py-3.5'}`}
      />
      {value.length > 0 ? (
        <Pressable onPress={() => onChangeText('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search">
          <Icon name="close-circle" size={22} color={colors.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

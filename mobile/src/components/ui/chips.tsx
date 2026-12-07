import { Pressable, Text, View } from 'react-native';

/** A row of choices where one is picked, e.g. Short / Medium / Detailed. */
export function Chips<T extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={String(option.value)}
            onPress={() => onChange(option.value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            className={`rounded-full px-4 py-2 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
          >
            <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

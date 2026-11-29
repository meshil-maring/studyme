import { Pressable, View } from 'react-native';

import { Icon, useColors, type IconName } from '@/components/ui';
import { VIEW_LAYOUTS, type ViewLayout } from '@/data/settings';

const OPTIONS: Record<ViewLayout, { label: string; icon: IconName }> = {
  list: { label: 'List view', icon: 'list' },
  grid: { label: 'Grid view', icon: 'grid-outline' },
  compact: { label: 'Compact view', icon: 'reorder-four-outline' },
};

/** Three small buttons for how a list is laid out: list, grid or compact. */
export function ViewSwitch({ value, onChange }: { value: ViewLayout; onChange: (next: ViewLayout) => void }) {
  const colors = useColors();
  return (
    <View className="flex-row rounded-full bg-surface p-0.5">
      {VIEW_LAYOUTS.map((layout) => {
        const on = layout === value;
        return (
          <Pressable
            key={layout}
            onPress={() => onChange(layout)}
            hitSlop={{ top: 6, bottom: 6 }}
            accessibilityRole="button"
            accessibilityLabel={OPTIONS[layout].label}
            accessibilityState={{ selected: on }}
            className={`h-8 w-9 items-center justify-center rounded-full ${on ? 'bg-primary' : 'active:bg-line'}`}
          >
            <Icon name={OPTIONS[layout].icon} size={18} color={on ? colors.white : colors.muted} />
          </Pressable>
        );
      })}
    </View>
  );
}

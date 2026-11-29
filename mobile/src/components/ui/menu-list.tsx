import { router, type Href } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

import { Icon, type IconName, useColors } from '@/components/ui';

export type MenuItem = { icon: IconName; title: string; subtitle: string; href: Href; soon?: boolean };

/** A card of rows that each open a page: the More tab and the pages under it. */
export function MenuList({ items }: { items: MenuItem[] }) {
  const colors = useColors();
  return (
    <View className="overflow-hidden rounded-3xl bg-surface">
      {items.map((item, i) => (
        <Pressable
          key={item.title}
          onPress={() => router.push(item.href)}
          accessibilityRole="button"
          className={`flex-row items-center gap-4 p-4 active:bg-line ${i > 0 ? 'border-t border-line' : ''}`}
        >
          <View className="h-11 w-11 items-center justify-center rounded-xl bg-primary">
            <Icon name={item.icon} size={22} color={colors.white} />
          </View>
          <View className="flex-1">
            <View className="flex-row items-center gap-2">
              <Text className="text-base font-bold text-ink">{item.title}</Text>
              {item.soon ? (
                <View className="rounded-full bg-calm-soft px-2 py-0.5">
                  <Text className="text-xs font-semibold text-calm">Soon</Text>
                </View>
              ) : null}
            </View>
            <Text className="text-sm text-muted">{item.subtitle}</Text>
          </View>
          <Icon name="chevron-forward" size={18} color={colors.muted} />
        </Pressable>
      ))}
    </View>
  );
}

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { router, type Href } from 'expo-router';
import type { ComponentProps } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Icon, scaled, useColors } from '@/components/ui';

export type ActionTile = {
  icon: ComponentProps<typeof MaterialCommunityIcons>['name'];
  /** A #rrggbb colour for the icon; its box gets a faint wash of it, in both themes. */
  tint: string;
  title: string;
  subtitle: string;
  href: Href;
};

/** Tool cards, two to a row. */
export function ActionTiles({ tiles }: { tiles: ActionTile[] }) {
  const colors = useColors();
  const rows = tiles.flatMap((_, i) => (i % 2 === 0 ? [tiles.slice(i, i + 2)] : []));
  return (
    <View className="gap-3">
      {rows.map((row) => (
        <View key={row[0].title} className="flex-row gap-3">
          {row.map((tile) => (
            <Pressable
              key={tile.title}
              onPress={() => router.push(tile.href)}
              accessibilityRole="button"
              className="flex-1 flex-row items-center gap-2 rounded-2xl border border-line bg-card p-3 active:bg-surface"
            >
              <View
                className="h-14 w-14 items-center justify-center rounded-xl"
                style={{ backgroundColor: `${tile.tint}1f` }}
              >
                <MaterialCommunityIcons name={tile.icon} size={scaled(30)} color={tile.tint} />
              </View>
              <View className="flex-1">
                <Text className="text-base font-bold text-ink">{tile.title}</Text>
                <Text className="text-xs text-muted">{tile.subtitle}</Text>
              </View>
              <Icon name="chevron-forward" size={16} color={colors.muted} />
            </Pressable>
          ))}
          {/* A last tile on its own keeps to half the row, like the rest. */}
          {row.length === 1 ? <View className="flex-1" /> : null}
        </View>
      ))}
    </View>
  );
}

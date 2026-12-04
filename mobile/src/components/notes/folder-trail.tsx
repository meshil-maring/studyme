import { router } from 'expo-router';
import { Fragment } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Icon, useColors } from '@/components/ui';
import type { FolderCrumb } from '@/data/types';

/**
 * Where something is saved, shown like a file path: Notes › Learning paths › Python › 1. Basics.
 * Each folder opens in Notes. `extra` is a last, not-yet-made folder shown faded (e.g. the new
 * path's own folder), and `onMove` adds a Move button.
 */
export function FolderTrail({
  label,
  crumbs,
  extra,
  onMove,
  moveLabel = 'Move',
}: {
  label: string;
  crumbs: FolderCrumb[];
  extra?: string;
  onMove?: () => void;
  moveLabel?: string;
}) {
  const colors = useColors();
  const open = (id: string | null) => (id ? router.push({ pathname: '/folder/[id]', params: { id } }) : router.push('/notes'));
  const last = crumbs.at(-1);

  return (
    <View className="gap-2 rounded-2xl border border-line bg-surface p-3">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-xs font-semibold uppercase tracking-wide text-muted">{label}</Text>
        {onMove ? (
          <Pressable
            onPress={onMove}
            accessibilityRole="button"
            hitSlop={8}
            className="flex-row items-center gap-1 rounded-full border border-line bg-card px-2.5 py-1 active:bg-line"
          >
            <Icon name="folder-open-outline" size={14} color={colors.primary} />
            <Text className="text-xs font-semibold text-primary">{moveLabel}</Text>
          </Pressable>
        ) : null}
      </View>
      <View className="flex-row flex-wrap items-center gap-1" accessibilityLabel={`${label}: ${['Notes', ...crumbs.map((c) => c.name), extra].filter(Boolean).join(', ')}`}>
        <Segment icon="home-outline" name="Notes" onPress={() => open(null)} />
        {crumbs.map((c) => (
          <Fragment key={c.id}>
            <Icon name="chevron-forward" size={12} color={colors.faint} />
            <Segment icon={c === last && !extra ? 'folder-open' : 'folder'} name={c.name} strong={c === last && !extra} onPress={() => open(c.id)} />
          </Fragment>
        ))}
        {extra ? (
          <>
            <Icon name="chevron-forward" size={12} color={colors.faint} />
            <View className="flex-row items-center gap-1 rounded-lg border border-dashed border-line px-1.5 py-1">
              <Icon name="folder-outline" size={14} color={colors.muted} />
              <Text className="text-xs font-semibold text-muted">{extra}</Text>
            </View>
          </>
        ) : null}
      </View>
    </View>
  );
}

function Segment({ icon, name, strong = false, onPress }: { icon: 'home-outline' | 'folder' | 'folder-open'; name: string; strong?: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="link" accessibilityLabel={`Open ${name}`} className="flex-row items-center gap-1 rounded-lg px-1.5 py-1 active:bg-line">
      <Icon name={icon} size={14} color={icon === 'home-outline' ? colors.muted : colors.warning} />
      <Text className={`text-xs ${strong ? 'font-bold text-ink' : 'font-semibold text-muted'}`} numberOfLines={1}>
        {name}
      </Text>
    </Pressable>
  );
}

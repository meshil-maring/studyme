import { Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, scaled, type IconName, useColors } from '@/components/ui';

export type SheetAction = {
  icon: IconName;
  label: string;
  onPress: () => void;
  tone?: 'default' | 'danger';
  /** Colours the icon tile, to tell the kinds of action apart at a glance. */
  tint?: 'primary' | 'calm' | 'cta' | 'warning';
  /** Any other colour for the icon tile, e.g. a mark's own; used instead of `tint`. */
  color?: string;
  /** A small count or word at the end of the row, e.g. 6. */
  badge?: string | number;
  /** Makes it an on / off switch, showing this state. The sheet stays open, so the change is seen. */
  checked?: boolean;
  /** Starts a new group (its own card), to set it apart from the actions before it. */
  divider?: boolean;
  /** A small title over the group this action starts, e.g. "Sort by". Starts a new group. */
  heading?: string;
  /** Shows it as the chosen one of a group (a tick at the end). */
  selected?: boolean;
};

/** A short list of actions that slides up from the bottom, e.g. Rename / Delete for a folder. */
export function ActionSheet({
  visible,
  title,
  subtitle,
  wrapSubtitle = false,
  actions,
  onClose,
}: {
  visible: boolean;
  title: string;
  subtitle?: string;
  /** Shows the whole subtitle, on as many lines as it needs, instead of one line cut short. */
  wrapSubtitle?: boolean;
  actions: SheetAction[];
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();

  // Split into groups: at a divider, and before the first danger action.
  const groups: SheetAction[][] = [];
  actions.forEach((action, i) => {
    const previous = actions[i - 1];
    const startsGroup =
      i === 0 || action.divider || action.heading !== undefined || (action.tone === 'danger' && previous?.tone !== 'danger');
    if (startsGroup) groups.push([action]);
    else groups[groups.length - 1].push(action);
  });

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable className="flex-1 bg-black/50" onPress={onClose} accessibilityLabel="Close menu" />
      <View
        className="w-full self-center rounded-t-3xl border-t border-line bg-page px-4 pt-2"
        style={{ maxWidth: scaled(560), paddingBottom: insets.bottom + scaled(12) }}
      >
        <View className="mb-3 h-1 w-10 self-center rounded-full bg-line" />
        <View className="mb-3 px-1">
          <Text className="text-lg font-bold text-ink" numberOfLines={1}>
            {title}
          </Text>
          {subtitle ? (
            <Text className="text-sm text-muted" numberOfLines={wrapSubtitle ? undefined : 1}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        {/* A long list (every deck, to move cards to) scrolls; a short one is as tall as it needs. */}
        <ScrollView style={{ flexGrow: 0, maxHeight: height * 0.7 }} contentContainerClassName="gap-3" alwaysBounceVertical={false}>
          {groups.map((group, g) => (
            <View key={g} className="gap-1.5">
            {group[0].heading ? (
              <Text className="px-1 text-xs font-bold uppercase tracking-wide text-muted">{group[0].heading}</Text>
            ) : null}
            <View className="overflow-hidden rounded-2xl bg-surface">
              {group.map((action, i) => {
                const danger = action.tone === 'danger';
                const isSwitch = action.checked !== undefined;
                const accent = danger ? colors.alert : action.color ? action.color : action.tint ? colors[action.tint] : colors.muted;
                return (
                  <View key={`${i} ${action.label}`}>
                    {i > 0 ? <View className="h-px bg-line" style={{ marginLeft: scaled(56) }} /> : null}
                    <Pressable
                      onPress={() => {
                        if (!isSwitch) onClose();
                        action.onPress();
                      }}
                      accessibilityRole={isSwitch ? 'switch' : 'button'}
                      accessibilityLabel={action.label}
                      accessibilityState={
                        isSwitch ? { checked: action.checked } : action.selected !== undefined ? { selected: action.selected } : undefined
                      }
                      className="flex-row items-center gap-3 px-3 py-2.5 active:bg-line"
                    >
                      <View
                        className="items-center justify-center rounded-xl"
                        style={{ width: scaled(32), height: scaled(32), backgroundColor: `${accent}22` }}
                      >
                        <Icon name={action.icon} size={18} color={accent} />
                      </View>
                      <Text className={`flex-1 text-base font-medium ${danger ? 'text-alert' : 'text-ink'}`}>
                        {action.label}
                      </Text>
                      {action.badge !== undefined ? (
                        <View className="min-w-6 items-center rounded-full bg-line px-2 py-0.5">
                          <Text className="text-xs font-semibold text-muted">{action.badge}</Text>
                        </View>
                      ) : null}
                      {isSwitch ? (
                        <View className={`h-6 w-11 justify-center rounded-full px-0.5 ${action.checked ? 'bg-primary' : 'bg-line'}`}>
                          <View className={`h-5 w-5 rounded-full bg-white ${action.checked ? 'self-end' : 'self-start'}`} />
                        </View>
                      ) : null}
                      {action.selected ? <Icon name="checkmark" size={20} color={colors.primary} /> : null}
                    </Pressable>
                  </View>
                );
              })}
            </View>
            </View>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

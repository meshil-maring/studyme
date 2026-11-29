import { Modal, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, scaled, type IconName, useColors } from '@/components/ui';

export type SheetAction = {
  icon: IconName;
  label: string;
  onPress: () => void;
  tone?: 'default' | 'danger';
  /** Makes it an on / off switch, showing this state. The sheet stays open, so the change is seen. */
  checked?: boolean;
  /** A thin line above, to set it apart from the actions before it. */
  divider?: boolean;
};

/** A short list of actions that slides up from the bottom, e.g. Rename / Delete for a folder. */
export function ActionSheet({
  visible,
  title,
  actions,
  onClose,
}: {
  visible: boolean;
  title: string;
  actions: SheetAction[];
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable className="flex-1 bg-black/40" onPress={onClose} accessibilityLabel="Close menu" />
      <View className="rounded-t-3xl bg-page px-5 pt-3" style={{ paddingBottom: insets.bottom + scaled(16) }}>
        <View className="mb-4 h-1.5 w-12 self-center rounded-full bg-line" />
        <Text className="mb-3 text-xl font-bold text-ink" numberOfLines={1}>
          {title}
        </Text>
        <View className="gap-2">
          {actions.map((action) => {
            const danger = action.tone === 'danger';
            const isSwitch = action.checked !== undefined;
            return (
              <View key={action.label} className="gap-2">
                {action.divider ? <View className="mx-1 my-1 h-px bg-line" /> : null}
                <Pressable
                  onPress={() => {
                    if (!isSwitch) onClose();
                    action.onPress();
                  }}
                  accessibilityRole={isSwitch ? 'switch' : 'button'}
                  accessibilityState={isSwitch ? { checked: action.checked } : undefined}
                  className="flex-row items-center gap-4 rounded-2xl bg-surface p-4 active:bg-line"
                >
                  <Icon name={action.icon} size={24} color={danger ? colors.alert : colors.ink} />
                  <Text className={`flex-1 text-base font-semibold ${danger ? 'text-alert' : 'text-ink'}`}>{action.label}</Text>
                  {isSwitch ? (
                    <View className={`h-6 w-11 justify-center rounded-full px-0.5 ${action.checked ? 'bg-primary' : 'bg-line'}`}>
                      <View className={`h-5 w-5 rounded-full bg-white ${action.checked ? 'self-end' : 'self-start'}`} />
                    </View>
                  ) : null}
                </Pressable>
              </View>
            );
          })}
        </View>
      </View>
    </Modal>
  );
}

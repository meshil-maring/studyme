import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { scaled } from '@/components/ui';
import { formatSize, getAbout, type About, type ItemKind } from '@/data/about';
import { fullDate } from '@/lib/details';

/** One line of the sheet; rows with an empty value are left out. */
export type Detail = { label: string; value: string | null | undefined };

/** The rows every item has: when it was made and changed, and the AI app that made it. */
export function historyDetails(item: { createdAt: string; updatedAt: string; createdBy?: string | null }): Detail[] {
  return [
    { label: 'Created', value: fullDate(item.createdAt) },
    { label: 'Updated', value: fullDate(item.updatedAt) },
    { label: 'Created by', value: item.createdBy },
  ];
}

/** Facts about a deck, card, folder or note, sliding up from the bottom. */
export function DetailsSheet({
  visible,
  title,
  details,
  item,
  onClose,
}: {
  visible: boolean;
  title: string;
  details: Detail[];
  /** What the sheet is about, to add its size and tags. */
  item?: { kind: ItemKind; id: string };
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const db = useSQLiteContext();
  const [about, setAbout] = useState<(About & { id: string }) | null>(null);
  const kind = visible ? item?.kind : undefined;
  const id = visible ? item?.id : undefined;

  useEffect(() => {
    if (!kind || !id) return;
    let current = true;
    getAbout(db, kind, id)
      .then((found) => {
        if (current) setAbout({ ...found, id });
      })
      // The rest of the details still show.
      .catch((error: unknown) => console.warn('Could not work out the size:', error));
    return () => {
      current = false;
    };
  }, [db, kind, id]);

  const rows =
    about && about.id === id
      ? [
          ...details,
          { label: 'Tags', value: about.tags && (about.tags.join(', ') || 'None') },
          { label: 'Size', value: formatSize(about.bytes) },
        ]
      : details;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable className="flex-1 bg-black/40" onPress={onClose} accessibilityLabel="Close details" />
      <View className="rounded-t-3xl bg-page px-5 pt-3" style={{ paddingBottom: insets.bottom + scaled(16) }}>
        <View className="mb-4 h-1.5 w-12 self-center rounded-full bg-line" />
        <Text className="mb-3 text-xl font-bold text-ink" numberOfLines={2}>
          {title}
        </Text>
        <ScrollView className="max-h-96 grow-0 rounded-2xl bg-surface px-4">
          {rows
            .filter((detail) => detail.value)
            .map((detail, i) => (
              <View key={detail.label} className={`flex-row justify-between gap-4 py-3 ${i > 0 ? 'border-t border-line' : ''}`}>
                <Text className="text-sm text-muted">{detail.label}</Text>
                <Text className="flex-1 text-right text-sm font-semibold text-ink">{detail.value}</Text>
              </View>
            ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

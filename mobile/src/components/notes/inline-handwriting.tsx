// Handwriting for a note's headings and questions, shown with the note's text in the
// standard view (the textbook view draws its own: components/textbook/pages.tsx).
import { Image } from 'expo-image';
import { Pressable, Text, View } from 'react-native';

import type { Handwriting } from '@/lib/ink';

type OpenPage = (page: string, title: string) => void;

/** One heading's or question's writing. Tap it to keep writing. */
export function InlineHandwriting({ writing, onOpen }: { writing: Handwriting; onOpen: OpenPage }) {
  return (
    <Pressable
      onPress={() => onOpen(writing.page, writing.title)}
      accessibilityRole="button"
      accessibilityLabel={`Your handwriting for ${writing.title}. Edit`}
      className="my-2 gap-2 active:opacity-80"
    >
      {writing.sheets.map((sheet, i) => (
        <View key={i} className="w-full overflow-hidden rounded-xl border border-line">
          <Image source={{ uri: sheet.uri }} contentFit="contain" style={{ width: '100%', aspectRatio: sheet.ratio }} accessible={false} />
        </View>
      ))}
    </Pressable>
  );
}

/** Writing with no heading on screen to sit under, each with the words it was written for. */
export function HandwritingList({ entries, onOpen }: { entries: Handwriting[]; onOpen: OpenPage }) {
  if (entries.length === 0) return null;
  return (
    <View className="gap-2">
      <Text className="px-1 text-sm font-bold uppercase tracking-wider text-muted">My handwriting</Text>
      {entries.map((writing) => (
        <View key={writing.page}>
          <Text className="px-1 text-base font-semibold text-ink">{writing.title}</Text>
          <InlineHandwriting writing={writing} onOpen={onOpen} />
        </View>
      ))}
    </View>
  );
}

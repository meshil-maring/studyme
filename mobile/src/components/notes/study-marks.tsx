import { Pressable, Text, View } from 'react-native';

import { Icon } from '@/components/ui';
import { ActionSheet } from '@/components/ui/action-sheet';
import type { StudyMark } from '@/data/types';
import { STUDY_MARKS } from '@/lib/study-marks';

const shown = (marks: StudyMark[]) => STUDY_MARKS.filter((m) => marks.includes(m.key));

/**
 * The marks' colours down the left edge of what it is in, shared evenly between them. The parent clips it
 * (overflow-hidden), so on a card it follows the rounded corners.
 */
export function StudyMarkEdge({ marks, named = false }: { marks: StudyMark[]; named?: boolean }) {
  const list = shown(marks);
  if (list.length === 0) return null;
  return (
    <View
      testID="study-mark-edge"
      pointerEvents="none"
      // Said by screen readers where the names aren't written beside it.
      accessibilityLabel={named ? `Marked ${list.map((m) => m.label).join(', ')}` : undefined}
      className="absolute bottom-0 left-0 top-0 w-1.5"
    >
      {list.map((m) => (
        <View key={m.key} className="flex-1" style={{ backgroundColor: m.color }} />
      ))}
    </View>
  );
}

/** The marks by name, each with its colour, under a note's title in a list. */
export function StudyMarkNames({ marks }: { marks: StudyMark[] }) {
  const list = shown(marks);
  if (list.length === 0) return null;
  return (
    <View className="mt-0.5 flex-row flex-wrap gap-x-3">
      {list.map((m) => (
        <View key={m.key} className="flex-row items-center gap-1">
          <View className="h-2 w-2 rounded-full" style={{ backgroundColor: m.color }} />
          <Text className="text-xs font-semibold text-muted">{m.label}</Text>
        </View>
      ))}
    </View>
  );
}

/** The marks as chips on the note's own page; tapping one opens the sheet to change them. */
export function StudyMarkChips({ marks, onPress }: { marks: StudyMark[]; onPress: () => void }) {
  const list = shown(marks);
  if (list.length === 0) return null;
  return (
    <View className="mt-2 flex-row flex-wrap gap-2">
      {list.map((m) => (
        <Pressable
          key={m.key}
          onPress={onPress}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`Marked ${m.label}. Change`}
          className="flex-row items-center gap-1.5 rounded-full px-3 py-1"
          style={{ backgroundColor: m.color }}
        >
          <Icon name={m.icon} size={14} color="#ffffff" />
          <Text className="text-sm font-semibold text-white">{m.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** "Mark as": a switch for each mark. Stays open, as a note can have several. */
export function StudyMarkSheet({
  visible,
  subtitle,
  marks,
  onToggle,
  onClose,
}: {
  visible: boolean;
  /** What is being marked: the note's title, or how many notes. */
  subtitle: string;
  /** The marks that are on (for several notes, on all of them). */
  marks: StudyMark[];
  onToggle: (mark: StudyMark, on: boolean) => void;
  onClose: () => void;
}) {
  return (
    <ActionSheet
      visible={visible}
      title="Mark as"
      subtitle={subtitle}
      onClose={onClose}
      actions={STUDY_MARKS.map((m) => ({
        icon: m.icon,
        label: m.label,
        color: m.color,
        checked: marks.includes(m.key),
        onPress: () => onToggle(m.key, !marks.includes(m.key)),
      }))}
    />
  );
}

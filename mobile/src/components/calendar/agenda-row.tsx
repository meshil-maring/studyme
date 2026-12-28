import { Pressable, Text, View } from 'react-native';

import { Icon, useColors } from '@/components/ui';
import type { AgendaItem, AgendaTone } from '@/lib/calendar';
import { showTime } from '@/lib/path-view';

/** The soft tile behind each kind's icon. */
export const TONE_SOFT: Record<AgendaTone, string> = {
  primary: 'bg-primary-soft',
  calm: 'bg-calm-soft',
  cta: 'bg-cta/15',
  alert: 'bg-alert/10',
  warning: 'bg-warning/15',
};

/** What a row's time column says, also read out. */
function timeText(item: AgendaItem): { top: string; bottom?: string; spoken: string } {
  if (item.minute === null) return { top: 'All day', spoken: 'All day' };
  if (item.until !== undefined) return { top: showTime(item.minute), bottom: showTime(item.until), spoken: `${showTime(item.minute)} to ${showTime(item.until)}` };
  return { top: showTime(item.minute), spoken: showTime(item.minute) };
}

/**
 * One thing on a Calendar day: its time, what it is and a line about it. Reminders, exams and study
 * sessions have a tick to mark them done; the rest show a chevron when they open something.
 */
export function AgendaRow({
  item,
  first,
  onPress,
  onToggleDone,
}: {
  item: AgendaItem;
  first: boolean;
  onPress?: () => void;
  onToggleDone?: () => void;
}) {
  const colors = useColors();
  const time = timeText(item);
  const own = item.kind === 'reminder' || item.kind === 'exam' || item.kind === 'study';
  const struck = own && item.done;
  const quiet = item.faded || struck;
  return (
    <View className={`flex-row items-center ${first ? '' : 'border-t border-line'}`}>
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={`${time.spoken}. ${item.title}. ${item.detail}${item.done ? '. Done' : ''}`}
        className="flex-1 flex-row items-center gap-3 py-3 pl-4 pr-2 active:bg-surface"
      >
        <View className="w-18">
          <Text className={`text-xs font-bold ${quiet ? 'text-muted' : 'text-ink'}`}>{time.top}</Text>
          {time.bottom ? <Text className="text-xs text-muted">{time.bottom}</Text> : null}
        </View>
        <View className={`h-9 w-9 items-center justify-center rounded-xl ${quiet ? 'bg-surface' : TONE_SOFT[item.tone]}`}>
          <Icon
            name={item.kind === 'session' && item.done ? 'checkmark' : item.icon}
            size={18}
            color={quiet ? colors.faint : item.kind === 'session' && item.done ? colors.calm : colors[item.tone]}
          />
        </View>
        <View className="flex-1">
          <Text className={`text-sm font-semibold ${quiet ? 'text-muted' : 'text-ink'} ${struck ? 'line-through' : ''}`} numberOfLines={2}>
            {item.title}
          </Text>
          {item.detail ? (
            <Text className="text-xs text-muted" numberOfLines={2}>
              {item.detail}
            </Text>
          ) : null}
        </View>
        {onPress && !onToggleDone ? <Icon name="chevron-forward" size={16} color={colors.muted} /> : null}
      </Pressable>
      {onToggleDone ? (
        <Pressable
          onPress={onToggleDone}
          hitSlop={6}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: item.done }}
          accessibilityLabel={`Done: ${item.title}`}
          className="mr-2 h-11 w-11 items-center justify-center rounded-full active:bg-surface"
        >
          <Icon name={item.done ? 'checkmark-circle' : 'ellipse-outline'} size={26} color={item.done ? colors.calm : colors.faint} />
        </Pressable>
      ) : null}
    </View>
  );
}

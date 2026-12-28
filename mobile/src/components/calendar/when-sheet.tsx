import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { TimeField } from '@/components/paths/parts';
import { Button, scaled } from '@/components/ui';
import { addDays, dayKey, fromDayKey } from '@/lib/dates';
import { dayLabel, showTime } from '@/lib/path-view';

import { DayField } from './day-field';

const LAST_MINUTE = 24 * 60 - 1;

/** `day` at `minute` past midnight, local time. */
export function dayAt(day: string, minute: number): Date {
  const date = fromDayKey(day);
  date.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
  return date;
}

/**
 * Picks a day and a time still to come, e.g. when a "Recall me" card should come back. Slides up
 * from the bottom; starts on `initial` (tomorrow at 09:00 if none).
 */
export function WhenSheet({
  visible,
  title,
  subtitle,
  initial,
  setLabel = 'Set',
  onClose,
  onSet,
}: {
  visible: boolean;
  title: string;
  subtitle?: string;
  initial?: Date | null;
  setLabel?: string;
  onClose: () => void;
  onSet: (at: Date) => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
        <Pressable className="flex-1 bg-black/50" onPress={onClose} accessibilityLabel="Close" />
        {/* Mounted only while open, so it starts fresh each time. */}
        {visible ? <WhenForm title={title} subtitle={subtitle} initial={initial} setLabel={setLabel} onClose={onClose} onSet={onSet} /> : null}
      </KeyboardAvoidingView>
    </Modal>
  );
}

function WhenForm({
  title,
  subtitle,
  initial,
  setLabel,
  onClose,
  onSet,
}: {
  title: string;
  subtitle?: string;
  initial?: Date | null;
  setLabel: string;
  onClose: () => void;
  onSet: (at: Date) => void;
}) {
  const insets = useSafeAreaInsets();
  const now = new Date();
  const today = dayKey(now);
  const start = initial && initial.getTime() > now.getTime() ? initial : null;
  const [day, setDay] = useState(start ? dayKey(start) : dayKey(addDays(now, 1)));
  const [minute, setMinute] = useState(start ? start.getHours() * 60 + start.getMinutes() : 9 * 60);
  const [problem, setProblem] = useState<string | null>(null);

  function set() {
    const at = dayAt(day, minute);
    if (at.getTime() <= Date.now()) {
      setProblem('Pick a time that hasn’t passed yet.');
      return;
    }
    onSet(at);
  }

  return (
    <View
      className="w-full self-center rounded-t-3xl border-t border-line bg-page px-4 pt-2"
      style={{ maxWidth: scaled(560), maxHeight: '85%', paddingBottom: insets.bottom + scaled(12) }}
    >
      <View className="mb-3 h-1 w-10 self-center rounded-full bg-line" />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 pb-2">
        <View className="px-1">
          <Text className="text-lg font-bold text-ink">{title}</Text>
          {subtitle ? <Text className="text-sm text-muted">{subtitle}</Text> : null}
        </View>
        <DayField
          label="Day"
          value={day}
          today={today}
          min={today}
          onChange={(d) => {
            setDay(d);
            setProblem(null);
          }}
        />
        <View className="rounded-2xl bg-surface p-3">
          <TimeField
            label="Time"
            value={minute}
            min={0}
            max={LAST_MINUTE}
            onChange={(m) => {
              setMinute(m);
              setProblem(null);
            }}
          />
        </View>
        <Text accessibilityLiveRegion="polite" className="px-1 text-sm text-muted">
          {dayLabel(day, today)} at {showTime(minute)}
        </Text>
        {problem ? <Text className="px-1 text-sm text-alert">{problem}</Text> : null}
        <View className="flex-row gap-2">
          <Button label="Cancel" variant="secondary" className="flex-1" onPress={onClose} />
          <Button label={setLabel} icon="checkmark" className="flex-1" onPress={set} />
        </View>
      </ScrollView>
    </View>
  );
}

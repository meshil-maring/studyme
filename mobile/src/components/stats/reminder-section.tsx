import type { SQLiteDatabase } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';

import { Section, Stepper } from '@/components/stats/parts';
import { useColors } from '@/components/ui';
import { getReminder, setReminder, type Reminder } from '@/data/reminders';
import { WEEKDAY_NAMES } from '@/lib/dates';
import { applyReminder, remindersSupported } from '@/services/reminders';

const two = (n: number) => String(n).padStart(2, '0');

/** When to be reminded to study, on this device. */
export function ReminderSection({ db }: { db: SQLiteDatabase }) {
  const colors = useColors();
  const supported = remindersSupported();
  const [reminder, setValue] = useState<Reminder | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (supported) getReminder(db).then(setValue);
  }, [db, supported]);

  async function change(patch: Partial<Reminder>) {
    const next = { ...reminder!, ...patch };
    setValue(next);
    setProblem('');
    try {
      if ((await applyReminder(next)) === 'denied') {
        setValue({ ...next, enabled: false });
        await setReminder(db, { ...next, enabled: false });
        setProblem("Notifications are off for StudyMeAI. Allow them in your phone's settings, then try again.");
        return;
      }
      await setReminder(db, next);
    } catch (error) {
      console.error('Could not set the reminder:', error);
      setProblem("Couldn't set the reminder. Try again.");
    }
  }

  return (
    <Section title="Study reminder" note={supported ? 'Reminders are set separately on each device.' : undefined}>
      {!supported ? (
        <Text className="text-sm text-muted">Reminders work in the newest Android app. Update the app to use them.</Text>
      ) : reminder === null ? null : (
        <>
          <View className="flex-row items-center justify-between">
            <Text className="text-sm font-semibold text-ink">Remind me to study</Text>
            <Switch
              accessibilityLabel="Remind me to study"
              value={reminder.enabled}
              onValueChange={(enabled) => change({ enabled })}
              trackColor={{ true: colors.primary }}
            />
          </View>
          {reminder.enabled ? (
            <>
              <Stepper label="Hour" value={reminder.hour} text={two(reminder.hour)} step={1} min={0} max={23} onChange={(hour) => change({ hour })} />
              <Stepper label="Minute" value={reminder.minute} text={two(reminder.minute)} step={5} min={0} max={55} onChange={(minute) => change({ minute })} />
              <View className="flex-row justify-between">
                {WEEKDAY_NAMES.map((name, day) => {
                  const on = reminder.days.includes(day);
                  return (
                    <Pressable
                      key={name}
                      onPress={() =>
                        change({ days: on ? reminder.days.filter((d) => d !== day) : [...reminder.days, day].sort() })
                      }
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      accessibilityLabel={name}
                      hitSlop={4}
                      className={`h-10 w-10 items-center justify-center rounded-full ${on ? 'bg-primary' : 'bg-card'}`}
                    >
                      <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{name[0]}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : null}
        </>
      )}
      {problem ? <Text className="text-sm text-ink">{problem}</Text> : null}
    </Section>
  );
}

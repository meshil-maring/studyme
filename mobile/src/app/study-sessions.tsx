import { router, Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, EmptyState, Fab, Icon, IconButton, useColors } from '@/components/ui';
import { listCalendarReminders, setReminderDone } from '@/data/calendar-reminders';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import {
  alertWords,
  fallsOn,
  isDoneOn,
  LINKS,
  nextOccurrence,
  repeatWords,
  sessionLength,
  sessionRange,
  sessionSpan,
  type CalendarReminder,
} from '@/lib/calendar-reminders';
import { dayKey } from '@/lib/dates';
import { dayLabel, duration } from '@/lib/path-view';
import { onRemindersChanged } from '@/lib/reminder-events';
import { refreshReminderAlerts } from '@/services/notifications';

/** Where a session on today stands at `minute` (minutes after midnight). */
function todayStatus(r: CalendarReminder, from: number, to: number, minute: number, today: string): { label: string; now: boolean } {
  if (isDoneOn(r, today)) return { label: 'Done', now: false };
  if (minute >= to) return { label: 'Over', now: false };
  if (minute >= from) return { label: 'Now', now: true };
  return { label: `In ${duration(from - minute)}`, now: false };
}

/** A session's days, in words: "Every weekday", "Tomorrow", "Wed Dec 9". */
const daysWords = (r: CalendarReminder, next: string, today: string) => repeatWords(r) || dayLabel(next, today);

/**
 * The student's study sessions: today's, with where each stands (Now, In 2 h, Done) and a tick, and
 * every session still to come, soonest first. Tap one to change or delete it; Add plans new ones
 * (app/calendar/study.tsx). They're on the Calendar too, and remind at their times.
 * URL: /study-sessions
 */
export default function StudySessionsScreen() {
  const db = useSQLiteContext();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [sessions, setSessions] = useState<CalendarReminder[] | null>(null); // null = loading
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => new Date());

  const load = useCallback(async () => {
    try {
      setSessions((await listCalendarReminders(db)).filter((r) => r.kind === 'study'));
      setFailed(false);
    } catch (error) {
      console.warn('Could not load the study sessions:', error);
      setFailed(true);
    }
    setNow(new Date());
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  useReloadAfterSync(load);
  useEffect(() => onRemindersChanged(() => void load()), [load]);
  // Each minute, so "Now" and "In 20 min" move on by themselves.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  const add = () => router.push({ pathname: '/calendar/study', params: { day: dayKey(new Date()) } });
  const edit = (r: CalendarReminder) => router.push({ pathname: '/calendar/study', params: { id: r.id } });

  async function toggleDone(r: CalendarReminder, day: string) {
    await setReminderDone(db, r.id, day, !isDoneOn(r, day));
    void refreshReminderAlerts(db).catch(() => undefined);
  }

  const header = (
    <Stack.Screen
      options={{
        title: 'Study sessions',
        headerRight: () => <IconButton icon="calendar-outline" label="Open the calendar" onPress={() => router.push('/calendar')} />,
      }}
    />
  );

  if (sessions === null) {
    return (
      <View className="flex-1 bg-page">
        {header}
        {failed ? (
          <EmptyState
            icon="alert-circle-outline"
            title="Couldn't load your study sessions"
            text="They're safe. Try again."
            action={<Button label="Try again" onPress={() => void load()} />}
          />
        ) : (
          <View className="flex-1 items-center justify-center">
            <ActivityIndicator color={colors.primary} accessibilityLabel="Loading" />
          </View>
        )}
      </View>
    );
  }

  const today = dayKey(now);
  const minute = now.getHours() * 60 + now.getMinutes();
  const onToday = sessions.filter((r) => fallsOn(r, today)).sort((a, b) => (a.minute ?? 0) - (b.minute ?? 0));
  const ahead = sessions
    .map((r) => ({ r, next: nextOccurrence(r, today) }))
    .filter((x): x is { r: CalendarReminder; next: string } => x.next !== null)
    .sort((a, b) => a.next.localeCompare(b.next) || (a.r.minute ?? 0) - (b.r.minute ?? 0) || a.r.title.localeCompare(b.r.title));

  if (ahead.length === 0 && onToday.length === 0) {
    return (
      <View className="flex-1 bg-page">
        {header}
        <EmptyState
          icon="book-outline"
          title="No study sessions yet"
          text="Plan a time to study each subject, like Maths from 9:30 am to 11:00 am. Your phone tells you when it’s time to study."
          action={<Button label="Plan study sessions" icon="add" onPress={add} />}
        />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-page">
      {header}
      <ScrollView
        contentContainerClassName="w-full max-w-3xl gap-5 self-center px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 110 }}
      >
        <View className="gap-2">
          <Text accessibilityRole="header" className="px-1 text-lg font-extrabold text-ink">
            Today
          </Text>
          {onToday.length === 0 ? (
            <View className="items-center rounded-2xl border border-dashed border-line px-4 py-5">
              <Text className="text-center text-sm text-muted">No study sessions today.</Text>
            </View>
          ) : (
            <View className="overflow-hidden rounded-2xl border border-line bg-card">
              {onToday.map((r, i) => {
                const span = sessionSpan(r) ?? { from: r.minute ?? 0, to: r.minute ?? 0 };
                const status = todayStatus(r, span.from, span.to, minute, today);
                const done = isDoneOn(r, today);
                return (
                  <View key={r.id} className={`flex-row items-center ${i === 0 ? '' : 'border-t border-line'}`}>
                    <Pressable
                      onPress={() => edit(r)}
                      accessibilityRole="button"
                      accessibilityLabel={`${r.title}, ${sessionRange(span.from, span.to)}, ${status.label}. Edit`}
                      className="flex-1 flex-row items-center gap-3 py-3 pl-4 pr-2 active:bg-surface"
                    >
                      <View className={`h-10 w-10 items-center justify-center rounded-xl ${status.now ? 'bg-calm' : 'bg-calm-soft'}`}>
                        <Icon name={r.link ? LINKS[r.link.kind].icon : 'book-outline'} size={19} color={status.now ? colors.white : colors.calm} />
                      </View>
                      <View className="flex-1">
                        <Text className={`text-base font-semibold ${done ? 'text-muted line-through' : 'text-ink'}`} numberOfLines={1}>
                          {r.title}
                        </Text>
                        <Text className="text-xs text-muted" numberOfLines={1}>
                          {sessionRange(span.from, span.to)} · {sessionLength(span.from, span.to)}
                        </Text>
                      </View>
                      <View className={`rounded-full px-2.5 py-1 ${status.now ? 'bg-calm' : 'bg-surface'}`}>
                        <Text className={`text-xs font-bold ${status.now ? 'text-white' : 'text-muted'}`}>{status.label}</Text>
                      </View>
                    </Pressable>
                    <Pressable
                      onPress={() => void toggleDone(r, today)}
                      hitSlop={6}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: done }}
                      accessibilityLabel={`Done: ${r.title}`}
                      className="mr-2 h-11 w-11 items-center justify-center rounded-full active:bg-surface"
                    >
                      <Icon name={done ? 'checkmark-circle' : 'ellipse-outline'} size={26} color={done ? colors.calm : colors.faint} />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {ahead.length > 0 ? (
          <View className="gap-2">
            <Text accessibilityRole="header" className="px-1 text-lg font-extrabold text-ink">
              Your study sessions
            </Text>
            <View className="overflow-hidden rounded-2xl border border-line bg-card">
              {ahead.map(({ r, next }, i) => {
                const span = sessionSpan(r);
                const when = daysWords(r, next, today);
                const reminds = r.alertMinutes === null ? 'No reminder' : `Reminds ${alertWords(r).toLowerCase()}`;
                return (
                  <Pressable
                    key={r.id}
                    onPress={() => edit(r)}
                    accessibilityRole="button"
                    accessibilityLabel={`${r.title}, ${when}, ${span ? sessionRange(span.from, span.to) : ''}. ${reminds}. Edit`}
                    className={`flex-row items-center gap-3 px-4 py-3 active:bg-surface ${i === 0 ? '' : 'border-t border-line'}`}
                  >
                    <View className="h-10 w-10 items-center justify-center rounded-xl bg-calm-soft">
                      <Icon name={r.link ? LINKS[r.link.kind].icon : 'book-outline'} size={19} color={colors.calm} />
                    </View>
                    <View className="flex-1">
                      <Text className="text-base font-semibold text-ink" numberOfLines={1}>
                        {r.title}
                      </Text>
                      <Text className="text-xs font-semibold text-calm" numberOfLines={1}>
                        {span ? sessionRange(span.from, span.to) : ''}
                      </Text>
                      <Text className="text-xs text-muted" numberOfLines={2}>
                        {[when, reminds, r.link && r.link.title !== r.title ? r.link.title : ''].filter(Boolean).join(' · ')}
                      </Text>
                    </View>
                    <Icon name="chevron-forward" size={16} color={colors.muted} />
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
      </ScrollView>
      <Fab label="Add" onPress={add} />
    </View>
  );
}

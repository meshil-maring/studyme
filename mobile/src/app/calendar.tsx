import { router, Stack, useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgendaRow, TONE_SOFT } from '@/components/calendar/agenda-row';
import { MonthButton } from '@/components/calendar/day-field';
import { fullDay, MonthGrid } from '@/components/calendar/month-grid';
import { Button, EmptyState, Fab, Icon, IconButton, useColors } from '@/components/ui';
import { ActionSheet, type SheetAction } from '@/components/ui/action-sheet';
import { ScreenTip } from '@/components/ui/screen-tip';
import { loadCalendar } from '@/data/calendar';
import { deleteCalendarReminder, listCalendarReminders, setReminderDone } from '@/data/calendar-reminders';
import { getCalendarFilters, setCalendarFilters } from '@/data/settings';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import {
  ALL_FILTERS,
  CALENDAR_FILTERS,
  calendarAgenda,
  dayMarks,
  examsAhead,
  monthRange,
  shownKinds,
  type AgendaItem,
  type AgendaTone,
  type CalendarFilter,
  type CalendarSource,
} from '@/lib/calendar';
import {
  alertWords,
  isDayKey,
  isDoneOn,
  linkHref,
  LINKS,
  openLabel,
  repeatWords,
  whenWords,
  type CalendarReminder,
  type ReminderKind,
} from '@/lib/calendar-reminders';
import { confirm } from '@/lib/confirm';
import { daysBetween, dayKey, fromDayKey, MONTH_NAMES, monthStart, shortDate, WEEKDAY_NAMES } from '@/lib/dates';
import { onRemindersChanged } from '@/lib/reminder-events';
import { refreshReminderAlerts } from '@/services/notifications';

/** Each filter's colour, matching the marks it shows on the month. */
const FILTER_TONES: Record<CalendarFilter, AgendaTone> = {
  study: 'calm',
  reminders: 'primary',
  paths: 'calm',
  recall: 'cta',
  reviews: 'warning',
  studied: 'calm',
};

/** "Today", "Tomorrow", "In 5 days", "3 days ago". */
function relativeDay(day: string, today: string): string {
  const n = daysBetween(fromDayKey(today), fromDayKey(day));
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  return n > 0 ? `In ${n} days` : `${-n} days ago`;
}

/** "Wednesday, Dec 9", with the year when it isn't this one. */
function dayTitle(day: string, now: Date): string {
  const date = fromDayKey(day);
  const title = `${WEEKDAY_NAMES[date.getDay()]}, ${shortDate(date)}`;
  return date.getFullYear() === now.getFullYear() ? title : `${title} ${date.getFullYear()}`;
}

/** What's on a day, read out after its date on the month. */
function describeDay(items: AgendaItem[]): string {
  if (items.length === 0) return 'Nothing planned';
  const titles = items.slice(0, 3).map((i) => i.title);
  return `${items.length} ${items.length === 1 ? 'thing' : 'things'}: ${titles.join(', ')}${items.length > 3 ? '…' : ''}`;
}

/**
 * The Calendar: a month to plan revision days on. Each day shows the student's own study sessions,
 * reminders and exams, learning-path sessions, "Recall me" cards, the flashcards and Memories questions coming
 * due, and what was studied, each kind with its own colour (filters hide kinds). Tap a day to see
 * it; tap a reminder to open what it's about, tick it off, edit or delete it.
 * URL: /calendar, or /calendar?day=YYYY-MM-DD to open on a day.
 */
export default function CalendarScreen() {
  const db = useSQLiteContext();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ day?: string }>();
  const [now, setNow] = useState(() => new Date());
  const today = dayKey(now);
  const [selected, setSelected] = useState(() => (isDayKey(params.day) ? params.day : dayKey(new Date())));
  const [month, setMonth] = useState(() => monthStart(fromDayKey(selected)));
  const [source, setSource] = useState<CalendarSource | null>(null); // null = loading
  const [failed, setFailed] = useState(false);
  const [filters, setFilters] = useState<CalendarFilter[]>(ALL_FILTERS);
  const [menuFor, setMenuFor] = useState<AgendaItem | null>(null);
  const [adding, setAdding] = useState(false);

  // A notification for another day, while the Calendar is open, goes to that day.
  const [linkedDay, setLinkedDay] = useState(params.day);
  if (params.day !== linkedDay) {
    setLinkedDay(params.day);
    if (isDayKey(params.day)) {
      setSelected(params.day);
      setMonth(monthStart(fromDayKey(params.day)));
    }
  }

  // Each minute, so what's ready and what's past moves on by itself.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  const load = useCallback(async () => {
    try {
      const [loaded, saved] = await Promise.all([loadCalendar(db), getCalendarFilters(db)]);
      setSource(loaded);
      setFilters(saved);
      setFailed(false);
    } catch (error) {
      console.warn('Could not load the calendar:', error);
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
  // A reminder ticked off, snoozed or changed anywhere: only the reminders need reading again.
  useEffect(
    () =>
      onRemindersChanged(() => {
        listCalendarReminders(db)
          .then((reminders) => setSource((s) => (s ? { ...s, reminders } : s)))
          .catch(() => undefined);
      }),
    [db],
  );

  const range = useMemo(() => {
    const shown = monthRange(dayKey(month));
    return { from: selected < shown.from ? selected : shown.from, to: selected > shown.to ? selected : shown.to };
  }, [month, selected]);
  const agenda = useMemo(() => (source ? calendarAgenda(source, range.from, range.to, now) : new Map<string, AgendaItem[]>()), [source, range, now]);
  const kinds = useMemo(() => shownKinds(filters), [filters]);
  const shownOn = useCallback((day: string) => (agenda.get(day) ?? []).filter((item) => kinds.has(item.kind)), [agenda, kinds]);

  if (source === null) {
    return (
      <View className="flex-1 bg-page">
        <Stack.Screen options={{ title: 'Calendar' }} />
        {failed ? (
          <EmptyState
            icon="alert-circle-outline"
            title="Couldn't load your calendar"
            text="Your reminders and study are safe. Try again."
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

  const items = shownOn(selected);
  const hidden = (agenda.get(selected)?.length ?? 0) - items.length;
  const exams = kinds.has('exam') ? examsAhead(source.reminders, now, 60) : [];
  const onThisMonth = month.getFullYear() === now.getFullYear() && month.getMonth() === now.getMonth();
  const addDay = selected < today ? today : selected;

  const goTo = (day: string) => {
    setSelected(day);
    setMonth(monthStart(fromDayKey(day)));
  };

  const toggleFilter = (key: CalendarFilter) => {
    const next = filters.includes(key) ? filters.filter((f) => f !== key) : ALL_FILTERS.filter((f) => f === key || filters.includes(f));
    setFilters(next);
    void setCalendarFilters(db, next).catch(() => undefined);
  };

  const showAll = () => {
    setFilters([...ALL_FILTERS]);
    void setCalendarFilters(db, ALL_FILTERS).catch(() => undefined);
  };

  const newReminder = (kind: ReminderKind) =>
    kind === 'study'
      ? router.push({ pathname: '/calendar/study', params: { day: addDay } })
      : router.push({ pathname: '/calendar/reminder', params: { day: addDay, kind } });

  const edit = (r: CalendarReminder, extra: { revision?: string } = {}) =>
    r.kind === 'study'
      ? router.push({ pathname: '/calendar/study', params: { id: r.id } })
      : router.push({ pathname: '/calendar/reminder', params: { id: r.id, ...extra } });

  async function toggleDone(item: AgendaItem) {
    if (!item.reminder) return;
    await setReminderDone(db, item.reminder.id, item.day, !item.done);
    void refreshReminderAlerts(db).catch(() => undefined);
  }

  async function remove(r: CalendarReminder) {
    const revision = source?.reminders.filter((x) => x.parentId === r.id).length ?? 0;
    const ok = await confirm(
      `Delete “${r.title}”?`,
      revision > 0
        ? `Its ${revision === 1 ? 'revision day goes' : `${revision} revision days go`} too.`
        : r.repeat !== 'none'
          ? 'It goes from every day it repeats on.'
          : 'It goes from your calendar.',
    );
    if (!ok) return;
    await deleteCalendarReminder(db, r.id, { revision: true });
    void refreshReminderAlerts(db).catch(() => undefined);
  }

  const pressOf = (item: AgendaItem): (() => void) | undefined => {
    if (item.reminder) return () => setMenuFor(item);
    if (item.href) {
      const href = item.href;
      return () => router.push(href as Href);
    }
    return undefined;
  };

  const menu = menuFor?.reminder ?? null;
  const menuActions: SheetAction[] = [];
  if (menuFor && menu) {
    if (menu.link) {
      const link = menu.link;
      menuActions.push({ icon: LINKS[link.kind].icon, label: openLabel(link), tint: 'primary', onPress: () => router.push(linkHref(link) as Href) });
    }
    menuActions.push({
      icon: menuFor.done ? 'arrow-undo-outline' : 'checkmark-circle-outline',
      label: menuFor.done ? 'Not done yet' : 'Mark as done',
      tint: 'calm',
      onPress: () => void toggleDone(menuFor),
    });
    if (menu.kind === 'exam' && menuFor.day > today) {
      menuActions.push({ icon: 'calendar-outline', label: 'Plan revision days', tint: 'cta', onPress: () => edit(menu, { revision: '1' }) });
    }
    const examId = menu.parentId;
    const exam = examId ? source.reminders.find((r) => r.id === examId) : undefined;
    if (exam) {
      menuActions.push({ icon: 'school-outline', label: `Go to the exam: ${exam.title}`, onPress: () => goTo(exam.day) });
    }
    menuActions.push({ icon: 'create-outline', label: 'Edit', onPress: () => edit(menu) });
    menuActions.push({ icon: 'trash-outline', label: 'Delete', tone: 'danger', onPress: () => void remove(menu) });
  }

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen
        options={{
          title: 'Calendar',
          headerRight: () => (
            <View className="flex-row items-center">
              <IconButton icon="book-outline" label="Study sessions" onPress={() => router.push('/study-sessions')} />
              <IconButton icon="settings-outline" label="Reminder settings" onPress={() => router.push('/notifications/settings')} />
            </View>
          ),
        }}
      />
      <ScrollView
        contentContainerClassName="w-full max-w-3xl gap-4 self-center px-4 pt-2"
        contentContainerStyle={{ paddingBottom: insets.bottom + 110 }}
      >
        <ScreenTip id="calendar" />

        {exams.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2">
            {exams.slice(0, 6).map(({ reminder, day }) => {
              const left = source.reminders.filter((r) => r.parentId === reminder.id && r.day >= today && !isDoneOn(r, r.day)).length;
              const away = relativeDay(day, today);
              return (
                <Pressable
                  key={reminder.id}
                  onPress={() => goTo(day)}
                  accessibilityRole="button"
                  accessibilityLabel={`${reminder.title}, ${away.toLowerCase()}, ${fullDay(day)}`}
                  className="w-44 gap-1 rounded-2xl border border-alert/30 bg-card p-3 active:bg-surface"
                >
                  <View className="flex-row items-center gap-1.5">
                    <Icon name="school-outline" size={15} color={colors.alert} />
                    <Text className="text-xs font-bold uppercase text-alert">{away}</Text>
                  </View>
                  <Text className="text-sm font-bold text-ink" numberOfLines={2}>
                    {reminder.title}
                  </Text>
                  <Text className="text-xs text-muted" numberOfLines={1}>
                    {whenWords(reminder, day, now)}
                    {left > 0 ? ` · ${left} revision ${left === 1 ? 'day' : 'days'} left` : ''}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        <View className="gap-3 rounded-2xl border border-line bg-card p-3">
          <View className="flex-row items-center gap-1">
            <Text accessibilityRole="header" accessibilityLiveRegion="polite" className="flex-1 px-1 text-lg font-extrabold text-ink">
              {MONTH_NAMES[month.getMonth()]} {month.getFullYear()}
            </Text>
            {!onThisMonth || selected !== today ? (
              <Pressable
                onPress={() => goTo(today)}
                accessibilityRole="button"
                accessibilityLabel="Go to today"
                className="mr-1 rounded-full bg-primary-soft px-3 py-1.5 active:opacity-80"
              >
                <Text className="text-sm font-bold text-primary">Today</Text>
              </Pressable>
            ) : null}
            <MonthButton icon="chevron-back" label="Previous month" onPress={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))} />
            <MonthButton icon="chevron-forward" label="Next month" onPress={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))} />
          </View>
          <MonthGrid
            month={month}
            selected={selected}
            today={today}
            onSelect={setSelected}
            marks={(day) => dayMarks(shownOn(day))}
            describe={(day) => describeDay(shownOn(day))}
          />
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2">
          {CALENDAR_FILTERS.map((f) => {
            const on = filters.includes(f.key);
            return (
              <Pressable
                key={f.key}
                onPress={() => toggleFilter(f.key)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                accessibilityLabel={`Show ${f.label}`}
                className={`flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 ${on ? `border-transparent ${TONE_SOFT[FILTER_TONES[f.key]]}` : 'border-line bg-page'}`}
              >
                <Icon name={on ? f.icon : 'eye-off-outline'} size={15} color={on ? colors[FILTER_TONES[f.key]] : colors.muted} />
                <Text className={`text-sm font-semibold ${on ? 'text-ink' : 'text-muted'}`}>{f.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <View className="gap-2">
          <View className="flex-row items-end gap-2 px-1">
            <View className="flex-1">
              <Text accessibilityRole="header" className="text-lg font-extrabold text-ink">
                {dayTitle(selected, now)}
              </Text>
              <Text className={`text-sm ${selected === today ? 'font-semibold text-primary' : 'text-muted'}`}>{relativeDay(selected, today)}</Text>
            </View>
          </View>

          {items.length === 0 ? (
            <View className="items-center gap-3 rounded-2xl border border-dashed border-line px-4 py-6">
              <Text className="text-center text-sm text-muted">
                {selected < today ? 'Nothing on this day.' : 'Nothing planned for this day yet.'}
              </Text>
              {selected >= today ? (
                <View className="flex-row flex-wrap justify-center gap-2">
                  <Button label="Study session" icon="book-outline" variant="secondary" onPress={() => newReminder('study')} />
                  <Button label="Reminder" icon="alarm-outline" variant="secondary" onPress={() => newReminder('reminder')} />
                </View>
              ) : null}
            </View>
          ) : (
            <View className="overflow-hidden rounded-2xl border border-line bg-card">
              {items.map((item, i) => (
                <AgendaRow
                  key={item.key}
                  item={item}
                  first={i === 0}
                  onPress={pressOf(item)}
                  onToggleDone={item.reminder ? () => void toggleDone(item) : undefined}
                />
              ))}
            </View>
          )}

          {hidden > 0 ? (
            <Pressable onPress={showAll} accessibilityRole="button" className="self-start px-1 py-1">
              <Text className="text-sm font-semibold text-primary">
                {hidden} more hidden by the filters · Show everything
              </Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>

      <Fab label="Add" onPress={() => setAdding(true)} />

      <ActionSheet
        visible={adding}
        title="Add to the calendar"
        subtitle={fullDay(addDay)}
        onClose={() => setAdding(false)}
        actions={[
          { icon: 'book-outline', label: 'Study sessions', tint: 'calm', onPress: () => newReminder('study') },
          { icon: 'alarm-outline', label: 'Reminder', tint: 'primary', onPress: () => newReminder('reminder') },
          { icon: 'school-outline', label: 'Exam, with revision days', tint: 'cta', onPress: () => newReminder('exam') },
          {
            icon: 'sparkles',
            label: 'Plan with StudyMe AI',
            tint: 'calm',
            heading: 'Say it in your own words',
            onPress: () => router.push({ pathname: '/calendar/plan', params: { day: addDay } }),
          },
          {
            icon: 'chatbubble-ellipses-outline',
            label: 'Plan with ChatGPT or Claude',
            tint: 'warning',
            onPress: () => router.push({ pathname: '/calendar/plan', params: { day: addDay, via: 'external' } }),
          },
        ]}
      />

      <ActionSheet
        visible={menuFor !== null && menu !== null}
        title={menu?.title ?? ''}
        subtitle={
          menu && menuFor
            ? [
                whenWords(menu, menuFor.day, now),
                repeatWords(menu),
                menu.alertMinutes === null ? 'No reminder' : `Reminds ${alertWords(menu).toLowerCase()}`,
                menu.createdBy ? `Added by ${menu.createdBy}` : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        wrapSubtitle
        onClose={() => setMenuFor(null)}
        actions={menuActions}
      />
    </View>
  );
}

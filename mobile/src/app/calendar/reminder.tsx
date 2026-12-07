import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
  type TextStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DayField } from '@/components/calendar/day-field';
import { LinkPicker } from '@/components/calendar/link-picker';
import { ChoiceCards, TimeField, WeekdayPicker } from '@/components/paths/parts';
import { Button, EmptyState, Icon, IconButton, useColors } from '@/components/ui';
import {
  addCalendarReminder,
  deleteCalendarReminder,
  getCalendarReminder,
  listRevisionDays,
  planRevisionDays,
  updateCalendarReminder,
} from '@/data/calendar-reminders';
import {
  ALL_DAY_ALERT_MINUTE,
  ALL_DAY_ALERTS,
  alertAt,
  DEFAULT_REVISION_MINUTE,
  DEFAULT_REVISION_OFFSETS,
  defaultAlert,
  draftProblem,
  isDayKey,
  isDoneOn,
  LINK_KINDS,
  LINKS,
  REVISION_OFFSETS,
  revisionDays,
  suggestedTitle,
  TIMED_ALERTS,
  weeklyDays,
  type CalendarReminder,
  type ReminderDraft,
  type ReminderKind,
  type ReminderLink,
  type Repeat,
} from '@/lib/calendar-reminders';
import { confirm } from '@/lib/confirm';
import { addDays, dayKey, fromDayKey } from '@/lib/dates';
import { clock, dayLabel } from '@/lib/path-view';
import { refreshReminderAlerts } from '@/services/notifications';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

const LAST_MINUTE = 24 * 60 - 1;

const REPEAT_OPTIONS: { value: Repeat; label: string }[] = [
  { value: 'none', label: 'Once' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
];

const OFFSET_LABELS: Record<(typeof REVISION_OFFSETS)[number], string> = {
  14: '2 weeks before',
  7: '1 week before',
  3: '3 days before',
  2: '2 days before',
  1: 'The day before',
};

type Params = {
  /** The reminder to edit; none = a new one. */
  id?: string;
  /** A new one's day, YYYY-MM-DD (today when it's missing or past). */
  day?: string;
  kind?: string;
  /** What a new one opens, e.g. from a deck's "Remind me". */
  linkKind?: string;
  linkId?: string;
  linkTitle?: string;
  /** '1' = an exam, to plan its revision days. */
  revision?: string;
};

function linkFromParams(p: Params): ReminderLink | null {
  const kind = LINK_KINDS.find((k) => k === p.linkKind);
  if (!kind) return null;
  if (!LINKS[kind].needsId) return { kind, id: null, title: LINKS[kind].label };
  return p.linkId ? { kind, id: p.linkId, title: p.linkTitle?.trim() || LINKS[kind].label } : null;
}

/** A new one's time: the next whole hour today, 17:00 on another day, 09:00 for an exam. */
function startMinute(kind: ReminderKind, day: string, now: Date): number {
  if (kind === 'exam') return 9 * 60;
  if (day !== dayKey(now)) return 17 * 60;
  return Math.min((now.getHours() + 1) * 60, 23 * 60);
}

const leave = () => (router.canGoBack() ? router.back() : router.replace('/calendar'));

/**
 * Adds or edits a Calendar reminder or exam: what it is, what it opens, its day and time, whether
 * it repeats, when it reminds, and for an exam the revision days to plan before it.
 * URL: /calendar/reminder?id=… to edit; ?day=&kind=&linkKind=&linkId=&linkTitle= to start a new one.
 */
export default function ReminderScreen() {
  const params = useLocalSearchParams<Params>();
  const db = useSQLiteContext();
  const colors = useColors();
  const [loaded, setLoaded] = useState<{ reminder: CalendarReminder | null; planned: CalendarReminder[] } | 'loading' | 'missing'>(
    params.id ? 'loading' : { reminder: null, planned: [] },
  );

  useEffect(() => {
    if (!params.id) return;
    let cancelled = false;
    Promise.all([getCalendarReminder(db, params.id), listRevisionDays(db, params.id)])
      .then(([reminder, planned]) => {
        if (!cancelled) setLoaded(reminder ? { reminder, planned } : 'missing');
      })
      .catch(() => {
        if (!cancelled) setLoaded('missing');
      });
    return () => {
      cancelled = true;
    };
  }, [db, params.id]);

  if (loaded === 'loading') {
    return (
      <View className="flex-1 items-center justify-center bg-page">
        <Stack.Screen options={{ title: '' }} />
        <ActivityIndicator color={colors.primary} accessibilityLabel="Loading" />
      </View>
    );
  }
  if (loaded === 'missing') {
    return (
      <View className="flex-1 bg-page">
        <Stack.Screen options={{ title: 'Reminder' }} />
        <EmptyState
          icon="alarm-outline"
          title="This reminder is gone"
          text="It was deleted, maybe on another device."
          action={<Button label="Open the calendar" onPress={() => router.replace('/calendar')} />}
        />
      </View>
    );
  }
  return <ReminderForm existing={loaded.reminder} planned={loaded.planned} params={params} />;
}

function ReminderForm({ existing, planned, params }: { existing: CalendarReminder | null; planned: CalendarReminder[]; params: Params }) {
  const db = useSQLiteContext();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const scroll = useRef<ScrollViewInstance>(null);
  const [now] = useState(() => new Date());
  const today = dayKey(now);

  const startKind: ReminderKind = existing?.kind ?? (params.kind === 'exam' ? 'exam' : 'reminder');
  const startDay = existing?.day ?? (isDayKey(params.day) && params.day >= today ? params.day : today);
  const startLink = existing ? existing.link : linkFromParams(params);

  const [kind, setKind] = useState<ReminderKind>(startKind);
  const [title, setTitle] = useState(existing?.title ?? suggestedTitle(startKind, startLink));
  // Until the title is typed in, it follows what the reminder opens ("Study Biology").
  const [titleTyped, setTitleTyped] = useState(existing !== null);
  const [link, setLink] = useState<ReminderLink | null>(startLink);
  const [picking, setPicking] = useState(false);
  const [day, setDay] = useState(startDay);
  const [allDay, setAllDay] = useState(existing ? existing.minute === null : false);
  const [minute, setMinute] = useState(existing?.minute ?? startMinute(startKind, startDay, now));
  const [repeat, setRepeat] = useState<Repeat>(existing?.repeat ?? 'none');
  const [repeatDays, setRepeatDays] = useState<number[]>(() => weeklyDays(existing ?? { day: startDay, repeatDays: [] }));
  const [untilDay, setUntilDay] = useState<string | null>(existing?.untilDay ?? null);
  const [alertMinutes, setAlertMinutes] = useState<number | null>(existing ? existing.alertMinutes : defaultAlert(startKind));
  const [details, setDetails] = useState(existing?.details ?? '');
  const [planRevision, setPlanRevision] = useState(existing ? params.revision === '1' : startKind === 'exam');
  const [offsets, setOffsets] = useState<number[]>(DEFAULT_REVISION_OFFSETS);
  const [revisionMinute, setRevisionMinute] = useState(DEFAULT_REVISION_MINUTE);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Opened to plan an exam's revision: that's at the bottom.
  useEffect(() => {
    if (params.revision !== '1') return;
    const id = setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 350);
    return () => clearTimeout(id);
  }, [params.revision]);

  const exam = kind === 'exam';
  const repeats = exam ? 'none' : repeat;
  const draft: ReminderDraft = {
    kind,
    title: title.trim(),
    details: details.trim(),
    day,
    minute: allDay ? null : minute,
    repeat: repeats,
    repeatDays: repeats === 'weekly' ? repeatDays : [],
    untilDay: repeats !== 'none' ? untilDay : null,
    alertMinutes,
    link,
  };
  const alertOptions = allDay ? ALL_DAY_ALERTS : TIMED_ALERTS;
  const alertTime = alertMinutes !== null && repeats === 'none' ? alertAt(draft, day) : null;
  const alertPassed = alertTime !== null && alertTime.getTime() <= now.getTime();

  const plannedDays = new Set(planned.map((r) => r.day));
  const revisionToAdd = exam && planRevision ? revisionDays(day, offsets, today).filter((d) => !plannedDays.has(d)) : [];
  const offsetDay = (n: number) => dayKey(addDays(fromDayKey(day), -n));

  const changeKind = (next: ReminderKind) => {
    if (next === kind) return;
    if (alertMinutes === defaultAlert(kind)) setAlertMinutes(defaultAlert(next));
    if (!titleTyped) setTitle(suggestedTitle(next, link));
    setPlanRevision(next === 'exam');
    setKind(next);
    setProblem(null);
  };

  const changeLink = (next: ReminderLink | null) => {
    setPicking(false);
    setLink(next);
    if (!titleTyped || !title.trim()) {
      setTitle(suggestedTitle(kind, next));
      setTitleTyped(false);
    }
    setProblem(null);
  };

  const changeAllDay = (on: boolean) => {
    setAllDay(on);
    const options = on ? ALL_DAY_ALERTS : TIMED_ALERTS;
    if (!options.some((o) => o.minutes === alertMinutes)) setAlertMinutes(defaultAlert(kind));
  };

  const changeDay = (next: string) => {
    setDay(next);
    // A weekly reminder on one weekday moves with its first day.
    if (repeatDays.length <= 1) setRepeatDays([fromDayKey(next).getDay()]);
    if (untilDay !== null && untilDay < next) setUntilDay(next);
    setProblem(null);
  };

  async function save() {
    const wrong = draftProblem(draft) ?? (repeats === 'weekly' && repeatDays.length === 0 ? 'Pick at least one day of the week.' : null);
    if (wrong) {
      setProblem(wrong);
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      let saved: CalendarReminder;
      if (existing) {
        await updateCalendarReminder(db, existing.id, draft);
        saved = { ...existing, ...draft };
      } else {
        saved = await addCalendarReminder(db, draft);
      }
      if (revisionToAdd.length > 0) {
        await planRevisionDays(db, saved, revisionToAdd, { minute: revisionMinute, alertMinutes: 0 });
      }
      void refreshReminderAlerts(db, { ask: draft.alertMinutes !== null || revisionToAdd.length > 0 }).catch(() => undefined);
      leave();
    } catch (error) {
      console.warn('Could not save the reminder:', error);
      setProblem('Could not save it. Try again.');
      setSaving(false);
    }
  }

  async function remove() {
    if (!existing) return;
    const ok = await confirm(
      `Delete “${existing.title}”?`,
      planned.length > 0
        ? `Its ${planned.length === 1 ? 'revision day goes' : `${planned.length} revision days go`} too.`
        : existing.repeat !== 'none'
          ? 'It goes from every day it repeats on.'
          : 'It goes from your calendar.',
    );
    if (!ok) return;
    await deleteCalendarReminder(db, existing.id, { revision: true });
    void refreshReminderAlerts(db).catch(() => undefined);
    leave();
  }

  const screenTitle = existing ? (exam ? 'Edit exam' : 'Edit reminder') : exam ? 'New exam' : 'New reminder';

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-page">
      <Stack.Screen
        options={{
          title: screenTitle,
          headerRight: existing ? () => <IconButton icon="trash-outline" label="Delete" tone="danger" onPress={() => void remove()} /> : undefined,
        }}
      />
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" contentContainerClassName="w-full max-w-2xl gap-5 self-center px-4 pb-8 pt-3">
        {existing ? null : (
          <ChoiceCards
            label="What is it?"
            value={kind}
            onChange={changeKind}
            options={[
              { value: 'reminder', label: 'Reminder', hint: 'Something to do, once or again and again' },
              { value: 'exam', label: 'Exam', hint: 'A test day, with revision days before it' },
            ]}
          />
        )}

        <Field label={exam ? 'Exam' : 'Remind me to'}>
          <TextInput
            value={title}
            onChangeText={(text) => {
              setTitle(text);
              setTitleTyped(true);
              setProblem(null);
            }}
            placeholder={exam ? 'e.g. Physics exam' : 'e.g. Revise chapter 3'}
            placeholderTextColor={colors.faint}
            accessibilityLabel={exam ? 'Exam name' : 'What to be reminded of'}
            maxLength={120}
            returnKeyType="done"
            style={NO_WEB_FOCUS_RING}
            className="rounded-xl border border-line bg-card px-3 py-3 text-base font-semibold text-ink"
          />
        </Field>

        <Field label={exam ? 'What to revise' : 'Opens'}>
          <Pressable
            onPress={() => setPicking(true)}
            accessibilityRole="button"
            accessibilityLabel={`${exam ? 'What to revise' : 'What it opens'}: ${link ? link.title : 'nothing'}. Change`}
            className="flex-row items-center gap-3 rounded-xl border border-line bg-card px-3 py-3 active:bg-surface"
          >
            <View className="h-9 w-9 items-center justify-center rounded-xl bg-primary-soft">
              <Icon name={link ? LINKS[link.kind].icon : 'link-outline'} size={18} color={colors.primary} />
            </View>
            <View className="flex-1">
              <Text className="text-base font-semibold text-ink" numberOfLines={1}>
                {link ? link.title : 'Nothing'}
              </Text>
              <Text className="text-xs text-muted" numberOfLines={2}>
                {link ? LINKS[link.kind].label : 'Pick a deck, note, folder, quiz or path to open from the reminder'}
              </Text>
            </View>
            <Icon name="chevron-forward" size={16} color={colors.muted} />
          </Pressable>
        </Field>

        <DayField
          label={exam ? 'Exam day' : repeats === 'none' ? 'Day' : 'Starts'}
          value={day}
          today={today}
          min={existing && existing.day < today ? existing.day : today}
          onChange={changeDay}
        />

        <View className="gap-3 rounded-2xl border border-line bg-card p-3">
          <SwitchRow
            label="All day"
            hint={allDay ? `Reminds at ${clock(ALL_DAY_ALERT_MINUTE)}` : 'Or pick a time below'}
            value={allDay}
            onChange={changeAllDay}
          />
          {allDay ? null : <TimeField label="Time" value={minute} min={0} max={LAST_MINUTE} onChange={setMinute} />}
        </View>

        {exam ? null : (
          <Field label="Repeat">
            <ChipRow label="Repeat" options={REPEAT_OPTIONS} value={repeat} onChange={setRepeat} />
            {repeat === 'weekly' ? <WeekdayPicker days={repeatDays} onChange={setRepeatDays} /> : null}
            {repeat !== 'none' ? (
              <View className="gap-3 rounded-2xl border border-line bg-card p-3">
                <SwitchRow
                  label="Ends on a day"
                  hint={untilDay ? `The last time is on or before ${dayLabel(untilDay, today)}` : 'It keeps going until you delete it'}
                  value={untilDay !== null}
                  onChange={(on) => setUntilDay(on ? dayKey(addDays(fromDayKey(day), 28)) : null)}
                />
                {untilDay !== null ? <DayField label="Last day" value={untilDay} today={today} min={day} onChange={setUntilDay} /> : null}
              </View>
            ) : null}
          </Field>
        )}

        <Field label="Remind me">
          <ChipRow
            label="Remind me"
            options={alertOptions.map((o) => ({ value: o.minutes, label: o.label }))}
            value={alertMinutes}
            onChange={setAlertMinutes}
          />
          {alertPassed ? (
            <Text accessibilityLiveRegion="polite" className="px-1 text-xs font-semibold text-warning">
              That time has already passed, so it won’t go off.
            </Text>
          ) : null}
        </Field>

        {exam ? (
          <View className="gap-3 rounded-2xl border border-cta/40 bg-card p-3">
            <View className="flex-row items-center gap-3">
              <View className="h-9 w-9 items-center justify-center rounded-xl bg-cta/15">
                <Icon name="calendar-outline" size={18} color={colors.cta} />
              </View>
              <View className="flex-1">
                <Text className="text-base font-bold text-ink">{planned.length > 0 ? 'Plan more revision days' : 'Plan revision days'}</Text>
                <Text className="text-xs text-muted">A reminder to revise on each day you pick before the exam</Text>
              </View>
              <Switch
                accessibilityLabel={planned.length > 0 ? 'Plan more revision days' : 'Plan revision days'}
                value={planRevision}
                onValueChange={setPlanRevision}
                trackColor={{ true: colors.primary }}
              />
            </View>

            {planned.length > 0 ? (
              <View className="gap-1 rounded-xl bg-surface p-2.5">
                <Text className="text-xs font-bold uppercase text-muted">Planned</Text>
                {planned.map((r) => (
                  <View key={r.id} className="flex-row items-center gap-2">
                    <Icon
                      name={isDoneOn(r, r.day) ? 'checkmark-circle' : 'ellipse-outline'}
                      size={16}
                      color={isDoneOn(r, r.day) ? colors.calm : colors.muted}
                    />
                    <Text className="flex-1 text-sm text-ink">
                      {dayLabel(r.day, today)}
                      {r.minute !== null ? ` · ${clock(r.minute)}` : ''}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            {planRevision ? (
              <>
                <View className="flex-row flex-wrap gap-2">
                  {REVISION_OFFSETS.map((n) => {
                    const d = offsetDay(n);
                    const possible = d >= today && d < day && !plannedDays.has(d);
                    const on = possible && offsets.includes(n);
                    return (
                      <Pressable
                        key={n}
                        disabled={!possible}
                        onPress={() => setOffsets(on ? offsets.filter((x) => x !== n) : [...offsets, n])}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: on, disabled: !possible }}
                        accessibilityLabel={`${OFFSET_LABELS[n]}, ${dayLabel(d, today)}${plannedDays.has(d) ? ', already planned' : ''}`}
                        className={`rounded-2xl px-3 py-2 ${on ? 'bg-cta' : possible ? 'bg-surface active:bg-line' : 'bg-surface opacity-50'}`}
                      >
                        <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{OFFSET_LABELS[n]}</Text>
                        <Text className={`text-xs ${on ? 'text-white' : 'text-muted'}`}>
                          {plannedDays.has(d) ? 'Planned' : dayLabel(d, today)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <TimeField label="Revise at" value={revisionMinute} min={0} max={LAST_MINUTE} onChange={setRevisionMinute} />
                <Text accessibilityLiveRegion="polite" className="text-xs text-muted">
                  {revisionToAdd.length > 0
                    ? `Adds ${revisionToAdd.length} revision ${revisionToAdd.length === 1 ? 'day' : 'days'}: ${revisionToAdd
                        .map((d) => dayLabel(d, today))
                        .join(', ')}, at ${clock(revisionMinute)}. Each opens ${link ? link.title : 'the calendar'}.`
                    : 'No revision days to add: pick days still to come before the exam.'}
                </Text>
              </>
            ) : null}
          </View>
        ) : null}

        <Field label="Notes">
          <TextInput
            value={details}
            onChangeText={setDetails}
            multiline
            textAlignVertical="top"
            placeholder={exam ? 'e.g. Room 4, chapters 1 to 6, bring a calculator' : 'Anything else to remember'}
            placeholderTextColor={colors.faint}
            accessibilityLabel="Notes"
            maxLength={1000}
            style={NO_WEB_FOCUS_RING}
            className="min-h-20 rounded-xl border border-line bg-card px-3 py-3 text-base text-ink"
          />
        </Field>

        {problem ? (
          <Text accessibilityLiveRegion="polite" className="px-1 text-sm font-semibold text-alert">
            {problem}
          </Text>
        ) : null}
      </ScrollView>

      <View className="border-t border-line bg-page px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
        <View className="w-full max-w-2xl flex-row gap-3 self-center">
          <Button label="Cancel" variant="secondary" className="flex-1" onPress={leave} />
          <Button
            label={saving ? 'Saving…' : existing ? 'Save' : exam ? 'Add exam' : 'Add reminder'}
            className="flex-1"
            disabled={saving}
            onPress={() => void save()}
          />
        </View>
      </View>

      <LinkPicker visible={picking} current={link} onClose={() => setPicking(false)} onPick={changeLink} />
    </KeyboardAvoidingView>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View className="gap-2">
      <Text className="px-1 text-sm font-bold text-ink">{label}</Text>
      {children}
    </View>
  );
}

function SwitchRow({ label, hint, value, onChange }: { label: string; hint: string; value: boolean; onChange: (on: boolean) => void }) {
  const colors = useColors();
  return (
    <View className="flex-row items-center gap-3">
      <View className="flex-1">
        <Text className="text-base font-semibold text-ink">{label}</Text>
        <Text className="text-xs text-muted">{hint}</Text>
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={onChange} trackColor={{ true: colors.primary }} />
    </View>
  );
}

/** One choice of a few, as a row of chips. */
function ChipRow<T extends string | number | null>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            onPress={() => onChange(o.value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={o.label}
            className={`rounded-full px-3.5 py-2 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
          >
            <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

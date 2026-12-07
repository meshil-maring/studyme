import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DayField } from '@/components/calendar/day-field';
import { ChipRow, Field, LAST_MINUTE, NO_WEB_FOCUS_RING, SwitchRow } from '@/components/calendar/form-parts';
import { LinkPicker } from '@/components/calendar/link-picker';
import { TimeField, WeekdayPicker } from '@/components/paths/parts';
import { Button, EmptyState, Icon, IconButton, useColors } from '@/components/ui';
import { addCalendarReminder, deleteCalendarReminder, getCalendarReminder, updateCalendarReminder } from '@/data/calendar-reminders';
import {
  alertAt,
  draftProblem,
  isDayKey,
  LINK_KINDS,
  LINKS,
  repeatWords,
  sessionLength,
  sessionRange,
  sessionsOverlap,
  STUDY_ALERTS,
  STUDY_DEFAULT_MINUTES,
  suggestedTitle,
  weeklyDays,
  type CalendarReminder,
  type ReminderDraft,
  type ReminderLink,
  type Repeat,
} from '@/lib/calendar-reminders';
import { confirm } from '@/lib/confirm';
import { addDays, dayKey, fromDayKey } from '@/lib/dates';
import { dayLabel } from '@/lib/path-view';
import { refreshReminderAlerts } from '@/services/notifications';

const DAY_END = 24 * 60;
/** The shortest a session can be. */
const MIN_SESSION_MINUTES = 5;
/** Most sessions added at once. */
const MAX_NEW_SESSIONS = 12;

/** How often, worded for study: "weekly" is each session on the days picked for it. */
const HOW_OFTEN: { value: Repeat; label: string }[] = [
  { value: 'none', label: 'Once' },
  { value: 'weekly', label: 'On days I pick' },
  { value: 'daily', label: 'Every day' },
  { value: 'monthly', label: 'Monthly' },
];

/** Quick picks for a session's days. */
const DAY_PRESETS: { label: string; days: number[] }[] = [
  { label: 'Weekdays', days: [1, 2, 3, 4, 5] },
  { label: 'Weekend', days: [0, 6] },
  { label: 'Every day', days: [0, 1, 2, 3, 4, 5, 6] },
];

const sameDays = (a: number[], b: number[]) => a.length === b.length && a.every((d) => b.includes(d));

type Params = {
  /** The study session to edit; none = new ones. */
  id?: string;
  /** New ones' day, YYYY-MM-DD (today when it's missing or past). */
  day?: string;
  /** What the first new one opens, e.g. from a deck. */
  linkKind?: string;
  linkId?: string;
  linkTitle?: string;
};

/** One session in the form: what to study, from when to when, and what it opens. */
type SessionRow = {
  key: string;
  title: string;
  /** Typed in: it no longer follows what the session opens. */
  titleTyped: boolean;
  link: ReminderLink | null;
  from: number;
  to: number;
  /** Its weekdays (0 = Sunday) when it repeats on days picked: Maths on Mon, Tue, Fri. */
  days: number[];
};

function linkFromParams(p: Params): ReminderLink | null {
  const kind = LINK_KINDS.find((k) => k === p.linkKind);
  if (!kind) return null;
  if (!LINKS[kind].needsId) return { kind, id: null, title: LINKS[kind].label };
  return p.linkId ? { kind, id: p.linkId, title: p.linkTitle?.trim() || LINKS[kind].label } : null;
}

/** A new session's start: the next whole hour today, 17:00 on another day. */
function firstStart(day: string, now: Date): number {
  if (day !== dayKey(now)) return 17 * 60;
  return Math.min((now.getHours() + 1) * 60, 23 * 60);
}

/** The session after `last`: starting when it ends, as long as it was. */
function nextRow(last: SessionRow, key: string): SessionRow {
  const length = Math.max(MIN_SESSION_MINUTES, last.to - last.from);
  const from = Math.min(last.to, DAY_END - MIN_SESSION_MINUTES);
  return { key, title: '', titleTyped: false, link: null, from, to: Math.min(DAY_END, from + length), days: last.days };
}

const leave = () => (router.canGoBack() ? router.back() : router.replace('/calendar'));

/**
 * Adds study sessions, or edits one: what to study ("Maths"), from when to when ("9:30 am to
 * 11:00 am"), and what it opens; then their day, whether they repeat, and when the phone reminds
 * ("It's time to study"). Several can be added at once, e.g. a morning of Maths then Physics: they
 * share the day, the repeat and the reminder. Each is saved as its own study session.
 * URL: /calendar/study?id=… to edit; ?day=&linkKind=&linkId=&linkTitle= to add new ones.
 */
export default function StudySessionScreen() {
  const params = useLocalSearchParams<Params>();
  const db = useSQLiteContext();
  const colors = useColors();
  const [loaded, setLoaded] = useState<{ session: CalendarReminder | null } | 'loading' | 'missing'>(params.id ? 'loading' : { session: null });

  useEffect(() => {
    if (!params.id) return;
    let cancelled = false;
    getCalendarReminder(db, params.id)
      .then((session) => {
        if (!cancelled) setLoaded(session && session.kind === 'study' ? { session } : 'missing');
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
        <Stack.Screen options={{ title: 'Study session' }} />
        <EmptyState
          icon="book-outline"
          title="This study session is gone"
          text="It was deleted, maybe on another device."
          action={<Button label="Open the calendar" onPress={() => router.replace('/calendar')} />}
        />
      </View>
    );
  }
  return <StudyForm existing={loaded.session} params={params} />;
}

function StudyForm({ existing, params }: { existing: CalendarReminder | null; params: Params }) {
  const db = useSQLiteContext();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [now] = useState(() => new Date());
  const today = dayKey(now);
  const nextKey = useRef(1);

  const startDay = existing?.day ?? (isDayKey(params.day) && params.day >= today ? params.day : today);

  const [sessions, setSessions] = useState<SessionRow[]>(() => {
    if (existing) {
      const from = existing.minute ?? firstStart(startDay, now);
      const to = existing.endMinute ?? Math.min(DAY_END, from + STUDY_DEFAULT_MINUTES);
      return [{ key: 's0', title: existing.title, titleTyped: true, link: existing.link, from, to, days: weeklyDays(existing) }];
    }
    const link = linkFromParams(params);
    const from = firstStart(startDay, now);
    const days = [fromDayKey(startDay).getDay()];
    return [{ key: 's0', title: suggestedTitle('study', link), titleTyped: false, link, from, to: Math.min(DAY_END, from + STUDY_DEFAULT_MINUTES), days }];
  });
  const [pickingFor, setPickingFor] = useState<string | null>(null);
  const [day, setDay] = useState(startDay);
  const [repeat, setRepeat] = useState<Repeat>(existing?.repeat ?? 'weekly');
  const [untilDay, setUntilDay] = useState<string | null>(existing?.untilDay ?? null);
  const [alertMinutes, setAlertMinutes] = useState<number | null>(existing ? existing.alertMinutes : 0);
  const [details, setDetails] = useState(existing?.details ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const draftOf = (s: SessionRow): ReminderDraft => ({
    kind: 'study',
    title: s.title.trim(),
    details: details.trim(),
    day,
    minute: s.from,
    endMinute: s.to,
    repeat,
    repeatDays: repeat === 'weekly' ? s.days : [],
    untilDay: repeat !== 'none' ? untilDay : null,
    alertMinutes,
    link: s.link,
  });

  // Sessions whose reminder time has passed already (only a one-off on today can have).
  const passed = repeat === 'none' && alertMinutes !== null ? sessions.filter((s) => alertAt(draftOf(s), day)!.getTime() <= now.getTime()) : [];

  const change = (key: string, update: (s: SessionRow) => SessionRow) => {
    setSessions((list) => list.map((s) => (s.key === key ? update(s) : s)));
    setProblem(null);
  };

  const addSession = () => {
    setSessions((list) => [...list, nextRow(list[list.length - 1], `s${nextKey.current++}`)]);
    setProblem(null);
  };

  const removeSession = (key: string) => {
    setSessions((list) => (list.length > 1 ? list.filter((s) => s.key !== key) : list));
    setProblem(null);
  };

  const changeLink = (key: string, link: ReminderLink | null) => {
    setPickingFor(null);
    change(key, (s) => (s.titleTyped && s.title.trim() ? { ...s, link } : { ...s, link, title: suggestedTitle('study', link), titleTyped: false }));
  };

  const changeRepeat = (next: Repeat) => {
    setRepeat(next);
    setProblem(null);
  };

  const changeDay = (next: string) => {
    setDay(next);
    // Until days are picked, a session's weekday follows the first day.
    if (repeat !== 'weekly') setSessions((list) => list.map((s) => ({ ...s, days: [fromDayKey(next).getDay()] })));
    if (untilDay !== null && untilDay < next) setUntilDay(next);
    setProblem(null);
  };

  /** What's wrong before saving; null when they can be saved. */
  function formProblem(): string | null {
    const many = sessions.length > 1;
    for (const [i, s] of sessions.entries()) {
      const wrong = draftProblem(draftOf(s));
      if (wrong) return many ? `Session ${i + 1}: ${wrong}` : wrong;
    }
    if (repeat === 'weekly') {
      const i = sessions.findIndex((s) => s.days.length === 0);
      if (i >= 0) return `Pick the days for ${sessions[i].title.trim() || (many ? `session ${i + 1}` : 'the session')}.`;
    }
    // Sessions on the same day mustn't share any time.
    const shareADay = (a: SessionRow, b: SessionRow) => repeat !== 'weekly' || a.days.some((d) => b.days.includes(d));
    for (const [i, a] of sessions.entries()) {
      const b = sessions.slice(i + 1).find((x) => shareADay(a, x) && sessionsOverlap(a, x));
      if (b) return `${a.title.trim() || `Session ${i + 1}`} and ${b.title.trim() || 'another session'} are at the same time. Move one of them.`;
    }
    return null;
  }

  async function save() {
    const wrong = formProblem();
    if (wrong) {
      setProblem(wrong);
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      if (existing) {
        await updateCalendarReminder(db, existing.id, draftOf(sessions[0]));
      } else {
        for (const s of sessions) await addCalendarReminder(db, draftOf(s));
      }
      void refreshReminderAlerts(db, { ask: alertMinutes !== null }).catch(() => undefined);
      leave();
    } catch (error) {
      console.warn('Could not save the study sessions:', error);
      setProblem('Could not save them. Try again.');
      setSaving(false);
    }
  }

  async function remove() {
    if (!existing) return;
    const ok = await confirm(
      `Delete “${existing.title}”?`,
      existing.repeat !== 'none' ? 'The study session goes from every day it repeats on.' : 'The study session goes from your calendar.',
    );
    if (!ok) return;
    await deleteCalendarReminder(db, existing.id);
    void refreshReminderAlerts(db).catch(() => undefined);
    leave();
  }

  const many = sessions.length > 1;
  const screenTitle = existing ? 'Edit study session' : many ? 'New study sessions' : 'New study session';
  const saveLabel = saving ? 'Saving…' : existing ? 'Save' : many ? `Add ${sessions.length} sessions` : 'Add session';
  const picking = sessions.find((s) => s.key === pickingFor) ?? null;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-page">
      <Stack.Screen
        options={{
          title: screenTitle,
          headerRight: existing ? () => <IconButton icon="trash-outline" label="Delete" tone="danger" onPress={() => void remove()} /> : undefined,
        }}
      />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="w-full max-w-2xl gap-5 self-center px-4 pb-8 pt-3">
        {existing ? null : (
          <Text className="px-1 text-sm text-muted">
            Plan a time to study each subject. When it’s time, your phone says so: “It’s time to study”.
          </Text>
        )}

        <Field label="How often">
          <ChipRow label="How often" options={HOW_OFTEN} value={repeat} onChange={changeRepeat} />
          {repeat === 'weekly' ? (
            <Text className="px-1 text-xs text-muted">Each subject gets its own days, e.g. Maths on Mon, Tue, Fri and Science on Wed, Thu, Sat.</Text>
          ) : null}
        </Field>

        <Field label={many ? 'Sessions' : 'Session'}>
          {sessions.map((s, i) => (
            <SessionCard
              key={s.key}
              session={s}
              number={many ? i + 1 : null}
              pickDays={repeat === 'weekly'}
              onChange={(update) => change(s.key, update)}
              onRemove={many ? () => removeSession(s.key) : undefined}
              onPickLink={() => setPickingFor(s.key)}
            />
          ))}
          {existing || sessions.length >= MAX_NEW_SESSIONS ? null : (
            <Pressable
              onPress={addSession}
              accessibilityRole="button"
              accessibilityLabel="Add another session"
              className="flex-row items-center justify-center gap-2 rounded-2xl border border-dashed border-calm/60 px-3 py-3 active:bg-surface"
            >
              <Icon name="add" size={18} color={colors.calm} />
              <Text className="text-sm font-bold text-calm">{repeat === 'weekly' ? 'Add another subject' : 'Add another session'}</Text>
            </Pressable>
          )}
        </Field>

        <DayField
          label={repeat === 'none' ? 'Day' : 'Starting'}
          value={day}
          today={today}
          min={existing && existing.day < today ? existing.day : today}
          onChange={changeDay}
        />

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

        <Field label="Remind me">
          <ChipRow
            label="Remind me"
            options={STUDY_ALERTS.map((o) => ({ value: o.minutes, label: o.label }))}
            value={alertMinutes}
            onChange={setAlertMinutes}
          />
          {passed.length > 0 ? (
            <Text accessibilityLiveRegion="polite" className="px-1 text-xs font-semibold text-warning">
              {passed.length === sessions.length
                ? 'That time has already passed, so it won’t remind you.'
                : `The time to remind you of ${passed.map((s) => s.title.trim() || 'a session').join(', ')} has already passed.`}
            </Text>
          ) : null}
        </Field>

        <Field label="Notes">
          <TextInput
            value={details}
            onChangeText={setDetails}
            multiline
            textAlignVertical="top"
            placeholder="e.g. Chapter 4 exercises, past papers"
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
          <Button label={saveLabel} className="flex-1" disabled={saving} onPress={() => void save()} />
        </View>
      </View>

      <LinkPicker
        visible={picking !== null}
        current={picking?.link ?? null}
        onClose={() => setPickingFor(null)}
        onPick={(link) => {
          if (pickingFor) changeLink(pickingFor, link);
        }}
      />
    </KeyboardAvoidingView>
  );
}

/** One session: what to study, its start and end, and what it opens. */
function SessionCard({
  session: s,
  number,
  pickDays,
  onChange,
  onRemove,
  onPickLink,
}: {
  session: SessionRow;
  /** Its number when there are several; null for one. */
  number: number | null;
  /** Whether it repeats on days picked for it. */
  pickDays: boolean;
  onChange: (update: (s: SessionRow) => SessionRow) => void;
  onRemove?: () => void;
  onPickLink: () => void;
}) {
  const colors = useColors();
  const name = number === null ? 'the session' : `session ${number}`;
  const ok = s.to > s.from;
  // Moving the start keeps the session as long as it was.
  const moveStart = (from: number) => onChange((x) => ({ ...x, from, to: Math.min(DAY_END, from + Math.max(MIN_SESSION_MINUTES, x.to - x.from)) }));
  return (
    <View className="gap-3 rounded-2xl border border-line bg-card p-3">
      {number !== null ? (
        <View className="flex-row items-center gap-2">
          <View className="h-7 w-7 items-center justify-center rounded-lg bg-calm-soft">
            <Icon name="book-outline" size={15} color={colors.calm} />
          </View>
          <Text className="flex-1 text-sm font-bold text-ink" numberOfLines={1}>
            {s.title.trim() || `Session ${number}`}
          </Text>
          {onRemove ? <IconButton icon="close" label={`Remove session ${number}`} onPress={onRemove} /> : null}
        </View>
      ) : null}

      <TextInput
        value={s.title}
        onChangeText={(title) => onChange((x) => ({ ...x, title, titleTyped: true }))}
        placeholder="What will you study? e.g. Maths"
        placeholderTextColor={colors.faint}
        accessibilityLabel={`What to study in ${name}`}
        maxLength={120}
        returnKeyType="done"
        style={NO_WEB_FOCUS_RING}
        className="rounded-xl border border-line bg-page px-3 py-3 text-base font-semibold text-ink"
      />

      <TimeField
        label={number === null ? 'Starts' : `Session ${number} starts`}
        value={s.from}
        min={0}
        max={LAST_MINUTE}
        onChange={moveStart}
      />
      <TimeField
        label={number === null ? 'Ends' : `Session ${number} ends`}
        value={s.to}
        min={Math.min(s.from + MIN_SESSION_MINUTES, DAY_END)}
        max={DAY_END}
        onChange={(to) => onChange((x) => ({ ...x, to }))}
      />
      <Text accessibilityLiveRegion="polite" className={`px-1 text-sm font-semibold ${ok ? 'text-calm' : 'text-alert'}`}>
        {ok ? `${sessionRange(s.from, s.to)} · ${sessionLength(s.from, s.to)}` : 'It has to end after it starts.'}
      </Text>

      {pickDays ? (
        <View className="gap-2 rounded-xl bg-surface p-3">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="text-sm font-bold text-ink">Days</Text>
            <Text accessibilityLiveRegion="polite" className={`flex-1 text-right text-xs font-semibold ${s.days.length ? 'text-calm' : 'text-alert'}`} numberOfLines={1}>
              {s.days.length ? repeatWords({ day: '2000-01-02', repeat: 'weekly', repeatDays: s.days, untilDay: null }) : 'Pick at least one day'}
            </Text>
          </View>
          <WeekdayPicker label={`Days for ${name}`} days={s.days} onChange={(days) => onChange((x) => ({ ...x, days }))} />
          <View className="flex-row flex-wrap gap-2">
            {DAY_PRESETS.map((p) => {
              const on = sameDays(p.days, s.days);
              return (
                <Pressable
                  key={p.label}
                  onPress={() => onChange((x) => ({ ...x, days: [...p.days].sort() }))}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${p.label} for ${name}`}
                  className={`rounded-full border px-3 py-1 ${on ? 'border-primary' : 'border-line active:bg-line'}`}
                >
                  <Text className={`text-xs font-semibold ${on ? 'text-primary' : 'text-muted'}`}>{p.label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      <Pressable
        onPress={onPickLink}
        accessibilityRole="button"
        accessibilityLabel={`What ${name} opens: ${s.link ? s.link.title : 'nothing'}. Change`}
        className="flex-row items-center gap-3 rounded-xl bg-surface px-3 py-2.5 active:bg-line"
      >
        <Icon name={s.link ? LINKS[s.link.kind].icon : 'link-outline'} size={18} color={colors.primary} />
        <View className="flex-1">
          <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
            {s.link ? `Opens ${s.link.title}` : 'Study from… (optional)'}
          </Text>
          <Text className="text-xs text-muted" numberOfLines={1}>
            {s.link ? LINKS[s.link.kind].label : 'A deck, note or path that opens from the reminder'}
          </Text>
        </View>
        <Icon name="chevron-forward" size={16} color={colors.muted} />
      </Pressable>
    </View>
  );
}

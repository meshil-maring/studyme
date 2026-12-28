import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { LinkPicker } from '@/components/calendar/link-picker';
import { draftOf, MIN_SESSION_MINUTES, SessionEditor, SessionSummary, sessionWords, type SessionRow } from '@/components/calendar/session-editor';
import { Button, EmptyState, Icon, IconButton, useColors } from '@/components/ui';
import { addCalendarReminder, deleteCalendarReminder, getCalendarReminder, updateCalendarReminder } from '@/data/calendar-reminders';
import {
  draftProblem,
  isDayKey,
  LINK_KINDS,
  LINKS,
  occurrences,
  sessionsOverlap,
  STUDY_DEFAULT_MINUTES,
  suggestedTitle,
  weeklyDays,
  type CalendarReminder,
  type ReminderLink,
} from '@/lib/calendar-reminders';
import { confirm } from '@/lib/confirm';
import { addDays, dayKey, fromDayKey } from '@/lib/dates';
import { refreshReminderAlerts } from '@/services/notifications';

const DAY_END = 24 * 60;
/** Most sessions added at once. */
const MAX_NEW_SESSIONS = 12;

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

/** The session after `last`: starting when it ends, as long as it was, on the same days. */
function nextRow(last: SessionRow, key: string): SessionRow {
  const from = Math.min(last.to, DAY_END - MIN_SESSION_MINUTES);
  const to = Math.min(DAY_END, from + last.to - last.from);
  return { ...last, key, title: '', titleTyped: false, link: null, details: '', from, to };
}

function rowFrom(existing: CalendarReminder, now: Date): SessionRow {
  const from = existing.minute ?? firstStart(existing.day, now);
  return {
    key: 's0',
    title: existing.title,
    titleTyped: true,
    link: existing.link,
    from,
    to: existing.endMinute ?? Math.min(DAY_END, from + STUDY_DEFAULT_MINUTES),
    when: existing.repeat === 'weekly' || existing.repeat === 'daily' ? 'week' : 'day',
    days: existing.repeat === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : weeklyDays(existing),
    day: existing.day,
    monthly: existing.repeat === 'monthly',
    untilDay: existing.untilDay,
    alertMinutes: existing.alertMinutes,
    details: existing.details,
  };
}

function firstRow(params: Params, now: Date): SessionRow {
  const today = dayKey(now);
  const day = isDayKey(params.day) && params.day >= today ? params.day : today;
  const link = linkFromParams(params);
  const from = firstStart(day, now);
  return {
    key: 's0',
    title: suggestedTitle('study', link),
    titleTyped: false,
    link,
    from,
    to: Math.min(DAY_END, from + STUDY_DEFAULT_MINUTES),
    when: 'week',
    days: [fromDayKey(day).getDay()],
    day,
    monthly: false,
    untilDay: null,
    alertMinutes: 0,
    details: '',
  };
}

/** What's missing in one session; null when it can be saved. */
function rowProblem(s: SessionRow): string | null {
  return draftProblem(draftOf(s)) ?? (s.when === 'week' && s.days.length === 0 ? `Pick the days for ${s.title.trim()}.` : null);
}

/** Whether two sessions share any time on a day in the year to come. */
function clash(a: SessionRow, b: SessionRow): boolean {
  if (!sessionsOverlap(a, b)) return false;
  const from = a.day > b.day ? a.day : b.day;
  const to = dayKey(addDays(fromDayKey(from), 366));
  const days = new Set(occurrences(draftOf(a), from, to));
  return occurrences(draftOf(b), from, to).some((d) => days.has(d));
}

const leave = () => (router.canGoBack() ? router.back() : router.replace('/calendar'));

/**
 * Adds study sessions, or edits one. It asks what to study, on which days and at what time; the
 * reminder ("It's time to study"), what the session opens, and the rest keep their defaults unless
 * opened (components/calendar/session-editor.tsx). Several can be added at once, e.g. Maths then
 * Physics: one is open at a time, the others are a line each. Each is saved as its own session.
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

  const [sessions, setSessions] = useState<SessionRow[]>(() => [existing ? rowFrom(existing, now) : firstRow(params, now)]);
  /** The one being filled in; the others show as a line. */
  const [openKey, setOpenKey] = useState('s0');
  const [pickingLink, setPickingLink] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const openRow = sessions.find((s) => s.key === openKey) ?? sessions[0];
  const many = sessions.length > 1;

  const open = (key: string) => {
    setOpenKey(key);
    setProblem(null);
  };

  const change = (key: string, update: (s: SessionRow) => SessionRow) => {
    setSessions((list) => list.map((s) => (s.key === key ? update(s) : s)));
    setProblem(null);
  };

  const addSession = () => {
    // The one being filled in closes to a line, so it has to say something first.
    const wrong = rowProblem(openRow);
    if (wrong) {
      setProblem(wrong);
      return;
    }
    const row = nextRow(sessions[sessions.length - 1], `s${nextKey.current++}`);
    setSessions([...sessions, row]);
    open(row.key);
  };

  const removeSession = (key: string) => {
    const left = sessions.filter((s) => s.key !== key);
    if (left.length === 0) return;
    setSessions(left);
    open(key === openRow.key ? left[left.length - 1].key : openRow.key);
  };

  const changeLink = (link: ReminderLink | null) => {
    setPickingLink(false);
    change(openRow.key, (s) => (s.titleTyped && s.title.trim() ? { ...s, link } : { ...s, link, title: suggestedTitle('study', link), titleTyped: false }));
  };

  /** What's wrong before saving, and the session to open to put it right; null when they can be saved. */
  function formProblem(): { text: string; key: string } | null {
    for (const [i, s] of sessions.entries()) {
      const wrong = rowProblem(s);
      if (wrong) return { text: many ? `Session ${i + 1}: ${wrong}` : wrong, key: s.key };
    }
    // Sessions on the same day mustn't share any time.
    for (const [i, a] of sessions.entries()) {
      const b = sessions.slice(i + 1).find((x) => clash(a, x));
      if (b) return { text: `${a.title.trim()} and ${b.title.trim()} are at the same time. Move one of them.`, key: openRow.key === a.key ? a.key : b.key };
    }
    return null;
  }

  async function save() {
    const wrong = formProblem();
    if (wrong) {
      open(wrong.key);
      setProblem(wrong.text);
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
      void refreshReminderAlerts(db, { ask: sessions.some((s) => s.alertMinutes !== null) }).catch(() => undefined);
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

  const screenTitle = existing ? 'Edit study session' : many ? 'New study sessions' : 'New study session';
  const saveLabel = saving ? 'Saving…' : existing ? 'Save' : many ? `Add ${sessions.length} sessions` : 'Add session';

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-page">
      <Stack.Screen
        options={{
          title: screenTitle,
          headerRight: existing ? () => <IconButton icon="trash-outline" label="Delete" tone="danger" onPress={() => void remove()} /> : undefined,
        }}
      />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="w-full max-w-2xl gap-4 self-center px-4 pb-8 pt-4">
        {sessions.map((s, i) =>
          s.key === openRow.key ? (
            <SessionEditor
              key={s.key}
              session={s}
              number={many ? i + 1 : null}
              now={now}
              minDay={existing && existing.day < today ? existing.day : today}
              onChange={(update) => change(s.key, update)}
              onPickLink={() => setPickingLink(true)}
              onRemove={many ? () => removeSession(s.key) : undefined}
            />
          ) : (
            <SessionSummary key={s.key} session={s} number={i + 1} now={now} onOpen={() => open(s.key)} onRemove={() => removeSession(s.key)} />
          ),
        )}
        {existing || sessions.length >= MAX_NEW_SESSIONS ? null : (
          <Pressable
            onPress={addSession}
            accessibilityRole="button"
            accessibilityLabel="Add another subject"
            className="flex-row items-center justify-center gap-2 rounded-2xl px-3 py-3 active:bg-surface"
          >
            <Icon name="add" size={18} color={colors.primary} />
            <Text className="text-sm font-bold text-primary">Add another subject</Text>
          </Pressable>
        )}
      </ScrollView>

      <View className="border-t border-line bg-page px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
        <View className="w-full max-w-2xl gap-3 self-center">
          {problem ? (
            <Text accessibilityLiveRegion="polite" className="text-center text-sm font-semibold text-alert">
              {problem}
            </Text>
          ) : many ? null : (
            <Text className="text-center text-sm font-semibold text-calm">{sessionWords(openRow, today)}</Text>
          )}
          <View className="flex-row gap-3">
            <Button label="Cancel" variant="secondary" className="flex-1" onPress={leave} />
            <Button label={saveLabel} className="flex-1" disabled={saving} onPress={() => void save()} />
          </View>
        </View>
      </View>

      <LinkPicker visible={pickingLink} current={openRow.link} onClose={() => setPickingLink(false)} onPick={changeLink} />
    </KeyboardAvoidingView>
  );
}

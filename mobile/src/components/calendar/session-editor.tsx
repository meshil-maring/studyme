import { useState, type ReactNode } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { Icon, IconButton, useColors, type IconName } from '@/components/ui';
import {
  alertAt,
  alertWords,
  LINKS,
  repeatWords,
  sessionRange,
  STUDY_ALERTS,
  type ReminderDraft,
  type ReminderLink,
} from '@/lib/calendar-reminders';
import { addDays, dayKey, fromDayKey } from '@/lib/dates';
import { dayLabel, duration, showTime, WEEKDAY_OPTIONS } from '@/lib/path-view';

import { ClockPicker } from './clock-picker';
import { DayField } from './day-field';
import { ChipRow, NO_WEB_FOCUS_RING, SwitchRow } from './form-parts';

// One study session in the form (app/calendar/study.tsx). It asks three things: what, which days
// and what time. The rest has a good default and waits, closed, in rows that show what's set.

const DAY_END = 24 * 60;
/** The shortest a session can be. */
export const MIN_SESSION_MINUTES = 5;
const LENGTHS = [30, 45, 60, 90, 120];
const WORK_WEEK = [1, 2, 3, 4, 5];
const WHOLE_WEEK = [0, 1, 2, 3, 4, 5, 6];

export type SessionRow = {
  key: string;
  title: string;
  /** Typed in: it no longer follows what the session opens. */
  titleTyped: boolean;
  link: ReminderLink | null;
  from: number;
  to: number;
  /** On weekdays picked for it, or on one day. */
  when: 'week' | 'day';
  /** Its weekdays (0 = Sunday), e.g. Maths on Mon, Tue, Fri. */
  days: number[];
  /** Its one day, or the first day it can fall on. */
  day: string;
  /** With one day: again every month on that date. */
  monthly: boolean;
  untilDay: string | null;
  alertMinutes: number | null;
  details: string;
};

/** What's saved for a session. All seven weekdays is "every day". */
export function draftOf(s: SessionRow): ReminderDraft {
  const repeat = s.when === 'day' ? (s.monthly ? 'monthly' : 'none') : s.days.length === 7 ? 'daily' : 'weekly';
  return {
    kind: 'study',
    title: s.title.trim(),
    details: s.details.trim(),
    day: s.day,
    minute: s.from,
    endMinute: s.to,
    repeat,
    repeatDays: repeat === 'weekly' ? s.days : [],
    untilDay: repeat === 'none' ? null : s.untilDay,
    alertMinutes: s.alertMinutes,
    link: s.link,
  };
}

/** "Every Mon, Tue, Fri · 5:00 pm – 6:00 pm". */
export function sessionWords(s: SessionRow, today: string): string {
  const days = s.when === 'week' && s.days.length === 0 ? 'No days yet' : repeatWords(draftOf(s)) || dayLabel(s.day, today);
  return `${days} · ${sessionRange(s.from, s.to)}`;
}

/** Whether its reminder time has gone already (only one on a single day can have). */
export function reminderPassed(s: SessionRow, now: Date): boolean {
  const at = s.when === 'day' && !s.monthly ? alertAt(draftOf(s), s.day) : null;
  return at !== null && at.getTime() <= now.getTime();
}

type Change = (update: (s: SessionRow) => SessionRow) => void;

/** A session that's filled in while another is being changed: one line, tap to open it. */
export function SessionSummary({
  session: s,
  number,
  now,
  onOpen,
  onRemove,
}: {
  session: SessionRow;
  number: number;
  now: Date;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const colors = useColors();
  const title = s.title.trim() || `Session ${number}`;
  const words = sessionWords(s, dayKey(now));
  return (
    <View className="flex-row items-center rounded-2xl border border-line bg-card pr-1">
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${words}. Change`}
        className="flex-1 flex-row items-center gap-3 rounded-2xl py-3 pl-3 active:bg-surface"
      >
        <View className="h-10 w-10 items-center justify-center rounded-xl bg-calm-soft">
          <Icon name={s.link ? LINKS[s.link.kind].icon : 'book-outline'} size={19} color={colors.calm} />
        </View>
        <View className="flex-1">
          <Text className="text-base font-semibold text-ink" numberOfLines={1}>
            {title}
          </Text>
          <Text className="text-xs text-muted" numberOfLines={2}>
            {words}
          </Text>
          {reminderPassed(s, now) ? <Text className="text-xs font-semibold text-warning">Its reminder time has passed</Text> : null}
        </View>
      </Pressable>
      <IconButton icon="close" label={`Remove session ${number}`} onPress={onRemove} />
    </View>
  );
}

/** The session being filled in. */
export function SessionEditor({
  session: s,
  number,
  now,
  minDay,
  onChange,
  onPickLink,
  onRemove,
}: {
  session: SessionRow;
  /** Its number when there are several; null for one. */
  number: number | null;
  now: Date;
  /** The first day that can be picked. */
  minDay: string;
  onChange: Change;
  onPickLink: () => void;
  onRemove?: () => void;
}) {
  const colors = useColors();
  const today = dayKey(now);
  const name = number === null ? 'the session' : `session ${number}`;
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);
  const [open, setOpen] = useState<'alert' | 'more' | null>(null);
  const toggle = (part: 'alert' | 'more') => setOpen((p) => (p === part ? null : part));

  // Moving the start keeps the session as long as it was.
  const moveStart = (from: number) =>
    onChange((x) => {
      const start = Math.min(from, DAY_END - MIN_SESSION_MINUTES);
      return { ...x, from: start, to: Math.min(DAY_END, start + x.to - x.from) };
    });
  const changeDay = (day: string) =>
    onChange((x) => ({
      ...x,
      day,
      // On one day, the weekday follows it, ready for "Every week".
      days: x.when === 'day' ? [fromDayKey(day).getDay()] : x.days,
      untilDay: x.untilDay !== null && x.untilDay < day ? day : x.untilDay,
    }));
  const setDays = (days: number[]) => onChange((x) => ({ ...x, days: [...days].sort() }));

  const repeats = s.when === 'week' || s.monthly;
  const lengths = LENGTHS.filter((m) => s.from + m <= DAY_END);
  const more = [
    s.when === 'week' && s.day !== today ? `Starts ${dayLabel(s.day, today)}` : '',
    s.when === 'day' && s.monthly ? 'Every month' : '',
    repeats && s.untilDay ? `Ends ${dayLabel(s.untilDay, today)}` : '',
    s.details.trim() ? 'Has notes' : '',
  ].filter(Boolean);

  const body = (
    <>
      <Question text="What will you study?">
        <TextInput
          value={s.title}
          onChangeText={(title) => onChange((x) => ({ ...x, title, titleTyped: true }))}
          placeholder="e.g. Maths"
          placeholderTextColor={colors.faint}
          accessibilityLabel={`What to study in ${name}`}
          maxLength={120}
          returnKeyType="done"
          style={NO_WEB_FOCUS_RING}
          className="rounded-2xl border border-line bg-card px-4 py-3.5 text-lg font-semibold text-ink"
        />
      </Question>

      <Question text="Which days?">
        <View className="flex-row rounded-xl bg-surface p-1" accessibilityRole="radiogroup" accessibilityLabel="How often">
          <Segment label="Every week" on={s.when === 'week'} onPress={() => onChange((x) => ({ ...x, when: 'week' }))} />
          <Segment label="One day" on={s.when === 'day'} onPress={() => onChange((x) => ({ ...x, when: 'day' }))} />
        </View>
        {s.when === 'week' ? (
          <>
            <View className="flex-row gap-1" accessibilityLabel={`Days for ${name}`}>
              {WEEKDAY_OPTIONS.map(({ day, label }) => {
                const on = s.days.includes(day);
                return (
                  <Pressable
                    key={day}
                    onPress={() => setDays(on ? s.days.filter((d) => d !== day) : [...s.days, day])}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    accessibilityLabel={label}
                    className={`h-12 flex-1 items-center justify-center rounded-xl ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
                  >
                    <Text className={`text-xs font-bold ${on ? 'text-white' : 'text-ink'}`} numberOfLines={1}>
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <View className="flex-row gap-5 px-1">
              <TextLink label="Weekdays" onPress={() => setDays(WORK_WEEK)} />
              <TextLink label="Every day" onPress={() => setDays(WHOLE_WEEK)} />
            </View>
          </>
        ) : (
          <DayField label="Day" hideLabel value={s.day} today={today} min={minDay} onChange={changeDay} />
        )}
      </Question>

      <Question text="What time?">
        <View className="flex-row items-center gap-2">
          <TimeTile label="Starts" value={s.from} onPress={() => setPicking('from')} />
          <Icon name="arrow-forward" size={18} color={colors.faint} />
          <TimeTile label="Ends" value={s.to} onPress={() => setPicking('to')} />
        </View>
        <View className="flex-row gap-1.5" accessibilityRole="radiogroup" accessibilityLabel="How long">
          {lengths.map((m) => {
            const on = s.to - s.from === m;
            return (
              <Pressable
                key={m}
                onPress={() => onChange((x) => ({ ...x, to: x.from + m }))}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={duration(m)}
                className={`h-10 flex-1 items-center justify-center rounded-xl ${on ? 'bg-primary-soft' : 'bg-surface active:bg-line'}`}
              >
                <Text className={`text-xs font-bold ${on ? 'text-primary' : 'text-muted'}`} numberOfLines={1}>
                  {m === 90 ? '1½ h' : duration(m)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Question>

      <View className="overflow-hidden rounded-2xl border border-line bg-card">
        <OptionRow
          icon="notifications-outline"
          label="Remind me"
          value={alertWords(draftOf(s))}
          open={open === 'alert'}
          onPress={() => toggle('alert')}
        >
          <ChipRow
            label="Remind me"
            options={STUDY_ALERTS.map((o) => ({ value: o.minutes, label: o.label }))}
            value={s.alertMinutes}
            onChange={(alertMinutes) => onChange((x) => ({ ...x, alertMinutes }))}
          />
        </OptionRow>
        {reminderPassed(s, now) ? (
          <Text accessibilityLiveRegion="polite" className="px-4 pb-3 text-xs font-semibold text-warning">
            That time has already passed, so it won’t remind you.
          </Text>
        ) : null}
        <View className="h-px bg-line" />
        <OptionRow
          icon={s.link ? LINKS[s.link.kind].icon : 'link-outline'}
          label="Study from"
          value={s.link ? s.link.title : 'Pick a deck or note'}
          accessibilityLabel={`What ${name} opens: ${s.link ? s.link.title : 'nothing'}. Change`}
          onPress={onPickLink}
        />
        <View className="h-px bg-line" />
        <OptionRow
          icon="options-outline"
          label="More options"
          value={more.join(' · ') || (s.when === 'week' ? 'Start, end, notes' : 'Monthly, notes')}
          open={open === 'more'}
          onPress={() => toggle('more')}
        >
          {s.when === 'week' ? (
            <DayField label="Starting" value={s.day} today={today} min={minDay} onChange={changeDay} />
          ) : (
            <SwitchRow
              label="Every month"
              hint="Again on the same date each month"
              value={s.monthly}
              onChange={(monthly) => onChange((x) => ({ ...x, monthly }))}
            />
          )}
          {repeats ? (
            <SwitchRow
              label="Ends on a day"
              hint={s.untilDay ? `The last time is on or before ${dayLabel(s.untilDay, today)}` : 'It keeps going until you delete it'}
              value={s.untilDay !== null}
              onChange={(on) => onChange((x) => ({ ...x, untilDay: on ? dayKey(addDays(fromDayKey(x.day), 28)) : null }))}
            />
          ) : null}
          {repeats && s.untilDay !== null ? (
            <DayField label="Last day" value={s.untilDay} today={today} min={s.day} onChange={(untilDay) => onChange((x) => ({ ...x, untilDay }))} />
          ) : null}
          <TextInput
            value={s.details}
            onChangeText={(details) => onChange((x) => ({ ...x, details }))}
            multiline
            textAlignVertical="top"
            placeholder="Notes, e.g. Chapter 4 exercises"
            placeholderTextColor={colors.faint}
            accessibilityLabel="Notes"
            maxLength={1000}
            style={NO_WEB_FOCUS_RING}
            className="min-h-20 rounded-xl border border-line bg-page px-3 py-3 text-base text-ink"
          />
        </OptionRow>
      </View>

      <ClockPicker
        visible={picking !== null}
        title={picking === 'to' ? 'End time' : 'Start time'}
        value={picking === 'to' ? s.to : s.from}
        after={picking === 'to' ? s.from : undefined}
        onClose={() => setPicking(null)}
        onSet={(minute) => {
          if (picking === 'to') onChange((x) => ({ ...x, to: minute }));
          else moveStart(minute);
          setPicking(null);
        }}
      />
    </>
  );

  if (number === null) return <View className="gap-6">{body}</View>;
  return (
    <View className="gap-5 rounded-2xl border border-primary p-3">
      <View className="flex-row items-center justify-between">
        <Text className="px-1 text-sm font-bold text-primary">Session {number}</Text>
        {onRemove ? <IconButton icon="close" label={`Remove session ${number}`} onPress={onRemove} /> : null}
      </View>
      {body}
    </View>
  );
}

function Question({ text, children }: { text: string; children: ReactNode }) {
  return (
    <View className="gap-2.5">
      <Text accessibilityRole="header" className="px-1 text-base font-bold text-ink">
        {text}
      </Text>
      {children}
    </View>
  );
}

function Segment({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      accessibilityLabel={label}
      className={`flex-1 items-center rounded-lg py-2.5 ${on ? 'bg-primary-soft' : ''}`}
    >
      <Text className={`text-sm font-bold ${on ? 'text-primary' : 'text-muted'}`}>{label}</Text>
    </Pressable>
  );
}

function TextLink({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Pick ${label.toLowerCase()}`}>
      <Text className="text-xs font-bold text-primary">{label}</Text>
    </Pressable>
  );
}

function TimeTile({ label, value, onPress }: { label: string; value: number; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label} ${showTime(value)}. Change`}
      className="flex-1 items-center rounded-2xl border border-line bg-card px-2 py-3 active:bg-surface"
    >
      <Text className="text-xs font-semibold text-muted">{label}</Text>
      <Text className="text-xl font-extrabold text-ink" numberOfLines={1}>
        {showTime(value)}
      </Text>
    </Pressable>
  );
}

/** A row that shows what's set. With `open` given it unfolds its controls in place; without, it goes elsewhere. */
function OptionRow({
  icon,
  label,
  value,
  open,
  accessibilityLabel,
  onPress,
  children,
}: {
  icon: IconName;
  label: string;
  value: string;
  open?: boolean;
  accessibilityLabel?: string;
  onPress: () => void;
  children?: ReactNode;
}) {
  const colors = useColors();
  return (
    <View>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityState={open === undefined ? undefined : { expanded: open }}
        accessibilityLabel={accessibilityLabel ?? `${label}: ${value}`}
        className="flex-row items-center gap-3 px-4 py-3.5 active:bg-surface"
      >
        <Icon name={icon} size={18} color={colors.muted} />
        <Text className="text-sm font-semibold text-ink">{label}</Text>
        <Text className="flex-1 text-right text-sm text-muted" numberOfLines={1}>
          {value}
        </Text>
        <Icon name={open === undefined ? 'chevron-forward' : open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.faint} />
      </Pressable>
      {open ? <View className="gap-4 px-4 pb-4 pt-1">{children}</View> : null}
    </View>
  );
}

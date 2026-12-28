// Small pieces shared by the learning-path screens (app/paths). Plain and quiet: one accent
// colour per meaning (primary = progress, calm = mastered, alert = needs work), no animation.
import { useState, type ReactNode } from 'react';
import { router } from 'expo-router';
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';

import { Icon, useColors, type IconName } from '@/components/ui';
import type { Recommendation } from '@/lib/path-adapt';
import type { MasteryLevel } from '@/lib/path-mastery';
import { dayLabel, duration, MASTERY_LEVELS, NODE_STATES, parseClock, SESSION_KINDS, showTime, timeRange, WEEKDAY_OPTIONS } from '@/lib/path-view';
import { MAX_WINDOWS, MIN_WINDOW, type NodeState, type PathExercise, type PathNode, type PathSession, type TimeWindow } from '@/lib/paths';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <View className={`gap-3 rounded-2xl border border-line bg-card p-4 ${className}`}>{children}</View>;
}

export function CardTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <View className="flex-row items-center justify-between gap-2">
      <Text className="flex-1 text-base font-bold text-ink">{children}</Text>
      {right}
    </View>
  );
}

/** A thin bar from 0 to 100, with its label and number above it. */
export function ProgressBar({ label, percent, detail, tone = 'primary' }: { label: string; percent: number; detail?: string; tone?: 'primary' | 'calm' }) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <View className="gap-1.5" accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: clamped }}>
      <View className="flex-row items-baseline justify-between">
        <Text className="text-sm font-semibold text-ink">{label}</Text>
        <Text className="text-sm text-muted">{detail ?? `${clamped}%`}</Text>
      </View>
      <View className="h-2 overflow-hidden rounded-full bg-surface">
        <View className={`h-2 rounded-full ${tone === 'calm' ? 'bg-calm' : 'bg-primary'}`} style={{ width: `${clamped}%` }} />
      </View>
    </View>
  );
}

/** Completion and mastery, always side by side and labelled, so they are never confused. */
export function CompletionAndMastery({ completion, mastery }: { completion: { done: number; total: number; percent: number }; mastery: { mastered: number; percent: number } }) {
  return (
    <View className="gap-3">
      <ProgressBar label="Completed" percent={completion.percent} detail={`${completion.done} of ${completion.total} · ${completion.percent}%`} />
      <ProgressBar label="Mastered" percent={mastery.percent} detail={`${mastery.mastered} · ${mastery.percent}%`} tone="calm" />
    </View>
  );
}

export function MasteryBadge({ level }: { level: MasteryLevel }) {
  const { label, tone } = MASTERY_LEVELS[level];
  const style = {
    muted: { bg: 'bg-surface', text: 'text-muted' },
    primary: { bg: 'bg-primary-soft', text: 'text-primary' },
    alert: { bg: 'bg-alert/10', text: 'text-alert' },
    warning: { bg: 'bg-warning/15', text: 'text-ink' },
    calm: { bg: 'bg-calm-soft', text: 'text-calm' },
  }[tone];
  return (
    <View className={`rounded-full px-2 py-0.5 ${style.bg}`}>
      <Text className={`text-xs font-semibold ${style.text}`}>{label}</Text>
    </View>
  );
}

export function StateIcon({ state, size = 20 }: { state: NodeState; size?: number }) {
  const colors = useColors();
  const color = state === 'completed' ? colors.calm : state === 'in_progress' ? colors.primary : colors.faint;
  return <Icon name={NODE_STATES[state].icon} size={size} color={color} />;
}

/** One calendar session: when, what, and its status. */
export function SessionRow({
  session,
  topic,
  today,
  showDay,
  onPress,
  first,
  note,
  label,
}: {
  session: PathSession;
  topic: string | null;
  today: string;
  showDay?: boolean;
  onPress?: () => void;
  first?: boolean;
  /** Extra detail at the end of the second line, e.g. the path's name. */
  note?: string;
  /** Shown first on the second line, before the time, e.g. the path's name. */
  label?: string;
}) {
  const colors = useColors();
  const kind = SESSION_KINDS[session.kind];
  const status =
    session.status === 'done' ? 'Done' : session.status === 'missed' ? 'Missed' : session.status === 'skipped' ? 'Skipped' : session.edited ? 'Moved' : null;
  const faded = session.status === 'missed' || session.status === 'skipped';
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={`${label ? `${label}, ` : ''}${showDay ? `${dayLabel(session.day, today)}, ` : ''}${timeRange(session)}: ${kind.label}${topic ? `, ${topic}` : ''}${status ? `, ${status}` : ''}`}
      className={`flex-row items-center gap-3 px-4 py-3 active:bg-surface ${first ? '' : 'border-t border-line'}`}
    >
      <View className={`h-9 w-9 items-center justify-center rounded-xl ${faded ? 'bg-surface' : 'bg-primary-soft'}`}>
        <Icon name={session.status === 'done' ? 'checkmark' : kind.icon} size={18} color={faded ? colors.faint : session.status === 'done' ? colors.calm : colors.primary} />
      </View>
      <View className="flex-1">
        <Text className={`text-sm font-semibold ${faded ? 'text-muted' : 'text-ink'}`} numberOfLines={1}>
          {kind.label}
          {topic ? `: ${topic}` : ''}
        </Text>
        <Text className="text-xs text-muted" numberOfLines={1}>
          {label ? <Text className="font-semibold text-primary">{label} · </Text> : null}
          {showDay ? `${dayLabel(session.day, today)} · ` : ''}
          {timeRange(session)} · {session.minutes} min{status ? ` · ${status}` : ''}
          {note ? ` · ${note}` : ''}
        </Text>
      </View>
      {onPress ? <Icon name="chevron-forward" size={16} color={colors.muted} /> : null}
    </Pressable>
  );
}

const REC_ICONS: Record<Recommendation['type'], IconName> = {
  explain_simpler: 'bulb-outline',
  extra_practice: 'barbell-outline',
  schedule_revision: 'repeat-outline',
  reassess: 'help-circle-outline',
  ease_next: 'git-merge-outline',
  skip_ahead: 'play-forward-outline',
  go_deeper: 'trending-up-outline',
  trim_revision: 'remove-circle-outline',
  take_quiz: 'help-circle-outline',
  try_exercises: 'barbell-outline',
  catch_up: 'calendar-outline',
};

/** A recommendation, the numbers behind it, and Yes / No thanks. */
export function RecommendationCard({ rec, busy, onAccept, onDismiss }: { rec: Recommendation; busy: boolean; onAccept: () => void; onDismiss: () => void }) {
  const colors = useColors();
  return (
    <View className="gap-2 rounded-2xl border border-line bg-card p-3">
      <View className="flex-row items-start gap-3">
        <Icon name={REC_ICONS[rec.type]} size={20} color={colors.primary} />
        <View className="flex-1 gap-0.5">
          <Text className="text-sm font-semibold text-ink">{rec.title}</Text>
          <Text className="text-xs leading-4 text-muted">{rec.reason}</Text>
        </View>
      </View>
      <View className="flex-row justify-end gap-2">
        {busy ? (
          <ActivityIndicator color={colors.primary} />
        ) : (
          <>
            <Pressable onPress={onDismiss} accessibilityRole="button" accessibilityLabel={`No thanks: ${rec.title}`} className="rounded-full px-3 py-1.5 active:bg-surface">
              <Text className="text-sm font-semibold text-muted">No thanks</Text>
            </Pressable>
            <Pressable onPress={onAccept} accessibilityRole="button" accessibilityLabel={`Yes: ${rec.title}`} className="rounded-full bg-primary px-4 py-1.5 active:bg-primary-dark">
              <Text className="text-sm font-semibold text-white">Yes</Text>
            </Pressable>
          </>
        )}
      </View>
    </View>
  );
}

/** Mon–Sun toggles. */
export function WeekdayPicker({ days, onChange, label = 'Study days' }: { days: number[]; onChange: (days: number[]) => void; label?: string }) {
  return (
    <View className="flex-row flex-wrap gap-2" accessibilityLabel={label}>
      {WEEKDAY_OPTIONS.map(({ day, label }) => {
        const on = days.includes(day);
        return (
          <Pressable
            key={day}
            onPress={() => onChange(on ? days.filter((d) => d !== day) : [...days, day].sort())}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
            accessibilityLabel={label}
            className={`h-10 min-w-12 items-center justify-center rounded-full px-3 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
          >
            <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A row in a list card: icon, title, detail, and something on the right. */
export function ListRow({
  icon,
  iconColor,
  title,
  detail,
  right,
  onPress,
  first,
  label,
}: {
  icon?: ReactNode;
  iconColor?: string;
  title: string;
  detail?: string;
  right?: ReactNode;
  onPress?: () => void;
  first?: boolean;
  label?: string;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={label}
      className={`flex-row items-center gap-3 px-4 py-3 active:bg-surface ${first ? '' : 'border-t border-line'}`}
    >
      {icon}
      <View className="flex-1">
        <Text className="text-sm font-semibold text-ink" numberOfLines={2}>
          {title}
        </Text>
        {detail ? <Text className="text-xs text-muted">{detail}</Text> : null}
      </View>
      {right}
      {onPress ? <Icon name="chevron-forward" size={16} color={iconColor ?? colors.muted} /> : null}
    </Pressable>
  );
}

/** A number with what it counts, e.g. "3/5 · study days kept". */
export function StatTile({ value, label }: { value: string; label: string }) {
  return (
    <View className="min-w-28 flex-1 gap-0.5 rounded-xl bg-surface p-3" accessible accessibilityLabel={`${value} ${label}`}>
      <Text className="text-lg font-extrabold text-ink">{value}</Text>
      <Text className="text-xs text-muted">{label}</Text>
    </View>
  );
}

/** "Step 1 of 4 · Your goal", with a bar of one segment per step. */
export function StepHeader({ steps, current }: { steps: string[]; current: number }) {
  return (
    <View className="gap-2" accessible accessibilityLabel={`Step ${current + 1} of ${steps.length}: ${steps[current]}`}>
      <View className="flex-row gap-1.5">
        {steps.map((name, i) => (
          <View key={name} className={`h-1.5 flex-1 rounded-full ${i <= current ? 'bg-primary' : 'bg-surface'}`} />
        ))}
      </View>
      <Text className="text-xs font-semibold uppercase text-muted">
        Step {current + 1} of {steps.length} · {steps[current]}
      </Text>
    </View>
  );
}

/** Two to four choices side by side, each with a short line on what it means. */
export function ChoiceCards<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string; hint: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View className="flex-row gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={String(option.value)}
            onPress={() => onChange(option.value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={`${option.label}: ${option.hint}`}
            className={`flex-1 gap-0.5 rounded-2xl border px-3 py-2.5 ${on ? 'border-primary bg-primary-soft' : 'border-line bg-card active:bg-surface'}`}
          >
            <Text className={`text-sm font-bold ${on ? 'text-primary' : 'text-ink'}`}>{option.label}</Text>
            <Text className="text-xs leading-4 text-muted">{option.hint}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const QUICK_WINDOWS: { label: string; window: TimeWindow }[] = [
  { label: 'Morning', window: { from: 7 * 60, to: 8 * 60 } },
  { label: 'Afternoon', window: { from: 13 * 60, to: 14 * 60 } },
  { label: 'Evening', window: { from: 19 * 60, to: 20 * 60 } },
];

const overlapsAny = (w: TimeWindow, windows: TimeWindow[]) => windows.some((o) => w.from < o.to && o.from < w.to);

/**
 * The times of day the student studies, e.g. 11:00–12:00 and 19:00–20:00: each with its start and
 * end (in 15-minute steps, never running into the next), a way to add another or remove one, and
 * quick ones to add.
 */
export function TimeWindowsEditor({ windows, onChange }: { windows: TimeWindow[]; onChange: (windows: TimeWindow[]) => void }) {
  const colors = useColors();
  const sorted = [...windows].sort((a, b) => a.from - b.from);
  const set = (i: number, patch: Partial<TimeWindow>) => onChange(sorted.map((w, k) => (k === i ? { ...w, ...patch } : w)));
  const add = (w: TimeWindow) => onChange([...sorted, w].sort((a, b) => a.from - b.from));

  /** The next free hour after the last study time, or before the first. */
  function nextFree(): TimeWindow | null {
    const last = sorted.at(-1);
    if (!last) return { from: 18 * 60, to: 19 * 60 };
    const after = { from: Math.min(last.to + 60, 23 * 60), to: Math.min(last.to + 120, 24 * 60) };
    if (after.to - after.from >= MIN_WINDOW && !overlapsAny(after, sorted)) return after;
    const first = sorted[0];
    const before = { from: Math.max(0, first.from - 120), to: Math.max(MIN_WINDOW, first.from - 60) };
    return before.to - before.from >= MIN_WINDOW && !overlapsAny(before, sorted) ? before : null;
  }
  const free = sorted.length < MAX_WINDOWS ? nextFree() : null;

  return (
    <View className="gap-3">
      {sorted.map((w, i) => {
        const prevEnd = i > 0 ? sorted[i - 1].to : 0;
        const nextStart = i < sorted.length - 1 ? sorted[i + 1].from : 24 * 60;
        return (
          <View key={i} className="gap-2 rounded-xl bg-surface p-3">
            <View className="flex-row items-center justify-between">
              <Text className="text-sm font-bold text-ink">
                {showTime(w.from)} – {showTime(w.to)} <Text className="font-normal text-muted">· {duration(w.to - w.from)}</Text>
              </Text>
              {sorted.length > 1 ? (
                <Pressable
                  onPress={() => onChange(sorted.filter((_, k) => k !== i))}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${showTime(w.from)} to ${showTime(w.to)}`}
                  hitSlop={10}
                >
                  <Icon name="close" size={18} color={colors.muted} />
                </Pressable>
              ) : null}
            </View>
            <TimeField label="Starts" value={w.from} min={prevEnd} max={w.to - MIN_WINDOW} onChange={(from) => set(i, { from })} />
            <TimeField label="Ends" value={w.to} min={w.from + MIN_WINDOW} max={nextStart} onChange={(to) => set(i, { to })} />
          </View>
        );
      })}
      {free ? (
        <Pressable onPress={() => add(free)} accessibilityRole="button" className="flex-row items-center gap-2 self-start rounded-full border border-line px-3 py-1.5 active:bg-surface">
          <Icon name="add" size={16} color={colors.primary} />
          <Text className="text-sm font-semibold text-primary">Add another time</Text>
        </Pressable>
      ) : null}
      {sorted.length < MAX_WINDOWS ? (
        <View className="flex-row flex-wrap items-center gap-2">
          <Text className="text-xs text-muted">Quick add:</Text>
          {QUICK_WINDOWS.map(({ label, window }) => {
            const taken = overlapsAny(window, sorted);
            return (
              <Pressable
                key={label}
                onPress={() => add(window)}
                disabled={taken}
                accessibilityRole="button"
                accessibilityLabel={`Add ${label}, ${showTime(window.from)} to ${showTime(window.to)}`}
                accessibilityState={{ disabled: taken }}
                className={`rounded-full px-3 py-1 ${taken ? 'bg-surface opacity-50' : 'bg-surface active:bg-line'}`}
              >
                <Text className="text-xs font-semibold text-ink">
                  {label} {showTime(window.from)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

/** Steps of − and + on a time, in minutes. */
const TIME_STEP = 15;

/**
 * A time of day to set with − and + (15-minute steps), or by typing it ("17:30", "5:30 pm", "1730").
 * A typed time outside min–max is refused with a short note, and the last good time comes back.
 */
export function TimeField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  const colors = useColors();
  const [draft, setDraft] = useState<string | null>(null); // null = not being typed in
  const [problem, setProblem] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    const read = parseClock(draft);
    // Midnight as an end (12:00 am, 0:00) is the end of the day.
    const typed = read === 0 && min > 0 && max === 24 * 60 ? max : read;
    setDraft(null);
    if (typed === null) {
      setProblem('Type a time like 17:30 or 5:30 pm.');
    } else if (typed < min || typed > max) {
      setProblem(`Between ${showTime(min)} and ${showTime(max)}.`);
    } else {
      setProblem(null);
      if (typed !== value) onChange(typed);
    }
  };
  const step = (by: number) => {
    setProblem(null);
    // From a time off the grid (typed), − and + go to the next 15 minutes first.
    const next = by > 0 ? Math.floor(value / TIME_STEP) * TIME_STEP + TIME_STEP : Math.ceil(value / TIME_STEP) * TIME_STEP - TIME_STEP;
    onChange(Math.min(max, Math.max(min, next)));
  };

  return (
    <View className="gap-1">
      <View className="flex-row items-center justify-between gap-3">
        <Text className="flex-1 text-sm font-semibold text-ink">{label}</Text>
        <StepButton sign="−" label={`Earlier: ${label}`} disabled={value <= min} onPress={() => step(-1)} />
        <TextInput
          value={draft ?? showTime(value)}
          onChangeText={setDraft}
          onFocus={() => setDraft(showTime(value))}
          onBlur={commit}
          onSubmitEditing={commit}
          selectTextOnFocus
          returnKeyType="done"
          keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
          autoCorrect={false}
          autoCapitalize="none"
          maxLength={8}
          accessibilityLabel={`${label} time`}
          accessibilityHint="Type a time like 17:30"
          className={`w-24 rounded-xl border px-1 py-2 text-center text-sm text-ink ${problem ? 'border-alert' : draft !== null ? 'border-primary' : 'border-line'} bg-card`}
          placeholderTextColor={colors.faint}
        />
        <StepButton sign="+" label={`Later: ${label}`} disabled={value >= max} onPress={() => step(1)} />
      </View>
      {problem ? <Text className="text-right text-xs text-alert">{problem}</Text> : null}
    </View>
  );
}

function StepButton({ sign, label, disabled, onPress }: { sign: string; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={10}
      className="h-10 w-10 items-center justify-center rounded-xl border border-line bg-card active:bg-surface"
    >
      <Text className={`text-lg font-bold ${disabled ? 'text-muted' : 'text-ink'}`}>{sign}</Text>
    </Pressable>
  );
}

export type PathTab = 'roadmap' | 'schedule' | 'practice' | 'projects' | 'progress';

const PATH_TABS: { key: PathTab; label: string; icon: IconName }[] = [
  { key: 'roadmap', label: 'Roadmap', icon: 'map-outline' },
  { key: 'schedule', label: 'Schedule', icon: 'calendar-outline' },
  { key: 'practice', label: 'Practice', icon: 'code-slash-outline' },
  { key: 'projects', label: 'Projects', icon: 'layers-outline' },
  { key: 'progress', label: 'Progress', icon: 'stats-chart-outline' },
];

/** Whether a path has anything for its Projects tab: project items, or project-sized exercises. */
export const hasProjects = (nodes: PathNode[], exercises: PathExercise[]) =>
  nodes.some((n) => n.kind === 'project') || exercises.some((e) => e.kind === 'project' || e.kind === 'mini_project');

/**
 * A path's screens as a row of tabs. The roadmap is the path's home: the other tabs open over it,
 * and switching between them replaces the screen, so Back always returns to the roadmap.
 * Projects is left out when the path has none.
 */
export function PathTabs({ pathId, active, projects }: { pathId: string; active: PathTab; projects: boolean }) {
  const colors = useColors();
  const go = (tab: PathTab) => {
    if (tab === active) return;
    if (tab === 'roadmap') {
      if (router.canGoBack()) router.back();
      else router.replace({ pathname: '/paths/[id]', params: { id: pathId } });
      return;
    }
    const target = { pathname: `/paths/[id]/${tab}` as '/paths/[id]/schedule', params: { id: pathId } };
    if (active === 'roadmap') router.push(target);
    else router.replace(target);
  };
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2" accessibilityRole="tablist">
      {PATH_TABS.filter((t) => projects || t.key !== 'projects').map((tab) => {
        const on = tab.key === active;
        return (
          <Pressable
            key={tab.key}
            onPress={() => go(tab.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            className={`flex-row items-center gap-2 rounded-xl border px-3.5 py-2 ${on ? 'border-primary bg-primary-soft' : 'border-line bg-card active:bg-surface'}`}
          >
            <Icon name={tab.icon} size={16} color={on ? colors.primary : colors.muted} />
            <Text className={`text-sm font-semibold ${on ? 'text-primary' : 'text-ink'}`}>{tab.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

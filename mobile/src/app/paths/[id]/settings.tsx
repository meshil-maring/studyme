import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiField, Chips } from '@/components/ai/ai-parts';
import { Card, CardTitle, TimeWindowsEditor, WeekdayPicker } from '@/components/paths/parts';
import { PathFolder } from '@/components/paths/path-folders';
import { Stepper } from '@/components/stats/parts';
import { Button, EmptyState, useColors } from '@/components/ui';
import { pausePath, planCalendar, resumePath, startPath } from '@/data/path-calendar';
import { deletePath, setPathStatus, updatePath } from '@/data/paths';
import { usePath, type PathData } from '@/hooks/use-path';
import { SKIP_COST } from '@/lib/achievements';
import { confirm } from '@/lib/confirm';
import { addDays, dayKey, fromDayKey } from '@/lib/dates';
import { minutesPerWeek } from '@/lib/path-plan';
import { dayLabel, duration } from '@/lib/path-view';
import { windowsTotal, type Availability, type Level, type Preferences, type TargetLevel } from '@/lib/paths';
import { refreshSessionAlerts } from '@/services/path-alerts';

const LEVELS: { value: Level; label: string }[] = [
  { value: 'beginner', label: 'New to it' },
  { value: 'intermediate', label: 'Know the basics' },
  { value: 'advanced', label: 'Quite experienced' },
];
const TARGETS: { value: TargetLevel; label: string }[] = [
  { value: 'intermediate', label: 'Solid basics' },
  { value: 'advanced', label: 'Confident' },
  { value: 'expert', label: 'Expert' },
];
const PRACTICE = [
  { value: 0.4, label: 'Some' },
  { value: 0.5, label: 'Half' },
  { value: 0.65, label: 'Mostly practice' },
];
/** Finish-by choices, in weeks from today; 0 = no deadline. */
const FINISH = [
  { value: 0, label: 'No deadline' },
  { value: 4, label: 'In 1 month' },
  { value: 8, label: 'In 2 months' },
  { value: 13, label: 'In 3 months' },
  { value: 26, label: 'In 6 months' },
];

/**
 * A learning path's settings: the goal, levels, study time and finish date, practice and
 * reminders; pause, finish, archive or delete. Changing time plans the calendar again from now;
 * what was already studied stays. URL: /paths/[id]/settings
 */
export default function PathSettingsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, reload } = usePath(id);
  if (data === undefined) return <View className="flex-1 bg-page" />;
  if (data === null) return <EmptyState icon="settings-outline" title="This path isn't here" text="It may have been deleted." />;
  // Keyed by path, so the form starts again from the saved values for another path.
  return <SettingsForm key={data.path.id} data={data} reload={reload} />;
}

type Form = {
  title: string;
  goal: string;
  level: Level;
  target: TargetLevel;
  availability: Availability;
  preferences: Preferences;
  /** Weeks from today to finish by (0 = no deadline); null = leave the finish date as it is. */
  finishWeeks: number | null;
};

function SettingsForm({ data, reload }: { data: PathData; reload: () => Promise<void> }) {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const [form, setForm] = useState<Form>(() => {
    const p = data.path;
    return { title: p.title, goal: p.goal, level: p.level, target: p.target, availability: p.availability, preferences: p.preferences, finishWeeks: null };
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const { path } = data;
  const today = dayKey(new Date());
  const change = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const avail = (patch: Partial<Availability>) => change({ availability: { ...form.availability, ...patch } });

  const after = async (message: string) => {
    setNotice(message);
    await reload();
    void refreshSessionAlerts(db).catch(() => undefined);
  };

  async function save() {
    setSaving(true);
    try {
      const timing =
        JSON.stringify(form.availability) !== JSON.stringify(path.availability) ||
        form.preferences.practiceShare !== path.preferences.practiceShare ||
        form.finishWeeks !== null;
      await updatePath(db, path.id, {
        title: form.title,
        goal: form.goal,
        level: form.level,
        target: form.target,
        availability: form.availability,
        preferences: form.preferences,
        ...(form.finishWeeks !== null ? { endDate: form.finishWeeks > 0 ? dayKey(addDays(fromDayKey(today), form.finishWeeks * 7 - 1)) : null } : {}),
      });
      if (timing && path.status === 'active') {
        const result = await planCalendar(db, path.id);
        await after(result.late ? 'Saved. The calendar was planned again, but it now runs past your finish date.' : 'Saved. The calendar was planned again from now; what you studied stays.');
      } else {
        await after('Saved.');
      }
      setForm({ ...form, finishWeeks: null });
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    const ok = await confirm('Delete this learning path?', 'Its roadmap, calendar and exercises are deleted. Its lessons stay in your notes.', 'Delete');
    if (!ok) return;
    await deletePath(db, path.id);
    void refreshSessionAlerts(db).catch(() => undefined);
    router.dismissTo('/paths');
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Path settings' }} />
      <ScrollView contentContainerClassName="w-full max-w-2xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        {notice ? <Text className="px-1 text-sm text-calm">{notice}</Text> : null}
        <Card>
          <CardTitle>Goal</CardTitle>
          <AiField label="Name" value={form.title} onChange={(title) => change({ title })} maxLength={200} />
          <AiField label="What you want to learn" value={form.goal} onChange={(goal) => change({ goal })} multiline maxLength={2000} />
          <Text className="px-1 text-sm font-bold text-ink">Starting level</Text>
          <Chips label="Starting level" options={LEVELS} value={form.level} onChange={(level) => change({ level })} />
          <Text className="px-1 text-sm font-bold text-ink">Target</Text>
          <Chips label="Target" options={TARGETS} value={form.target} onChange={(target) => change({ target })} />
          <Text className="text-xs text-muted">The roadmap stays as it is; new lessons and exercises follow the new goal.</Text>
        </Card>

        <Card>
          <CardTitle>Study time</CardTitle>
          <WeekdayPicker days={form.availability.days} onChange={(days) => avail({ days })} />
          <Text className="px-1 text-sm font-bold text-ink">Study times</Text>
          <TimeWindowsEditor windows={form.availability.windows} onChange={(windows) => avail({ windows, minutesPerDay: windowsTotal(windows) })} />
          <Stepper label="Longest session" value={form.availability.maxSessionMinutes} text={`${form.availability.maxSessionMinutes} min`} step={5} min={15} max={120} onChange={(maxSessionMinutes) => avail({ maxSessionMinutes })} />
          <Stepper label="Break between" value={form.availability.breakMinutes} text={`${form.availability.breakMinutes} min`} step={5} min={0} max={30} onChange={(breakMinutes) => avail({ breakMinutes })} />
          <Text className="text-sm text-muted">
            {form.availability.days.length} {form.availability.days.length === 1 ? 'day' : 'days'} × {duration(windowsTotal(form.availability.windows))} ={' '}
            {duration(minutesPerWeek(form.availability))} a week
          </Text>
          <Text className="px-1 text-sm font-bold text-ink">Finish by</Text>
          <Text className="px-1 text-xs text-muted">Now: {path.endDate ? dayLabel(path.endDate, today) : 'no deadline'}</Text>
          <Chips label="Finish by" options={FINISH} value={form.finishWeeks ?? -1} onChange={(finishWeeks) => change({ finishWeeks })} />
        </Card>

        <Card>
          <CardTitle>Practice and reminders</CardTitle>
          <Chips label="Practice share" options={PRACTICE} value={form.preferences.practiceShare} onChange={(practiceShare) => change({ preferences: { ...form.preferences, practiceShare } })} />
          <AiField
            label="How you like to learn"
            value={form.preferences.style}
            onChange={(style) => change({ preferences: { ...form.preferences, style } })}
            placeholder="e.g. Examples first"
            maxLength={500}
          />
          <View className="flex-row items-center justify-between">
            <Text className="flex-1 text-sm font-semibold text-ink">Remind me before each session</Text>
            <Switch
              value={form.preferences.notify}
              onValueChange={(notify) => change({ preferences: { ...form.preferences, notify } })}
              accessibilityLabel="Remind me before each session"
              trackColor={{ false: colors.line, true: colors.primary }}
              thumbColor={colors.white}
            />
          </View>
          <View className="flex-row items-center justify-between gap-3">
            <View className="flex-1">
              <Text className="text-sm font-semibold text-ink">Allow skipping steps</Text>
              <Text className="text-xs text-muted">A lesson, practice or quiz you don’t need. Skipping one costs {SKIP_COST} XP.</Text>
            </View>
            <Switch
              value={form.preferences.allowSkip}
              onValueChange={(allowSkip) => change({ preferences: { ...form.preferences, allowSkip } })}
              accessibilityLabel="Allow skipping steps"
              trackColor={{ false: colors.line, true: colors.primary }}
              thumbColor={colors.white}
            />
          </View>
        </Card>

        <Button label={saving ? 'Saving…' : 'Save changes'} icon="checkmark" disabled={saving || form.availability.days.length === 0} onPress={() => void save()} />

        <Card>
          <CardTitle>Lessons in Notes</CardTitle>
          <PathFolder path={path} onMoved={() => void reload()} />
        </Card>

        <Card>
          <CardTitle>This path</CardTitle>
          {path.status === 'active' ? (
            <Button label="Pause" icon="pause" variant="secondary" onPress={() => void pausePath(db, path.id).then(() => after('Paused. Nothing counts as missed until you resume.'))} />
          ) : path.status === 'draft' ? (
            // Saved by an AI app (ChatGPT, Claude) whose calendar wasn't planned yet.
            <Button
              label="Start this path"
              icon="play"
              onPress={() => void startPath(db, path.id).then(() => after('Started. Your study sessions are planned from today.'))}
            />
          ) : path.status === 'paused' || path.status === 'archived' || path.status === 'completed' ? (
            // Sessions that fell while it was put away aren't counted as missed.
            <Button
              label="Resume"
              icon="play"
              variant="secondary"
              onPress={() => void resumePath(db, path.id).then(() => after('Resumed. The calendar is planned from today.'))}
            />
          ) : null}
          {path.status !== 'completed' ? (
            <Button label="Mark as finished" icon="trophy-outline" variant="secondary" onPress={() => void setPathStatus(db, path.id, 'completed').then(() => after('Finished. Everything stays here to look back on.'))} />
          ) : null}
          {path.status !== 'archived' ? (
            <Button label="Archive" icon="archive-outline" variant="secondary" onPress={() => void setPathStatus(db, path.id, 'archived').then(() => after('Archived. It stays at the end of your list.'))} />
          ) : null}
          <Button label="Delete path" icon="trash-outline" variant="secondary" onPress={() => void remove()} />
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

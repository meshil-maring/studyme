import { router, Stack } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiUsageLine, AiWorking, Chips } from '@/components/ai/ai-parts';
import { NotePicker } from '@/components/notes/note-picker';
import { Card, CardTitle, ChoiceCards, StepHeader, TimeWindowsEditor, WeekdayPicker } from '@/components/paths/parts';
import { Stepper } from '@/components/stats/parts';
import { Button, Icon, IconButton, Pill, useColors } from '@/components/ui';
import { startPath } from '@/data/path-calendar';
import { createPath, savePlan } from '@/data/paths';
import type { Note } from '@/data/types';
import { useAiTask } from '@/hooks/use-path';
import { noteForAi } from '@/lib/ai';
import { addDays, dayKey } from '@/lib/dates';
import { minutesPerWeek, planRequest, planTotals, removeTopic, type PathPlan } from '@/lib/path-plan';
import { duration } from '@/lib/path-view';
import { DEFAULT_AVAILABILITY, windowsTotal, type Availability, type Level, type TargetLevel } from '@/lib/paths';
import { runAi } from '@/services/ai-api';

const LEVELS: { value: Level; label: string; hint: string }[] = [
  { value: 'beginner', label: 'New to it', hint: 'Starting from zero' },
  { value: 'intermediate', label: 'Know the basics', hint: 'Tried it a little' },
  { value: 'advanced', label: 'Experienced', hint: 'Use it already' },
];
const TARGETS: { value: TargetLevel; label: string; hint: string }[] = [
  { value: 'intermediate', label: 'Solid basics', hint: 'Understand the core' },
  { value: 'advanced', label: 'Confident', hint: 'Build things alone' },
  { value: 'expert', label: 'Expert', hint: 'Advanced, in depth' },
];
const STEPS: Step[] = ['goal', 'time', 'more', 'preview'];
const STEP_NAMES = ['Your goal', 'Your time', 'How you learn', 'Your roadmap'];
const DURATIONS = [
  { value: 0, label: 'AI suggests' },
  { value: 4, label: '1 month' },
  { value: 8, label: '2 months' },
  { value: 13, label: '3 months' },
  { value: 26, label: '6 months' },
];
const PRACTICE = [
  { value: 0.4, label: 'Lighter', hint: 'More reading, some practice' },
  { value: 0.5, label: 'Balanced', hint: 'Half learning, half practice' },
  { value: 0.65, label: 'Hands-on', hint: 'Mostly exercises and projects' },
];
/** Ways of learning to tap; sent to the AI as the student's learning style. */
const STYLES = ['Examples first', 'Step by step', 'Short explanations', 'Visual and diagrams', 'Real-world projects', 'Lots of practice'];
const EXAMPLES = ['Learn Python from beginner to advanced', 'JavaScript for web development', 'Data structures and algorithms', 'Prepare for my university chemistry exam'];

type Step = 'goal' | 'time' | 'more' | 'preview';

/**
 * Plans a new learning path: the goal in the student's own words, where they start, their time,
 * then a roadmap from the AI to look through (and trim) before it goes on the calendar.
 * URL: /paths/new
 */
export default function NewPathScreen() {
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'New learning path' }} />
      <AiGate>
        <NewPath />
      </AiGate>
    </View>
  );
}

function NewPath() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const { run, working, error, setError } = useAiTask();

  const [step, setStep] = useState<Step>('goal');
  const [goal, setGoal] = useState('');
  const [subject, setSubject] = useState('');
  const [level, setLevel] = useState<Level>('beginner');
  const [target, setTarget] = useState<TargetLevel>('intermediate');
  const [availability, setAvailability] = useState<Availability>(DEFAULT_AVAILABILITY);
  const [weeks, setWeeks] = useState(0);
  const [styleTags, setStyleTags] = useState<string[]>([]);
  const [styleExtra, setStyleExtra] = useState('');
  const style = [...styleTags, styleExtra.trim()].filter(Boolean).join('; ');
  const [practiceShare, setPracticeShare] = useState(0.5);
  const [notify, setNotify] = useState(true);
  const [sources, setSources] = useState<Note[]>([]);
  const [picking, setPicking] = useState(false);
  const [plan, setPlan] = useState<PathPlan | null>(null);
  const [changes, setChanges] = useState('');
  const [starting, setStarting] = useState(false);

  const today = dayKey(new Date());
  const endDate = weeks > 0 ? dayKey(addDays(new Date(), weeks * 7 - 1)) : null;
  const change = (patch: Partial<Availability>) => setAvailability((a) => ({ ...a, ...patch }));

  async function makePlan(instructions?: string) {
    const syllabus = sources
      .map((n) => `# ${n.title}\n${noteForAi(n)}`)
      .join('\n\n')
      .trim();
    const request = planRequest({ goal, subject, level, target, availability, startDate: today, endDate, style, syllabus, instructions });
    const result = await run('Planning your roadmap…', () => runAi('path_plan', request, { fresh: Boolean(instructions) }));
    if (result) {
      setPlan(result.plan);
      setStep('preview');
    }
  }

  async function start() {
    if (!plan || starting) return;
    setStarting(true);
    try {
      const pathId = await createPath(db, {
        title: plan.title || goal.slice(0, 80),
        goal,
        subject,
        level,
        target,
        availability,
        preferences: { style, practiceShare, notify, sourceNoteIds: sources.map((n) => n.id) },
        startDate: today,
        endDate,
      });
      await savePlan(db, pathId, plan);
      await startPath(db, pathId);
      router.replace({ pathname: '/paths/[id]', params: { id: pathId } });
    } catch {
      setStarting(false);
      setError('Could not save the path. Please try again.');
    }
  }

  const totals = plan ? planTotals(plan) : null;
  const weekly = minutesPerWeek(availability);
  const canNext = step === 'goal' ? goal.trim().length >= 5 : step === 'time' ? availability.days.length > 0 : true;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-4 px-4 pb-8 pt-3" keyboardShouldPersistTaps="handled">
        {!working ? <StepHeader steps={STEP_NAMES} current={STEPS.indexOf(step)} /> : null}
        {working ? (
          <AiWorking label={working} />
        ) : step === 'goal' ? (
          <>
            <AiField
              label="What do you want to learn?"
              hint="Say it in your own words: the goal, and why if it helps. AI turns it into a roadmap you can check before anything is saved."
              value={goal}
              onChange={setGoal}
              placeholder="e.g. Learn Python so I can analyse data for my research"
              multiline
              maxLength={2000}
            />
            <View className="gap-2">
              <Text className="px-1 text-xs font-semibold uppercase text-muted">Or start from an example</Text>
              <View className="flex-row flex-wrap gap-2">
                {EXAMPLES.map((example) => {
                  const on = goal === example;
                  return (
                    <Pressable
                      key={example}
                      onPress={() => setGoal(example)}
                      accessibilityRole="button"
                      accessibilityLabel={`Example: ${example}`}
                      className={`rounded-full px-3 py-1.5 ${on ? 'bg-primary-soft' : 'bg-surface active:bg-line'}`}
                    >
                      <Text className={`text-sm ${on ? 'font-semibold text-primary' : 'text-ink'}`}>{example}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <View className="gap-2">
              <Text className="px-1 text-sm font-bold text-ink">Where are you starting?</Text>
              <ChoiceCards label="Where you are starting" options={LEVELS} value={level} onChange={setLevel} />
            </View>
            <View className="gap-2">
              <Text className="px-1 text-sm font-bold text-ink">Where do you want to get?</Text>
              <ChoiceCards label="Where you want to get" options={TARGETS} value={target} onChange={setTarget} />
            </View>
          </>
        ) : step === 'time' ? (
          <>
            <Card>
              <CardTitle>Study days</CardTitle>
              <WeekdayPicker days={availability.days} onChange={(days) => change({ days })} />
            </Card>
            <Card>
              <CardTitle>Study times</CardTitle>
              <Text className="-mt-1 text-xs text-muted">When you study on those days. Add more than one if you study in parts, e.g. a morning hour and an evening hour.</Text>
              <TimeWindowsEditor windows={availability.windows} onChange={(windows) => change({ windows, minutesPerDay: windowsTotal(windows) })} />
            </Card>
            <Card>
              <CardTitle>Sessions</CardTitle>
              <Stepper label="Longest session" value={availability.maxSessionMinutes} text={`${availability.maxSessionMinutes} min`} step={5} min={15} max={120} onChange={(maxSessionMinutes) => change({ maxSessionMinutes })} />
              <Stepper label="Break between" value={availability.breakMinutes} text={`${availability.breakMinutes} min`} step={5} min={0} max={30} onChange={(breakMinutes) => change({ breakMinutes })} />
              <Text className="text-xs text-muted">Longer work is split into sessions, with a break between them.</Text>
            </Card>
            <View className="flex-row items-center gap-2 rounded-2xl bg-primary-soft px-4 py-3">
              <Icon name="time-outline" size={18} color={colors.primary} />
              <Text className="flex-1 text-sm font-semibold text-ink">
                {availability.days.length} {availability.days.length === 1 ? 'day' : 'days'} × {duration(windowsTotal(availability.windows))} = {duration(weekly)} a week
              </Text>
            </View>
            <View className="gap-1.5">
              <Text className="px-1 text-sm font-bold text-ink">How long should it take?</Text>
              <Chips
                label="Duration"
                options={DURATIONS.map((d) => ({ value: d.value, label: d.value > 0 && weekly > 0 ? `${d.label} · ~${Math.round((d.value * weekly) / 60)} h` : d.label }))}
                value={weeks}
                onChange={setWeeks}
              />
            </View>
          </>
        ) : step === 'more' ? (
          <>
            {/* What is about to be sent, with a way back to change it. */}
            <Card className="gap-2 bg-surface">
              <Text className="text-sm font-semibold text-ink" numberOfLines={2}>
                {goal.trim()}
              </Text>
              <View className="flex-row items-center justify-between gap-2">
                <Text className="flex-1 text-xs text-muted">
                  {LEVELS.find((l) => l.value === level)?.label} → {TARGETS.find((t) => t.value === target)?.label}
                </Text>
                <Pressable onPress={() => setStep('goal')} accessibilityRole="button" accessibilityLabel="Change the goal or levels" hitSlop={8}>
                  <Text className="text-xs font-semibold text-primary">Change</Text>
                </Pressable>
              </View>
              <View className="flex-row items-center justify-between gap-2">
                <Text className="flex-1 text-xs text-muted">
                  {availability.days.length} {availability.days.length === 1 ? 'day' : 'days'} a week · {duration(weekly)} a week ·{' '}
                  {weeks > 0 ? `over ${DURATIONS.find((d) => d.value === weeks)?.label}` : 'AI suggests how long'}
                </Text>
                <Pressable onPress={() => setStep('time')} accessibilityRole="button" accessibilityLabel="Change the study time" hitSlop={8}>
                  <Text className="text-xs font-semibold text-primary">Change</Text>
                </Pressable>
              </View>
            </Card>

            <View className="gap-2">
              <Text className="px-1 text-sm font-bold text-ink">How do you like to learn?</Text>
              <Text className="px-1 text-xs text-muted">Pick any that suit you; lessons and exercises follow them.</Text>
              <View className="flex-row flex-wrap gap-2" accessibilityLabel="How you like to learn">
                {STYLES.map((tag) => {
                  const on = styleTags.includes(tag);
                  return (
                    <Pressable
                      key={tag}
                      onPress={() => setStyleTags(on ? styleTags.filter((t) => t !== tag) : [...styleTags, tag])}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      className={`flex-row items-center gap-1 rounded-full px-3 py-1.5 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
                    >
                      {on ? <Icon name="checkmark" size={14} color={colors.white} /> : null}
                      <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{tag}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <AiField label="Anything else? (optional)" value={styleExtra} onChange={setStyleExtra} placeholder="e.g. I learn best with analogies" maxLength={300} />
            </View>

            <View className="gap-2">
              <Text className="px-1 text-sm font-bold text-ink">How much practice?</Text>
              <ChoiceCards label="How much practice" options={PRACTICE} value={practiceShare} onChange={setPracticeShare} />
            </View>

            <Card>
              <CardTitle>Extra details (optional)</CardTitle>
              <AiField
                label="Subject"
                hint="AI works it out from your goal if you leave it empty."
                value={subject}
                onChange={setSubject}
                placeholder="e.g. Python"
                maxLength={200}
              />
              <View className="gap-1.5">
                <Text className="px-1 text-sm font-bold text-ink">Syllabus or notes</Text>
                <Text className="px-1 text-xs text-muted">The roadmap follows them where they fit, e.g. your course outline.</Text>
                {sources.map((note) => (
                  <View key={note.id} className="flex-row items-center gap-2 rounded-xl bg-surface pl-3">
                    <Icon name="document-text-outline" size={18} color={colors.primary} />
                    <Text className="flex-1 text-sm text-ink" numberOfLines={1}>
                      {note.title || 'Untitled'}
                    </Text>
                    <IconButton icon="close" label={`Remove ${note.title}`} onPress={() => setSources(sources.filter((n) => n.id !== note.id))} />
                  </View>
                ))}
                <Pressable
                  onPress={() => setPicking(true)}
                  accessibilityRole="button"
                  className="flex-row items-center gap-2 self-start rounded-full border border-line px-3 py-1.5 active:bg-surface"
                >
                  <Icon name="add" size={16} color={colors.primary} />
                  <Text className="text-sm font-semibold text-primary">{sources.length ? 'Add another note' : 'Add a note'}</Text>
                </Pressable>
              </View>
            </Card>

            <Card>
              <View className="flex-row items-center gap-3">
                <Icon name="notifications-outline" size={20} color={colors.primary} />
                <View className="flex-1">
                  <Text className="text-sm font-semibold text-ink">Remind me before each session</Text>
                  <Text className="text-xs text-muted">A notification 10 minutes before, on this device.</Text>
                </View>
                <Switch value={notify} onValueChange={setNotify} accessibilityLabel="Remind me before each session" />
              </View>
            </Card>
          </>
        ) : plan && totals ? (
          <>
            <Card>
              <Text className="text-xl font-extrabold text-ink">{plan.title || goal}</Text>
              {plan.summary ? <Text className="text-sm leading-5 text-ink">{plan.summary}</Text> : null}
              <View className="flex-row flex-wrap gap-1.5">
                <Pill icon="layers-outline" label={`${totals.topics} topics`} />
                <Pill icon="construct-outline" label={`${totals.projects} projects`} />
                <Pill icon="time-outline" label={duration(totals.minutes)} />
                <Pill icon="calendar-outline" label={`about ${Math.max(1, Math.ceil(totals.minutes / Math.max(30, weekly)))} weeks`} />
              </View>
              {weeks > 0 && totals.minutes > weeks * weekly ? (
                <Text className="text-sm text-alert">
                  That’s more than the {duration(weeks * weekly)} you have in {weeks} weeks. Remove topics, add study time, or allow longer.
                </Text>
              ) : null}
              {plan.fixes.droppedPrereqs + plan.fixes.reordered > 0 ? (
                <Text className="text-xs text-muted">Some topics were put in a better order so each comes after what it needs.</Text>
              ) : null}
            </Card>
            {plan.stages.map((stage, s) => (
              <Card key={`${s}-${stage.title}`}>
                <CardTitle>
                  Stage {s + 1}: {stage.title}
                </CardTitle>
                {stage.modules.map((module, m) => (
                  <View key={`${m}-${module.title}`} className="gap-1">
                    <Text className="text-sm font-bold text-muted">{module.title}</Text>
                    {module.topics.map((topic) => (
                      <View key={topic.key} className="flex-row items-center gap-2">
                        <Icon name={topic.kind === 'project' ? 'construct-outline' : 'ellipse-outline'} size={14} color={colors.primary} />
                        <Text className="flex-1 text-sm text-ink">{topic.title}</Text>
                        <Text className="text-xs text-muted">{duration(topic.minutes)}</Text>
                        <IconButton icon="close" label={`Remove ${topic.title}`} onPress={() => setPlan(removeTopic(plan, topic.key))} />
                      </View>
                    ))}
                  </View>
                ))}
                {stage.milestone ? (
                  <View className="flex-row items-start gap-2 rounded-xl bg-calm-soft p-2.5">
                    <Icon name="flag-outline" size={16} color={colors.calm} />
                    <Text className="flex-1 text-sm text-ink">{stage.milestone}</Text>
                  </View>
                ) : null}
              </Card>
            ))}
            <AiField label="Want something different?" value={changes} onChange={setChanges} placeholder="e.g. More on web scraping, skip the history" multiline maxLength={1000} />
            <Button label="Plan it again" icon="refresh" variant="secondary" disabled={!changes.trim()} onPress={() => void makePlan(changes.trim())} />
          </>
        ) : null}
        {error ? <AiErrorBox message={error} onRetry={() => void makePlan()} /> : null}
      </ScrollView>

      {!working ? (
        <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
          <View className="w-full max-w-2xl gap-2 self-center">
            {step === 'preview' ? (
              <Button label={starting ? 'Starting…' : 'Start this path'} icon="play" variant="cta" disabled={starting || !plan?.stages.length} onPress={() => void start()} />
            ) : step === 'more' ? (
              <Button label="Plan my roadmap" icon="sparkles" variant="cta" onPress={() => void makePlan()} />
            ) : (
              <Button label="Next" icon="arrow-forward" disabled={!canNext} onPress={() => setStep(step === 'goal' ? 'time' : 'more')} />
            )}
            {!canNext ? (
              <Text className="text-center text-xs text-muted">
                {step === 'goal' ? 'Describe your goal in a few words to continue.' : 'Pick at least one study day to continue.'}
              </Text>
            ) : null}
            {step !== 'goal' ? (
              <Pressable onPress={() => setStep(step === 'preview' ? 'more' : step === 'more' ? 'time' : 'goal')} accessibilityRole="button" className="items-center py-1">
                <Text className="text-sm font-semibold text-primary">Back</Text>
              </Pressable>
            ) : null}
            <AiUsageLine />
          </View>
        </View>
      ) : null}
      <NotePicker
        visible={picking}
        title="Use a note as the syllabus"
        onClose={() => setPicking(false)}
        onPick={(note) => {
          setPicking(false);
          if (!sources.some((n) => n.id === note.id)) setSources([...sources, note]);
        }}
      />
    </KeyboardAvoidingView>
  );
}

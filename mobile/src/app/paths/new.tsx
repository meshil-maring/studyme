import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiUsageLine, AiWorking, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { ExternalAiPath } from '@/components/ai/external-ai-path';
import { FolderPicker } from '@/components/notes/folder-picker';
import { FolderTrail } from '@/components/notes/folder-trail';
import { NotePicker } from '@/components/notes/note-picker';
import { Card, CardTitle, ChoiceCards, StepHeader, TimeWindowsEditor, WeekdayPicker } from '@/components/paths/parts';
import { Stepper } from '@/components/stats/parts';
import { Button, EmptyState, Icon, IconButton, Pill, useColors, type IconName } from '@/components/ui';
import { ActionSheet } from '@/components/ui/action-sheet';
import { startPath } from '@/data/path-calendar';
import { getFolderPath } from '@/data/folders';
import { createPathFolder, PATHS_FOLDER } from '@/data/path-lessons';
import { createPath, listPaths, savePlan } from '@/data/paths';
import type { FolderCrumb, Note } from '@/data/types';
import { SKIP_COST } from '@/lib/achievements';
import { noteForAi } from '@/lib/ai';
import { addDays, dayKey } from '@/lib/dates';
import {
  DURATION_CHOICES,
  LEARNING_STYLES,
  LEVEL_CHOICES,
  minutesPerWeek,
  planRequest,
  planTotals,
  PRACTICE_CHOICES,
  removeTopic,
  TARGET_CHOICES,
  type PathPlan,
} from '@/lib/path-plan';
import { timeClashes, type TimeClash } from '@/lib/path-schedule';
import { clashWhen, duration } from '@/lib/path-view';
import { DEFAULT_AVAILABILITY, windowsTotal, type Availability, type Level, type TargetLevel } from '@/lib/paths';
import { useFeature } from '@/services/feature-locks';
import { clearPlanJob, getPlanJob, startPlanning, updatePlanJob, usePlanJob, type PlanDraft } from '@/services/path-planner';

const STEPS: Step[] = ['goal', 'time', 'more', 'preview'];
const STEP_NAMES = ['Your goal', 'Your time', 'How you learn', 'Your roadmap'];
const EXAMPLES = ['Learn Python from beginner to advanced', 'JavaScript for web development', 'Data structures and algorithms', 'Prepare for my university chemistry exam'];

type Step = 'goal' | 'time' | 'more' | 'preview';

/**
 * Plans a new learning path: the goal in the student's own words, where they start, their time,
 * then a roadmap from the AI to look through (and trim) before it goes on the calendar. A second
 * tab builds the same request as a prompt for ChatGPT or Claude, which plan the path through the
 * StudyMeAI connector; it works without StudyMe AI, so it stays outside the AI gate.
 * URL: /paths/new[?via=external (opens on the ChatGPT or Claude tab)]
 */
export default function NewPathScreen() {
  const colors = useColors();
  const { via } = useLocalSearchParams<{ via?: string }>();
  const [tab, setTab] = useState<'studyme' | 'external'>(via === 'external' ? 'external' : 'studyme');
  // A new path needs a plan with learning paths, whichever AI plans it (lib/features.ts).
  const paths = useFeature('learning_paths');

  if (paths.state === 'off') {
    return (
      <View className="flex-1 bg-page">
        <Stack.Screen options={{ title: 'New learning path' }} />
        <EmptyState
          icon="lock-closed-outline"
          title={`New learning paths need ${paths.needs}`}
          text="The learning paths you already have keep working: their lessons, practice, calendar and reminders."
          action={<Button label="See plans" icon="pricetags-outline" onPress={() => router.push('/plans')} />}
        />
      </View>
    );
  }

  const tabs = [
    { id: 'studyme', label: 'StudyMe AI', icon: 'sparkles' },
    { id: 'external', label: 'ChatGPT or Claude', icon: 'chatbubble-ellipses-outline' },
  ] as const;
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'New learning path' }} />
      <View className="w-full max-w-2xl self-center px-4 pb-2 pt-2">
        <View className="flex-row rounded-full bg-surface p-1" accessibilityRole="tablist">
          {tabs.map((t) => {
            const on = tab === t.id;
            return (
              <Pressable
                key={t.id}
                onPress={() => setTab(t.id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                className={`h-10 flex-1 flex-row items-center justify-center gap-1.5 rounded-full ${on ? 'bg-primary' : 'active:bg-line'}`}
              >
                <Icon name={t.icon} size={16} color={on ? colors.white : colors.muted} />
                <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-muted'}`} numberOfLines={1}>
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {tab === 'external' ? (
        <ExternalAiPath />
      ) : (
        <AiGate>
          <NewPath />
        </AiGate>
      )}
    </View>
  );
}

function NewPath() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const updateUsage = useUpdateAiUsage();
  // Planning runs in the background (services/path-planner): the student can leave and come back.
  const job = usePlanJob();
  const [initial] = useState(() => getPlanJob());
  const saved = initial?.draft;

  const [step, setStep] = useState<Step>(initial ? (initial.plan ? 'preview' : 'more') : 'goal');
  const [goal, setGoal] = useState(saved?.goal ?? '');
  const [subject, setSubject] = useState(saved?.subject ?? '');
  const [level, setLevel] = useState<Level>(saved?.level ?? 'beginner');
  const [target, setTarget] = useState<TargetLevel>(saved?.target ?? 'intermediate');
  const [availability, setAvailability] = useState<Availability>(saved?.availability ?? DEFAULT_AVAILABILITY);
  const [weeks, setWeeks] = useState(saved?.weeks ?? 0);
  const [styleTags, setStyleTags] = useState<string[]>(saved?.styleTags ?? []);
  const [styleExtra, setStyleExtra] = useState(saved?.styleExtra ?? '');
  const style = [...styleTags, styleExtra.trim()].filter(Boolean).join('; ');
  const [practiceShare, setPracticeShare] = useState(saved?.practiceShare ?? 0.5);
  const [notify, setNotify] = useState(saved?.notify ?? true);
  const [allowSkip, setAllowSkip] = useState(saved?.allowSkip ?? true);
  const [showMore, setShowMore] = useState(false);
  const [sources, setSources] = useState<Note[]>(saved?.sources ?? []);
  const [picking, setPicking] = useState(false);
  const [changes, setChanges] = useState(saved?.changes ?? '');
  const [starting, setStarting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Study times shared with another active path: asked about on leaving the time step. null = not
  // asked yet (or the times changed since); [] = share the time; ids = those paths give it up.
  const [takeTimeFrom, setTakeTimeFrom] = useState<string[] | null>(saved?.takeTimeFrom ?? null);
  const [clashes, setClashes] = useState<TimeClash[]>([]);
  // Where the lessons folder goes: undefined = "Learning paths" (the default), null = top of Notes.
  const [lessonsParentId, setLessonsParentId] = useState<string | null | undefined>(saved?.lessonsParentId);
  const [lessonsCrumbs, setLessonsCrumbs] = useState<FolderCrumb[]>([]);
  const [choosingFolder, setChoosingFolder] = useState(false);
  useEffect(() => {
    void getFolderPath(db, lessonsParentId ?? null).then(setLessonsCrumbs);
  }, [db, lessonsParentId]);

  const plan = job?.plan ?? null;
  const setPlan = (next: PathPlan) => updatePlanJob({ plan: next });
  const working = job?.status === 'planning' ? job.label : null;
  const error = saveError ?? (job?.status === 'failed' ? job.error : null);

  // The roadmap arrived: show it.
  const lastStatus = useRef(job?.status);
  useEffect(() => {
    if (lastStatus.current === 'planning' && job?.status === 'ready') {
      setStep('preview');
      setChanges('');
    }
    lastStatus.current = job?.status;
  }, [job?.status]);

  const today = dayKey(new Date());
  const endDate = weeks > 0 ? dayKey(addDays(new Date(), weeks * 7 - 1)) : null;
  const change = (patch: Partial<Availability>) => {
    setAvailability((a) => ({ ...a, ...patch }));
    setTakeTimeFrom(null);
  };

  /** Leaves the time step, first asking what to do if another path already studies then. */
  async function leaveTime() {
    if (takeTimeFrom === null) {
      const active = (await listPaths(db)).filter((p) => p.status === 'active');
      const found = timeClashes(availability, active);
      if (found.length > 0) {
        setClashes(found);
        return;
      }
    }
    setStep('more');
  }
  function decideClash(take: boolean) {
    setTakeTimeFrom(take ? clashes.map((c) => c.pathId) : []);
    setClashes([]);
    setStep('more');
  }

  function makePlan(instructions?: string) {
    const syllabus = sources
      .map((n) => `# ${n.title}\n${noteForAi(n)}`)
      .join('\n\n')
      .trim();
    const request = planRequest({ goal, subject, level, target, availability, startDate: today, endDate, style, syllabus, instructions });
    const draft: PlanDraft = { goal, subject, level, target, availability, weeks, styleTags, styleExtra, practiceShare, notify, allowSkip, sources, changes, takeTimeFrom: takeTimeFrom ?? [], lessonsParentId };
    setSaveError(null);
    startPlanning(draft, request, { fresh: Boolean(instructions), onUsage: updateUsage });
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
        preferences: { style, practiceShare, notify, allowSkip, sourceNoteIds: sources.map((n) => n.id) },
        startDate: today,
        endDate,
      });
      if (lessonsParentId !== undefined) await createPathFolder(db, pathId, lessonsParentId);
      await savePlan(db, pathId, plan);
      await startPath(db, pathId, new Date(), takeTimeFrom ?? []);
      clearPlanJob();
      router.replace({ pathname: '/paths/[id]', params: { id: pathId } });
    } catch {
      setStarting(false);
      setSaveError('Could not save the path. Please try again.');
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
          <>
            <AiWorking label={working} action="path_plan" />
            <Card>
              <View className="flex-row items-start gap-3">
                <Icon name="information-circle-outline" size={20} color={colors.primary} />
                <Text className="flex-1 text-sm leading-5 text-ink">
                  You can leave this screen. Planning keeps going, and your roadmap waits for you in Learning paths.
                </Text>
              </View>
              <Button label="Back to Learning paths" icon="map-outline" variant="secondary" onPress={() => (router.canGoBack() ? router.back() : router.replace('/paths'))} />
              <Pressable
                onPress={() => {
                  clearPlanJob();
                  setStep('more');
                }}
                accessibilityRole="button"
                className="items-center py-1"
              >
                <Text className="text-sm font-semibold text-muted">Cancel planning</Text>
              </Pressable>
            </Card>
          </>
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
              <ChoiceCards label="Where you are starting" options={LEVEL_CHOICES} value={level} onChange={setLevel} />
            </View>
            <View className="gap-2">
              <Text className="px-1 text-sm font-bold text-ink">Where do you want to get?</Text>
              <ChoiceCards label="Where you want to get" options={TARGET_CHOICES} value={target} onChange={setTarget} />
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
                options={DURATION_CHOICES.map((d) => ({ value: d.value, label: d.value > 0 && weekly > 0 ? `${d.label} · ~${Math.round((d.value * weekly) / 60)} h` : d.label }))}
                value={weeks}
                onChange={setWeeks}
              />
            </View>
          </>
        ) : step === 'more' ? (
          <>
            <View className="gap-2">
              <Text className="px-1 text-sm font-bold text-ink">How do you like to learn?</Text>
              <Text className="px-1 text-xs text-muted">Pick any that suit you.</Text>
              <View className="flex-row flex-wrap gap-2" accessibilityLabel="How you like to learn">
                {LEARNING_STYLES.map((tag) => {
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
            </View>

            <View className="gap-2">
              <Text className="px-1 text-sm font-bold text-ink">How much practice?</Text>
              <ChoiceCards label="How much practice" options={PRACTICE_CHOICES} value={practiceShare} onChange={setPracticeShare} />
            </View>

            <SwitchRow
              title="Session reminders"
              label="Remind me before each session"
              detail={notify ? 'On · 10 minutes before each session' : 'Off · no reminders'}
              icon={notify ? 'notifications' : 'notifications-off-outline'}
              value={notify}
              onChange={setNotify}
            />
            <SwitchRow
              title="Allow skipping steps"
              label="Allow skipping steps"
              detail={allowSkip ? `On · skip a lesson, practice or quiz you don’t need, at a cost of ${SKIP_COST} XP` : 'Off · every step of a topic is there to be done'}
              icon={allowSkip ? 'play-skip-forward' : 'play-skip-forward-outline'}
              value={allowSkip}
              onChange={setAllowSkip}
            />

            {/* Where the lessons go in Notes, shown like a folder on a computer. */}
            <View className="gap-1.5">
              <Text className="px-1 text-sm font-bold text-ink">Where should the lessons go?</Text>
              <FolderTrail
                label="Lessons folder"
                crumbs={lessonsParentId === undefined ? [] : lessonsCrumbs}
                extra={`${lessonsParentId === undefined ? `${PATHS_FOLDER} › ` : ''}${goal.trim().slice(0, 40) || 'This path'}${goal.trim().length > 40 ? '…' : ''}`}
                onMove={() => setChoosingFolder(true)}
                moveLabel="Choose folder"
              />
              <Text className="px-1 text-xs text-muted">A folder for this path, with a folder per stage and the lessons inside. You can move it later.</Text>
            </View>

            {/* Optional extras stay out of the way until asked for. */}
            <Pressable
              onPress={() => setShowMore(!showMore)}
              accessibilityRole="button"
              accessibilityState={{ expanded: showMore }}
              className="flex-row items-center gap-2 self-start px-1 py-1"
              hitSlop={8}
            >
              <Icon name={showMore ? 'chevron-up' : 'chevron-down'} size={16} color={colors.primary} />
              <Text className="text-sm font-semibold text-primary">{showMore ? 'Hide extra details' : 'Add more details (optional)'}</Text>
            </Pressable>

            {showMore ? (
            <Card>
              <AiField label="Anything else?" value={styleExtra} onChange={setStyleExtra} placeholder="e.g. I learn best with analogies" maxLength={300} />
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
            ) : null}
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
            <Button label="Plan it again" icon="refresh" variant="secondary" disabled={!changes.trim()} onPress={() => makePlan(changes.trim())} />
          </>
        ) : null}
        {error ? <AiErrorBox message={error} onRetry={() => makePlan()} /> : null}
      </ScrollView>

      {!working ? (
        <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
          <View className="w-full max-w-2xl gap-2 self-center">
            {step === 'preview' ? (
              <Button label={starting ? 'Starting…' : 'Start this path'} icon="play" variant="cta" disabled={starting || !plan?.stages.length} onPress={() => void start()} />
            ) : step === 'more' ? (
              <Button label="Plan my roadmap" icon="sparkles" variant="cta" onPress={() => makePlan()} />
            ) : (
              <Button label="Next" icon="arrow-forward" disabled={!canNext} onPress={() => (step === 'goal' ? setStep('time') : void leaveTime())} />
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
      <ActionSheet
        visible={clashes.length > 0}
        title="You already study then"
        subtitle={clashes.map((c) => `${c.title || 'Another path'}: ${clashWhen(c)}`).join('\n')}
        wrapSubtitle
        onClose={() => setClashes([])}
        actions={[
          { icon: 'time-outline', label: 'Change the time', tint: 'primary', onPress: () => setClashes([]) },
          {
            icon: 'swap-horizontal',
            label: clashes.length === 1 ? `Use it for this path (${clashes[0].title || 'the other path'} moves)` : 'Use it for this path (the others move)',
            tint: 'cta',
            onPress: () => decideClash(true),
          },
          { icon: 'git-merge-outline', label: 'Keep the same time (share it)', tint: 'calm', onPress: () => decideClash(false) },
        ]}
      />
      <FolderPicker
        visible={choosingFolder}
        title="Keep the lessons in…"
        verb="Keep in"
        currentFolderId=""
        movingFolderIds={[]}
        onClose={() => setChoosingFolder(false)}
        onPick={(id) => {
          setChoosingFolder(false);
          setLessonsParentId(id);
        }}
      />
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

/** A setting to turn on or off: the whole row toggles, and its icon, text and border all show the state. */
function SwitchRow({
  title,
  detail,
  label,
  icon,
  value,
  onChange,
}: {
  title: string;
  detail: string;
  label: string;
  icon: IconName;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => onChange(!value)}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      accessibilityHint={detail}
      className={`flex-row items-center gap-3 rounded-2xl border p-3 ${value ? 'border-primary bg-primary/10' : 'border-line bg-card active:bg-surface'}`}
    >
      <View className={`h-10 w-10 items-center justify-center rounded-full ${value ? 'bg-primary' : 'bg-surface'}`}>
        <Icon name={icon} size={20} color={value ? colors.white : colors.muted} />
      </View>
      <View className="flex-1">
        <Text className="text-sm font-semibold text-ink">{title}</Text>
        <Text className="text-xs text-muted">{detail}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        accessibilityElementsHidden
        importantForAccessibility="no"
        trackColor={{ false: colors.line, true: colors.primary }}
        thumbColor={colors.white}
      />
    </Pressable>
  );
}

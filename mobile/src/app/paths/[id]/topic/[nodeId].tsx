import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiInlineGate, AiUsageLine, AiWorking } from '@/components/ai/ai-parts';
import { Card, CardTitle, MasteryBadge } from '@/components/paths/parts';
import { LessonLocation } from '@/components/paths/path-folders';
import { Button, EmptyState, Icon, useColors, type IconName } from '@/components/ui';
import { completeRecommendation } from '@/data/path-adapt';
import { planCalendar } from '@/data/path-calendar';
import { saveLesson } from '@/data/path-lessons';
import { finishPathSession, pathDeck, topicCards } from '@/data/path-integration';
import { getSession, setNodeState } from '@/data/paths';
import { loadQuizData } from '@/data/quizzes';
import { useAiTask, usePath } from '@/hooks/use-path';
import { useStudyTime } from '@/hooks/use-study-time';
import { formatDuration } from '@/hooks/use-study-timer';
import { dayKey } from '@/lib/dates';
import { blockedBy } from '@/lib/path-plan';
import { lessonRequest, type LessonDepth } from '@/lib/path-practice';
import { dayLabel, duration, SESSION_KINDS } from '@/lib/path-view';
import type { PathSession, SessionKind } from '@/lib/paths';
import { runAi } from '@/services/ai-api';
import { refreshSessionAlerts } from '@/services/path-alerts';
import { endPathSession, liveSeconds, startPathSession, useActivePathSession } from '@/services/study-clock';

/**
 * One topic or project of a learning path: what it is, how the student is doing on it (measured,
 * never from opening it), its lesson, practice and quiz, and the study session when one is on.
 * URL: /paths/[id]/topic/[nodeId][?sessionId=…][&run=simpler|recap&recap=<topic>&rec=<key>]
 */
export default function TopicScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id: string; nodeId: string; sessionId?: string; run?: string; recap?: string; rec?: string }>();
  const { data, reload } = usePath(params.id);
  const { run, working, error } = useAiTask();
  const [session, setSession] = useState<PathSession | null>(null);
  const [quizId, setQuizId] = useState<string | null | undefined>(undefined);
  const [cards, setCards] = useState<{ id: string; deckId: string }[]>([]);
  const [showGoals, setShowGoals] = useState(false);
  const autoRun = useRef(false);

  useEffect(() => {
    if (params.sessionId) void getSession(db, params.sessionId).then(setSession);
  }, [db, params.sessionId]);
  useEffect(() => {
    void loadQuizData(db).then(({ quizzes }) =>
      setQuizId(quizzes.filter((q) => q.source?.kind === 'path_topic' && q.source.nodeId === params.nodeId).at(-1)?.id ?? null),
    );
    void topicCards(db, params.nodeId).then(setCards);
  }, [db, params.nodeId, data]);

  const studying = session?.status === 'planned';
  // The session counts every bit of study on this path until it is finished: here, the lesson,
  // the quiz, exercises and the path's flashcards (services/study-clock.ts).
  useEffect(() => {
    if (session?.status === 'planned') startPathSession(session);
  }, [session]);
  useStudyTime(db, { kind: 'topic', pathId: params.id, nodeId: params.nodeId });
  const running = useActivePathSession() === session?.id && studying;
  const elapsed = useLiveSeconds(running);

  const node = data?.nodes.find((n) => n.id === params.nodeId);

  async function makeLesson(depth: LessonDepth, instructions?: string) {
    if (!data || !node) return;
    const request = { ...lessonRequest(data.path, node, data.nodes, depth), ...(instructions ? { instructions } : {}) };
    const result = await run(depth === 'simpler' ? 'Explaining it more simply…' : depth === 'deeper' ? 'Going deeper…' : 'Writing your lesson…', () =>
      runAi('path_lesson', request, { fresh: depth !== 'standard' || Boolean(instructions) }),
    );
    if (!result) return;
    await saveLesson(db, node.id, result);
    if (params.rec) await completeRecommendation(db, data.path.id, params.rec);
    await reload();
  }

  // Sent here by a recommendation: do it once.
  useEffect(() => {
    if (!data || !node || autoRun.current || !params.run) return;
    autoRun.current = true;
    if (params.run === 'simpler') void makeLesson('simpler');
    if (params.run === 'recap') void makeLesson('standard', `Start with a short recap of "${params.recap ?? 'the topic before'}", which the student found hard.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, node]);

  if (data === undefined) return <View className="flex-1 bg-page" />;
  if (data === null || !node) return <EmptyState icon="map-outline" title="This topic isn't here" text="It may have been removed from the path." />;

  const { path, nodes } = data;
  const mastery = data.progress.mastery.topics.get(node.id);
  const before = blockedBy(node, nodes);
  const exercises = mastery?.exercises;

  async function finish() {
    if (!session) return;
    // Marked done with the time counted for it (already in the streak and statistics).
    const seconds = endPathSession(session.id);
    await finishPathSession(db, session, seconds);
    setSession({ ...session, status: 'done', seconds: session.seconds + seconds });
    await reload();
  }

  async function setState(state: 'completed' | 'skipped' | 'in_progress') {
    await setNodeState(db, node!.id, state);
    if (path.status === 'active') await planCalendar(db, path.id);
    await reload();
    void refreshSessionAlerts(db).catch(() => undefined);
  }

  const isProject = node.kind === 'project';
  const today = dayKey(new Date());
  const openLesson = () => router.push({ pathname: '/note/[id]', params: { id: node.noteId! } });
  const openPractice = () => router.push({ pathname: '/paths/[id]/practice/[nodeId]', params: { id: path.id, nodeId: node.id } });
  const openQuiz = () =>
    quizId ? router.push({ pathname: '/quiz/[id]', params: { id: quizId } }) : router.push({ pathname: '/quiz-new', params: { pathNodeId: node.id } });
  const reviewCards = () => {
    const deckId = cards[0].deckId;
    const ids = cards.filter((c) => c.deckId === deckId).map((c) => c.id);
    router.push({ pathname: '/study/[id]', params: { id: deckId, cards: ids.join(',') } });
  };
  const makeCards = () =>
    void pathDeck(db, path.id).then((deckId) => router.push({ pathname: '/note-cards', params: { noteId: node.noteId!, ai: '1', deckId } }));

  // The topic as a few steps in order; the first one not done yet is "up next".
  const target = node.criteria.quizPercent;
  const steps: Step[] = [
    {
      key: 'learn',
      title: isProject ? 'Read the brief' : 'Learn it',
      done: Boolean(node.noteId),
      detail: node.noteId ? (isProject ? 'Brief ready in your notes' : 'Lesson ready in your notes') : `AI writes a short ${isProject ? 'brief' : 'lesson'} for you`,
      action: node.noteId
        ? { label: isProject ? 'Open the brief' : 'Open the lesson', icon: 'book-outline', onPress: openLesson }
        : { label: isProject ? 'Make the brief' : 'Make the lesson', icon: 'sparkles', onPress: () => void makeLesson('standard'), ai: true },
    },
    {
      key: 'practise',
      title: isProject ? 'Build the project' : 'Practise',
      done: Boolean(exercises?.solvedAt),
      detail:
        exercises && exercises.required > 0
          ? `${exercises.solved} of ${exercises.required} solved on your own${
              exercises.withSolution > 0
                ? ` · ${exercises.withSolution} used the solution: try ${exercises.withSolution === 1 ? 'it' : 'them'} again on your own to count`
                : ''
            }`
          : isProject
            ? 'Work through it step by step'
            : 'Solve an exercise on your own',
      action: { label: isProject ? 'Work on the project' : 'Practise', icon: isProject ? 'construct-outline' : 'barbell-outline', onPress: openPractice },
    },
  ];
  if (!isProject && mastery) {
    steps.push({
      key: 'quiz',
      title: 'Pass the quiz',
      done: mastery.quiz.passedAt !== null,
      detail: mastery.quiz.best === null ? `Score ${target}% or more` : `Best ${mastery.quiz.best}% · pass at ${target}%`,
      action: { label: quizId ? 'Take the topic quiz' : 'Make a topic quiz', icon: 'help-circle-outline', onPress: openQuiz },
    });
    if (mastery.revision.needed) {
      const due = mastery.revision.dueDay;
      steps.push({
        key: 'revise',
        title: 'Revise it later',
        done: mastery.revision.done,
        waiting: !due || due > today,
        detail: mastery.revision.done
          ? 'You still knew it. Mastered!'
          : due
            ? due > today
              ? `Unlocks ${dayLabel(due, today).toLowerCase()}: quiz or cards at ${node.criteria.revisionPercent}%+`
              : `Due now: quiz or cards at ${node.criteria.revisionPercent}%+`
            : `${node.criteria.revisionAfterDays} days after you pass, check you still know it`,
        action:
          cards.length > 0
            ? { label: `Review the cards (${cards.length})`, icon: 'repeat-outline', onPress: reviewCards }
            : { label: quizId ? 'Take the topic quiz' : 'Make a topic quiz', icon: 'help-circle-outline', onPress: openQuiz },
      });
    }
  }
  const doneCount = steps.filter((s) => s.done).length;
  // During a session, the step it is for comes first, so the screen asks for one thing only.
  const forSession = studying ? steps.find((s) => s.key === SESSION_STEP[session!.kind] && !s.done && !s.waiting) : undefined;
  const next = forSession ?? steps.find((s) => !s.done && !s.waiting);
  const allDone = doneCount === steps.length;
  // "Completed" next to steps still open reads as a contradiction: say it was marked done.
  const stateText =
    node.state === 'completed' ? (allDone ? 'Completed' : 'Marked done') : node.state === 'skipped' ? 'Skipped' : node.state === 'in_progress' ? 'In progress' : null;

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: node.title }} />
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        {session ? (
          // The session: a slim bar with its timer, so it doesn't compete with the step to do.
          <View className={`flex-row items-center gap-3 rounded-2xl border px-3 py-2.5 ${studying ? 'border-primary bg-primary-soft' : 'border-line bg-card'}`}>
            <View className={`h-9 w-9 items-center justify-center rounded-full ${studying ? 'bg-primary' : 'bg-calm'}`}>
              <Icon name={studying ? SESSION_KINDS[session.kind].icon : 'checkmark'} size={18} color={colors.white} />
            </View>
            <View className="flex-1">
              <Text className="text-sm font-bold text-ink">
                {SESSION_KINDS[session.kind].label} session · {session.minutes} min
              </Text>
              <Text className="text-xs text-muted" accessibilityLiveRegion="none">
                {studying ? `Studying · ${formatDuration(session.seconds + elapsed)}` : `Done · ${Math.round(session.seconds / 60)} min`}
              </Text>
            </View>
            {studying ? (
              <Pressable
                onPress={() => void finish()}
                accessibilityRole="button"
                accessibilityLabel="Finish session"
                className="flex-row items-center gap-1 rounded-full bg-card px-3 py-2 active:bg-surface"
              >
                <Icon name="checkmark" size={16} color={colors.primary} />
                <Text className="text-sm font-semibold text-primary">Finish</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* What it is: one line of facts, the description, and the goals folded away */}
        <View className="gap-2 px-1">
          <Text className="text-xs font-semibold uppercase tracking-wide text-muted">
            {[isProject ? 'Project' : 'Topic', node.difficulty, duration(node.estMinutes), stateText].filter(Boolean).join(' · ')}
          </Text>
          {node.description ? <Text className="text-base leading-6 text-ink">{node.description}</Text> : null}
          {before.length > 0 ? <Text className="text-sm text-muted">Usually comes after {before.map((n) => n.title).join(', ')}. You can still start it.</Text> : null}
          {node.objectives.length > 0 ? (
            <View className="gap-2">
              <Pressable
                onPress={() => setShowGoals(!showGoals)}
                accessibilityRole="button"
                accessibilityState={{ expanded: showGoals }}
                hitSlop={8}
                className="flex-row items-center gap-1 self-start py-1"
              >
                <Text className="text-sm font-semibold text-primary">What you’ll be able to do ({node.objectives.length})</Text>
                <Icon name={showGoals ? 'chevron-up' : 'chevron-down'} size={16} color={colors.primary} />
              </Pressable>
              {showGoals
                ? node.objectives.map((o) => (
                    <View key={o} className="flex-row items-start gap-2">
                      <Icon name="checkmark-circle-outline" size={16} color={mastery?.level === 'mastered' ? colors.calm : colors.primary} />
                      <Text className="flex-1 text-sm leading-5 text-ink">{o}</Text>
                    </View>
                  ))
                : null}
            </View>
          ) : null}
        </View>

        {/* The steps, with the one to do now opened up: the only big button on the screen */}
        <Card>
          <CardTitle right={mastery ? <MasteryBadge level={mastery.level} /> : null}>
            Your steps <Text className="text-sm font-normal text-muted">· {allDone ? 'all done' : `${doneCount} of ${steps.length} done`}</Text>
          </CardTitle>
          {working ? <AiWorking label={working} action="path_lesson" /> : null}
          <View className="gap-1">
            {steps.map((s, i) => (
              <StepRow key={s.key} step={s} number={i + 1} next={s === next && !working} nowLabel={s === forSession ? 'This session' : 'Up next'} />
            ))}
          </View>
          {error ? <AiErrorBox message={error} /> : null}
          {node.noteId ? <LessonLocation key={node.noteId} noteId={node.noteId} /> : null}
          {mastery && (mastery.minutes > 0 || mastery.cards.accuracy != null) ? (
            <Text className="text-xs text-muted">
              {[mastery.minutes > 0 ? `${mastery.minutes} min studied` : null, mastery.cards.accuracy != null ? `cards ${mastery.cards.accuracy}% right` : null]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          ) : null}
          {mastery?.level === 'mastered' ? (
            <Text className="text-sm text-calm">Mastered: you passed it and still knew it at the revision check.</Text>
          ) : null}
        </Card>

        {/* Help when it doesn't click: small, out of the way */}
        <View className="gap-2">
          <Text className="px-1 text-xs font-semibold uppercase tracking-wide text-muted">Stuck?</Text>
          <View className="flex-row flex-wrap gap-2">
            {node.noteId && !working ? <Chip icon="bulb-outline" label="Explain more simply" onPress={() => void makeLesson('simpler')} /> : null}
            <Chip
              icon="chatbubbles-outline"
              label="Ask the assistant"
              onPress={() => router.push({ pathname: '/assistant/[id]', params: { id: 'new', pathId: path.id, nodeId: node.id } })}
            />
            {node.noteId && !working ? (
              <>
                <Chip icon="trending-up-outline" label="Go deeper" onPress={() => void makeLesson('deeper')} />
                <Chip icon="albums-outline" label="Make flashcards" onPress={makeCards} />
              </>
            ) : null}
            {cards.length > 0 && next?.key !== 'revise' ? <Chip icon="repeat-outline" label={`Review cards (${cards.length})`} onPress={reviewCards} /> : null}
          </View>
          <AiUsageLine />
        </View>

        {/* Completed / skipped: quiet links at the end */}
        <View className="flex-row items-center justify-center gap-6 pt-1">
          {node.state !== 'completed' ? (
            <TextLink icon="checkmark-circle-outline" label="Mark as done" onPress={() => void setState('completed')} />
          ) : null}
          {node.state === 'completed' || node.state === 'skipped' ? (
            <TextLink icon="refresh" label="Study it again" onPress={() => void setState('in_progress')} />
          ) : (
            <TextLink icon="play-skip-forward-outline" label="Skip this topic" onPress={() => void setState('skipped')} />
          )}
        </View>
      </ScrollView>
    </View>
  );
}

/** The step each kind of session is for. */
const SESSION_STEP: Record<SessionKind, Step['key']> = { learn: 'learn', practice: 'practise', project: 'practise', quiz: 'quiz', revision: 'revise' };

type Step = {
  key: 'learn' | 'practise' | 'quiz' | 'revise';
  title: string;
  detail: string;
  done: boolean;
  /** Not open yet (the revision check before its day). */
  waiting?: boolean;
  action: { label: string; icon: IconName; onPress: () => void; ai?: boolean };
};

/** A numbered step: a tick when done; the next one is highlighted with its button. */
function StepRow({ step, number, next, nowLabel }: { step: Step; number: number; next: boolean; nowLabel: string }) {
  const colors = useColors();
  const circle = step.done ? 'bg-calm' : next ? 'bg-primary' : 'border border-line bg-surface';
  const header = (
    <View className="flex-row items-center gap-3">
      <View className={`h-8 w-8 items-center justify-center rounded-full ${circle}`}>
        {step.done ? (
          <Icon name="checkmark" size={18} color={colors.white} />
        ) : step.waiting ? (
          <Icon name="lock-closed-outline" size={14} color={colors.muted} />
        ) : (
          <Text className={`text-sm font-bold ${next ? 'text-white' : 'text-muted'}`}>{number}</Text>
        )}
      </View>
      <View className="flex-1">
        <View className="flex-row items-center gap-2">
          <Text className={`text-base font-semibold ${step.done ? 'text-muted' : 'text-ink'}`}>{step.title}</Text>
          {next ? <Text className="text-xs font-bold uppercase text-primary">{nowLabel}</Text> : null}
        </View>
        <Text className="text-xs text-muted">{step.detail}</Text>
      </View>
      {!next ? <Icon name="chevron-forward" size={16} color={colors.muted} /> : null}
    </View>
  );

  if (next) {
    const button = <Button label={step.action.label} icon={step.action.icon} variant="cta" onPress={step.action.onPress} />;
    return (
      <View className="gap-3 rounded-2xl border border-primary bg-primary-soft p-3">
        {header}
        {step.action.ai ? <AiInlineGate>{button}</AiInlineGate> : button}
      </View>
    );
  }
  return (
    <Pressable
      onPress={step.action.onPress}
      accessibilityRole="button"
      accessibilityLabel={`Step ${number}, ${step.title}${step.done ? ', done' : ''}: ${step.action.label}`}
      className="rounded-2xl px-3 py-2.5 active:bg-surface"
    >
      {header}
    </Pressable>
  );
}

/** A small rounded action, for the extras that shouldn't compete with the steps. */
function Chip({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" className="flex-row items-center gap-1.5 rounded-full border border-line bg-card px-3 py-2 active:bg-surface">
      <Icon name={icon} size={16} color={colors.primary} />
      <Text className="text-sm font-semibold text-ink">{label}</Text>
    </Pressable>
  );
}

/** A small text button with an icon, for actions that are rarely needed. */
function TextLink({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={8} className="flex-row items-center gap-1.5 py-2">
      <Icon name={icon} size={16} color={colors.muted} />
      <Text className="text-sm font-semibold text-muted">{label}</Text>
    </Pressable>
  );
}

/** The running session's time, ticking every second while it runs. */
function useLiveSeconds(running: boolean): number {
  const [seconds, setSeconds] = useState(() => (running ? liveSeconds() : 0));
  useEffect(() => {
    if (!running) return;
    const tick = () => setSeconds(liveSeconds());
    const id = setInterval(tick, 1000);
    const first = setTimeout(tick, 0);
    return () => {
      clearInterval(id);
      clearTimeout(first);
    };
  }, [running]);
  return running ? seconds : 0;
}

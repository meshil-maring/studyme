import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiInlineGate, AiUsageLine, AiWorking, Chips } from '@/components/ai/ai-parts';
import { CodeSandboxProvider, useCodeRunner } from '@/components/paths/code-sandbox';
import { Card, CardTitle, ListRow } from '@/components/paths/parts';
import { EmptyState, Button, Icon, Pill, useColors } from '@/components/ui';
import { completeRecommendation } from '@/data/path-adapt';
import { checkSavedExercises, needsCheck, saveGeneratedExercises } from '@/data/path-lessons';
import { listExercises } from '@/data/paths';
import { getNote } from '@/data/notes';
import { useAiTask, usePath } from '@/hooks/use-path';
import { useStudyTime } from '@/hooks/use-study-time';
import { noteForAi } from '@/lib/ai';
import { REQUIRED_KINDS } from '@/lib/path-mastery';
import { defaultKinds, exercisesRequest, verifyExercises } from '@/lib/path-practice';
import { EXERCISE_LABELS } from '@/lib/path-view';
import type { ExerciseKind, PathExercise } from '@/lib/paths';
import type { Difficulty } from '@/lib/quiz';
import { runAi } from '@/services/ai-api';


/**
 * A topic's practice: its exercises and how each went, and more made by AI (aimed at mistakes,
 * or harder, when a recommendation sent the student here).
 * URL: /paths/[id]/practice/[nodeId][?run=more|harder&focus=…&rec=<key>]
 */
export default function PracticeScreen() {
  return (
    <CodeSandboxProvider>
      <Practice />
    </CodeSandboxProvider>
  );
}

function Practice() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const runner = useCodeRunner();
  const params = useLocalSearchParams<{ id: string; nodeId: string; run?: string; focus?: string; rec?: string }>();
  const { data, reload } = usePath(params.id);
  const { run, working, error } = useAiTask();
  const [exercises, setExercises] = useState<PathExercise[] | null>(null);
  const [kinds, setKinds] = useState<ExerciseKind[] | null>(null);
  const [count, setCount] = useState(3);
  const [difficulty, setDifficulty] = useState<Difficulty | null>(params.run === 'harder' ? 'hard' : null);
  const [notice, setNotice] = useState<string | null>(null);
  const autoRun = useRef(false);
  useStudyTime(db, { kind: 'practice', pathId: params.id, nodeId: params.nodeId });

  const node = data?.nodes.find((n) => n.id === params.nodeId);
  useEffect(() => {
    let live = true;
    void (async () => {
      const list = await listExercises(db, { nodeId: params.nodeId });
      const unchecked = list.filter(needsCheck);
      // Exercises an AI app saved without running them are checked before they are shown.
      if (live) setExercises(list.filter((x) => !needsCheck(x)));
      if (unchecked.length === 0) return;
      const checked = await checkSavedExercises(db, unchecked, runner);
      if (!live) return;
      setExercises((await listExercises(db, { nodeId: params.nodeId })).filter((x) => !needsCheck(x)));
      if (checked.removed > 0) {
        setNotice(`${checked.removed} exercise${checked.removed > 1 ? 's' : ''} from your AI app didn’t pass the checks (its solution failed its own tests), so ${checked.removed > 1 ? 'they were' : 'it was'} left out.`);
      }
    })();
    return () => {
      live = false;
    };
  }, [db, params.nodeId, data, runner]);

  async function generate(options: { focus?: string; difficulty?: Difficulty } = {}) {
    if (!data || !node || !exercises) return;
    const note = node.noteId ? await getNote(db, node.noteId) : null;
    const request = exercisesRequest(data.path, node, {
      existing: exercises,
      lesson: note ? noteForAi(note) : undefined,
      focus: options.focus,
      kinds: kinds ?? defaultKinds(data.path, node),
      count,
      difficulty: options.difficulty ?? difficulty ?? node.difficulty,
    });
    const made = await run('Writing exercises…', () => runAi('path_exercises', request, { fresh: true }));
    if (!made) return;
    const checked = await run('Checking each one by running its solution…', () => verifyExercises(made.exercises, runner));
    if (!checked) return;
    await saveGeneratedExercises(db, node.id, checked.kept);
    const dropped = made.dropped + checked.dropped;
    setNotice(
      checked.kept.length === 0
        ? 'None of the new exercises passed the checks, so none were added. Please try again.'
        : `${checked.kept.length} new exercise${checked.kept.length > 1 ? 's' : ''}.${dropped > 0 ? ` ${dropped} more didn’t pass the checks and were left out.` : ''}`,
    );
    if (params.rec && checked.kept.length > 0) await completeRecommendation(db, data.path.id, params.rec);
    await reload();
  }

  // Sent here by a recommendation: make them once.
  useEffect(() => {
    if (!data || !node || !exercises || autoRun.current || !params.run) return;
    autoRun.current = true;
    void generate(params.run === 'harder' ? { difficulty: 'hard' } : { focus: params.focus || undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, node, exercises]);

  if (data === undefined || exercises === null) return <View className="flex-1 bg-page" />;
  if (data === null || !node) return <EmptyState icon="barbell-outline" title="This topic isn't here" text="It may have been removed from the path." />;

  const attempts = data.attempts.filter((a) => a.nodeId === node.id);
  const status = (x: PathExercise) => {
    const mine = attempts.filter((a) => a.exerciseId === x.id);
    if (mine.some((a) => a.passed && !a.solutionSeen)) return { text: 'Solved on your own', icon: 'checkmark-circle' as const, color: colors.calm };
    if (mine.some((a) => a.passed)) return { text: 'Used the solution · try again to count', icon: 'refresh-circle-outline' as const, color: colors.warning };
    if (mine.length > 0) return { text: `Not right yet · ${mine.length} ${mine.length > 1 ? 'tries' : 'try'}`, icon: 'ellipse-outline' as const, color: colors.warning };
    return { text: 'Not started', icon: 'ellipse-outline' as const, color: colors.faint };
  };
  // Which exercises finish the Practise step (the rest are extra practice).
  const isProject = node.kind === 'project';
  const counts = (x: PathExercise) =>
    !(x.kind === 'coding' && x.spec.verified === false) && (isProject ? x.kind === 'project' || x.kind === 'mini_project' : REQUIRED_KINDS.has(x.kind));
  const progress = data.progress.mastery.topics.get(node.id)?.exercises;
  const required = exercises.filter(counts);
  const extra = exercises.filter((x) => !counts(x));
  const open = (x: PathExercise) => router.push({ pathname: '/paths/[id]/exercise/[exerciseId]', params: { id: data.path.id, exerciseId: x.id } });
  const rows = (list: PathExercise[]) =>
    list.map((x, i) => {
      const s = status(x);
      return (
        <ListRow
          key={x.id}
          first={i === 0}
          icon={<Icon name={s.icon} size={20} color={s.color} />}
          title={x.title}
          detail={`${EXERCISE_LABELS[x.kind]} · ${x.difficulty} · ${s.text}${x.kind === 'coding' && x.spec.verified === false ? ' · AI review only' : ''}`}
          label={`${x.title}, ${EXERCISE_LABELS[x.kind]}, ${s.text}`}
          onPress={() => open(x)}
        />
      );
    });
  const kindOptions = defaultKinds(data.path, node);
  const allKinds: ExerciseKind[] = data.path.preferences.codeLanguage
    ? ['coding', 'mcq', 'problem', 'mini_project', 'project']
    : ['mcq', 'problem', 'assignment', 'mini_project', 'project'];
  const chosen = kinds ?? kindOptions;

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: `Practise: ${node.title}` }} />
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        {exercises.length > 0 ? (
          <>
            {required.length > 0 ? (
              <View className="gap-2">
                <View className="gap-1.5 rounded-2xl bg-primary-soft p-3">
                  <View className="flex-row items-center justify-between">
                    <Text className="text-sm font-bold text-ink">To finish Practise</Text>
                    <Text className="text-sm font-bold text-primary">
                      {progress?.solved ?? 0} / {required.length}
                    </Text>
                  </View>
                  <View className="h-1.5 overflow-hidden rounded-full bg-card">
                    <View className="h-full rounded-full bg-calm" style={{ width: `${Math.round(((progress?.solved ?? 0) / required.length) * 100)}%` }} />
                  </View>
                  <Text className="text-xs text-muted">
                    Solve {required.length === 1 ? 'this one' : `these ${required.length}`} on your own, without opening the solution.
                    {progress && progress.withSolution > 0 ? ' Used the solution? Open it and tap “Try again on your own”.' : ''}
                  </Text>
                </View>
                <Card className="p-0 py-1">{rows(required)}</Card>
              </View>
            ) : null}
            {extra.length > 0 ? (
              <View className="gap-2">
                <Text className="px-1 text-xs font-semibold uppercase tracking-wide text-muted">{required.length ? 'Extra practice (optional)' : 'Exercises'}</Text>
                <Card className="p-0 py-1">{rows(extra)}</Card>
              </View>
            ) : null}
          </>
        ) : (
          <Text className="px-1 text-sm text-muted">No exercises yet. Practice is how a topic sticks: make a few below.</Text>
        )}

        <Card>
          <CardTitle>{exercises.length ? 'More exercises' : 'Make exercises'}</CardTitle>
          {working ? (
            <AiWorking label={working} action="path_exercises" />
          ) : (
            <AiInlineGate>
              <View className="flex-row flex-wrap gap-2" accessibilityLabel="Kinds of exercise">
                {allKinds.map((k) => {
                  const on = chosen.includes(k);
                  return (
                    <Button
                      key={k}
                      label={EXERCISE_LABELS[k]}
                      variant={on ? 'primary' : 'secondary'}
                      className="px-3 py-2"
                      onPress={() => setKinds(on ? chosen.filter((c) => c !== k) : [...chosen, k])}
                    />
                  );
                })}
              </View>
              <Chips label="How many" options={[1, 3, 5].map((n) => ({ value: n, label: String(n) }))} value={count} onChange={setCount} />
              <Chips
                label="Difficulty"
                options={[
                  { value: 'easy' as const, label: 'Easy' },
                  { value: 'medium' as const, label: 'Medium' },
                  { value: 'hard' as const, label: 'Hard' },
                ]}
                value={difficulty ?? node.difficulty}
                onChange={setDifficulty}
              />
              {data.path.preferences.codeLanguage ? (
                <View className="flex-row items-center gap-2">
                  <Pill icon="code-slash-outline" label={data.path.preferences.codeLanguage} />
                  <Text className="flex-1 text-xs text-muted">Coding exercises are checked by running their own solution against their tests before you see them.</Text>
                </View>
              ) : null}
              <Button label="Make exercises" icon="sparkles" disabled={chosen.length === 0} onPress={() => void generate()} />
            </AiInlineGate>
          )}
          {notice ? <Text className="text-sm text-ink">{notice}</Text> : null}
          {error ? <AiErrorBox message={error} /> : null}
          <AiUsageLine />
        </Card>
      </ScrollView>
    </View>
  );
}

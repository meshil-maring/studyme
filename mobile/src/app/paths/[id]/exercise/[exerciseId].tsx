import { Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiInlineGate, AiUsageLine, AiWorking } from '@/components/ai/ai-parts';
import { CodeSandboxProvider, useCodeRunner } from '@/components/paths/code-sandbox';
import { Card, CardTitle } from '@/components/paths/parts';
import { Button, EmptyState, Icon, Pill, useColors } from '@/components/ui';
import { getExercise, listExerciseAttempts, recordReveal, saveExerciseAttempt, setAttemptFeedback } from '@/data/paths';
import { useAiTask } from '@/hooks/use-path';
import { runnableLanguage } from '@/lib/code-runner';
import { confirm } from '@/lib/confirm';
import { codeReviewRequest, markChoice, markCode, reviewText, type Marked } from '@/lib/path-practice';
import { EXERCISE_LABELS } from '@/lib/path-view';
import type { ExerciseAttempt, PathExercise } from '@/lib/paths';
import { runAi } from '@/services/ai-api';

const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, Menlo, Consolas, monospace' });
const PROJECT_KINDS = new Set(['project', 'mini_project']);

/**
 * One exercise: answer it, run and submit code, get feedback, and take hints one at a time. The
 * solution is shown only when asked for, and attempts after that don't count as solved alone.
 * URL: /paths/[id]/exercise/[exerciseId]
 */
export default function ExerciseScreen() {
  return (
    <CodeSandboxProvider>
      <Exercise />
    </CodeSandboxProvider>
  );
}

function Exercise() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const runner = useCodeRunner();
  const { exerciseId } = useLocalSearchParams<{ id: string; exerciseId: string }>();
  const { run, working, error } = useAiTask();
  const [exercise, setExercise] = useState<PathExercise | null | undefined>(undefined);
  const [attempts, setAttempts] = useState<ExerciseAttempt[]>([]);
  const [answer, setAnswer] = useState('');
  const [choice, setChoice] = useState<number | null>(null);
  const [result, setResult] = useState<(Marked & { kind: 'run' | 'submit'; output?: string }) | null>(null);
  const [lastAttemptId, setLastAttemptId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [startedAt] = useState(() => Date.now());

  const load = useCallback(async () => {
    const found = await getExercise(db, exerciseId);
    setExercise(found);
    if (found) setAttempts(await listExerciseAttempts(db, { exerciseId: found.id }));
    return found;
  }, [db, exerciseId]);

  useEffect(() => {
    let live = true;
    void getExercise(db, exerciseId).then(async (found) => {
      if (!live) return;
      setExercise(found);
      if (!found) return;
      if (found.kind === 'coding') setAnswer((a) => a || found.spec.starterCode || '');
      const list = await listExerciseAttempts(db, { exerciseId: found.id });
      if (live) setAttempts(list);
    });
    return () => {
      live = false;
    };
  }, [db, exerciseId]);

  if (exercise === undefined) return <View className="flex-1 bg-page" />;
  if (exercise === null) return <EmptyState icon="barbell-outline" title="This exercise isn't here" text="It may have been removed." />;

  const ex = exercise;
  const spec = ex.spec;
  const revealed = spec.revealed ?? { hints: 0, solution: false };
  const hints = spec.hints ?? [];
  const isProject = PROJECT_KINDS.has(ex.kind);
  const runnable = ex.kind === 'coding' && runnableLanguage(ex.language) !== null;
  const solvedAlone = attempts.some((a) => a.passed && !a.solutionSeen);
  const seconds = () => Math.round((Date.now() - startedAt) / 1000);

  async function save(marked: Marked, submission: string): Promise<string> {
    const id = await saveExerciseAttempt(db, { exerciseId: ex.id, submission, result: marked.result, score: marked.score, passed: marked.passed, seconds: seconds() });
    setLastAttemptId(id);
    setAttempts(await listExerciseAttempts(db, { exerciseId: ex.id }));
    return id;
  }

  async function submitChoice() {
    if (choice === null) return;
    const marked = markChoice(ex, choice);
    setResult({ ...marked, kind: 'submit' });
    await save(marked, String(choice));
  }

  /** Run: only the visible tests, not recorded. Submit: every test, recorded. */
  async function runCode(submit: boolean) {
    setBusy(true);
    setFeedback(null);
    try {
      const target = submit ? ex : { ...ex, spec: { ...spec, tests: (spec.tests ?? []).filter((t) => t.visible) } };
      const marked = await markCode(target, answer, runner);
      setResult({ ...marked, kind: submit ? 'submit' : 'run' });
      if (submit) await save(marked, answer);
    } finally {
      setBusy(false);
    }
  }

  async function submitWritten() {
    const rubric = spec.rubric ?? [];
    const review = await run('Checking your answer against the rubric…', () =>
      runAi('path_review_answer', { exercise: { kind: ex.kind, title: ex.title, prompt: ex.prompt, rubric }, answer }),
    );
    if (!review) return;
    const text = reviewText(review);
    const marked: Marked = { result: { feedback: text }, score: review.score, passed: review.passed };
    setResult({ ...marked, kind: 'submit' });
    setFeedback(`${rubric.map((r, i) => `${review.met[i] ? '✓' : '✗'} ${r}`).join('\n')}\n\n${text}`);
    await save(marked, answer);
  }

  /** AI feedback on the code, from the run's results; kept with the attempt when it was a submission. */
  async function codeFeedback(marked: Marked, attemptId: string | null) {
    const review = await run('Reading your code…', () => runAi('path_code_review', codeReviewRequest(ex, answer, marked.result, attempts.length || 1)));
    if (!review) return;
    const text = reviewText(review);
    setFeedback(text);
    if (attemptId) await setAttemptFeedback(db, attemptId, text);
  }

  async function nextHint() {
    await recordReveal(db, ex.id, { hint: true });
    await load();
  }

  async function showSolution() {
    const ok = await confirm('Show the solution?', 'Trying it yourself is how it sticks. After you see the solution, solving it won’t count as done on your own.', 'Show it');
    if (!ok) return;
    await recordReveal(db, ex.id, { solution: true });
    await load();
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-page">
      <Stack.Screen options={{ title: ex.title }} />
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        <Card>
          <View className="flex-row flex-wrap gap-1.5">
            <Pill label={EXERCISE_LABELS[ex.kind]} />
            <Pill label={ex.difficulty} />
            {ex.language ? <Pill icon="code-slash-outline" label={ex.language} /> : null}
            {solvedAlone ? <Pill icon="checkmark-circle" label="Solved" /> : null}
          </View>
          <Text className="text-base leading-6 text-ink" selectable>
            {ex.prompt}
          </Text>
          {ex.kind === 'coding' && !runnable ? (
            <Text className="text-sm text-muted">{ex.language ?? 'This language'} can’t be run in the app, so your code gets an AI review (marked “not run”) instead of tests.</Text>
          ) : null}
        </Card>

        {isProject && (spec.rubric?.length || hints.length) ? (
          <Card>
            {spec.rubric?.length ? (
              <>
                <CardTitle>Requirements</CardTitle>
                {spec.rubric.map((r) => (
                  <Text key={r} className="text-sm text-ink">
                    • {r}
                  </Text>
                ))}
              </>
            ) : null}
            {hints.length ? (
              <>
                <CardTitle>Steps</CardTitle>
                {hints.map((h, i) => (
                  <Text key={h} className="text-sm text-ink">
                    {i + 1}. {h}
                  </Text>
                ))}
              </>
            ) : null}
          </Card>
        ) : null}

        {ex.kind === 'mcq' ? (
          <Card>
            {(spec.options ?? []).map((option, i) => {
              const picked = choice === i;
              const done = result?.kind === 'submit';
              const right = done && spec.answer === i;
              return (
                <Pressable
                  key={option}
                  onPress={() => !done && setChoice(i)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: picked }}
                  className={`rounded-xl border px-3 py-3 ${right ? 'border-calm bg-calm-soft' : picked ? (done ? 'border-alert bg-alert/10' : 'border-primary bg-primary-soft') : 'border-line bg-card'}`}
                >
                  <Text className="text-sm text-ink">{option}</Text>
                </Pressable>
              );
            })}
            {result?.kind === 'submit' ? null : <Button label="Check" icon="checkmark" disabled={choice === null} onPress={() => void submitChoice()} />}
          </Card>
        ) : (
          <Card>
            {ex.kind === 'coding' && spec.tests?.some((t) => t.visible) ? (
              <View className="gap-1">
                <Text className="text-xs font-bold uppercase text-muted">Tests you can see</Text>
                {spec.tests
                  .filter((t) => t.visible)
                  .map((t) => (
                    <Text key={t.input} className="text-xs text-ink" style={{ fontFamily: MONO }}>
                      {t.input} → {t.expected}
                    </Text>
                  ))}
                {spec.tests.some((t) => !t.visible) ? <Text className="text-xs text-muted">Plus {spec.tests.filter((t) => !t.visible).length} hidden tests when you submit.</Text> : null}
              </View>
            ) : null}
            <TextInput
              value={answer}
              onChangeText={setAnswer}
              multiline
              autoCapitalize="none"
              autoCorrect={ex.kind !== 'coding'}
              spellCheck={ex.kind !== 'coding'}
              textAlignVertical="top"
              accessibilityLabel={ex.kind === 'coding' ? 'Your code' : 'Your answer'}
              placeholder={ex.kind === 'coding' ? 'Write your code here' : isProject ? 'Describe what you built, how, and paste key parts' : 'Write your answer'}
              placeholderTextColor={colors.faint}
              className="min-h-48 rounded-xl border border-line bg-page p-3 text-sm text-ink"
              style={ex.kind === 'coding' ? { fontFamily: MONO } : undefined}
            />
            {ex.kind === 'coding' && runnable ? (
              <View className="flex-row gap-2">
                <Button label="Run" icon="play-outline" variant="secondary" className="flex-1" disabled={busy || !answer.trim()} onPress={() => void runCode(false)} />
                <Button label="Submit" icon="checkmark-done" className="flex-1" disabled={busy || !answer.trim()} onPress={() => void runCode(true)} />
              </View>
            ) : ex.kind === 'coding' ? (
              <AiInlineGate>
                <Button
                  label="Submit for review"
                  icon="checkmark-done"
                  disabled={!answer.trim() || Boolean(working)}
                  onPress={() => {
                    const marked: Marked = { result: { ran: false }, score: 0, passed: false };
                    setResult({ ...marked, kind: 'submit' });
                    void save(marked, answer).then((attemptId) => codeFeedback(marked, attemptId));
                  }}
                />
              </AiInlineGate>
            ) : (
              <AiInlineGate>
                <Button label="Submit" icon="checkmark-done" disabled={!answer.trim() || Boolean(working)} onPress={() => void submitWritten()} />
              </AiInlineGate>
            )}
            {busy ? <Text className="text-sm text-muted">Running… (Python takes a moment the first time)</Text> : null}
          </Card>
        )}

        {result ? (
          <Card className={result.passed ? 'border-calm' : ''}>
            <View className="flex-row items-center gap-2">
              <Icon name={result.passed ? 'checkmark-circle' : result.result.ran === false && ex.kind === 'coding' ? 'information-circle-outline' : 'close-circle-outline'} size={22} color={result.passed ? colors.calm : colors.alert} />
              <Text className="flex-1 text-base font-bold text-ink">
                {result.result.testsRun
                  ? `${result.result.testsPassed} of ${result.result.testsRun} ${result.kind === 'run' ? 'visible ' : ''}tests passed`
                  : result.passed
                    ? 'Right'
                    : result.result.ran === false && ex.kind === 'coding'
                      ? 'Not run: see the AI review'
                      : 'Not yet'}
              </Text>
            </View>
            {result.kind === 'run' && result.passed ? <Text className="text-sm text-muted">The visible tests pass. Submit to run the hidden ones too.</Text> : null}
            {result.result.error && result.result.ran === false && runnable ? <Text className="text-sm text-alert">{result.result.error}</Text> : null}
            {(result.result.failures ?? []).map((f) => (
              <Text key={f.label} className="text-xs text-ink" style={{ fontFamily: MONO }}>
                ✗ {f.label}
                {f.expected ? `: expected ${f.expected}` : ''}
                {f.got ? `, got ${f.got}` : ''}
              </Text>
            ))}
            {ex.kind === 'mcq' && result.result.feedback ? <Text className="text-sm text-ink">{result.result.feedback}</Text> : null}
            {ex.kind === 'coding' && runnable && !feedback && !working ? (
              <AiInlineGate>
                <Button
                  label="Explain what's wrong"
                  icon="chatbubble-ellipses-outline"
                  variant="secondary"
                  onPress={() => void codeFeedback(result, result.kind === 'submit' ? lastAttemptId : null)}
                />
              </AiInlineGate>
            ) : null}
          </Card>
        ) : null}

        {working ? <AiWorking label={working} /> : null}
        {feedback ? (
          <Card>
            <CardTitle>Feedback</CardTitle>
            <Text className="text-sm leading-5 text-ink" selectable>
              {feedback}
            </Text>
          </Card>
        ) : null}
        {error ? <AiErrorBox message={error} /> : null}

        {!isProject ? (
          <Card>
            <CardTitle>Stuck?</CardTitle>
            {hints.slice(0, revealed.hints).map((h, i) => (
              <Text key={h} className="text-sm text-ink">
                Hint {i + 1}: {h}
              </Text>
            ))}
            {revealed.hints < hints.length ? <Button label={revealed.hints ? 'Another hint' : 'Show a hint'} icon="bulb-outline" variant="secondary" onPress={() => void nextHint()} /> : null}
            {revealed.solution ? (
              <View className="gap-1">
                <Text className="text-xs font-bold uppercase text-muted">Solution</Text>
                <Text className="text-sm text-ink" style={ex.kind === 'coding' ? { fontFamily: MONO } : undefined} selectable>
                  {ex.kind === 'mcq' ? (spec.options?.[spec.answer ?? -1] ?? '') : (spec.solution ?? 'No solution was given for this one.')}
                </Text>
                {spec.explanation ? <Text className="text-sm text-muted">{spec.explanation}</Text> : null}
              </View>
            ) : ex.kind !== 'mcq' && spec.solution ? (
              <Pressable onPress={() => void showSolution()} accessibilityRole="button" className="items-center py-1">
                <Text className="text-sm font-semibold text-primary">Show the solution</Text>
              </Pressable>
            ) : null}
          </Card>
        ) : null}

        {attempts.length > 0 ? (
          <Card>
            <CardTitle>Your attempts</CardTitle>
            {attempts.slice(0, 5).map((a) => (
              <Text key={a.id} className="text-sm text-ink">
                {a.passed ? '✓' : '✗'} {new Date(a.createdAt).toLocaleDateString()} · {Math.round(a.score * 100)}%
                {a.solutionSeen ? ' · after seeing the solution' : a.hintsUsed ? ` · ${a.hintsUsed} hint${a.hintsUsed > 1 ? 's' : ''}` : ''}
              </Text>
            ))}
          </Card>
        ) : null}
        <AiUsageLine />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

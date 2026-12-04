import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { QuestionWithAnswer } from '@/components/quiz/question-card';
import { Button, EmptyState, Icon, IconButton, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import { getQuiz, listAttempts, saveAttempt, type Quiz } from '@/data/quizzes';
import { useStudyTime } from '@/hooks/use-study-time';
import { quizXp } from '@/lib/achievements';
import {
  isAutoMarked,
  markAnswer,
  questionsToRetry,
  rightAnswer,
  scoreOf,
  typeLabel,
  type AttemptMode,
  type Mark,
  type QuizQuestion,
  type QuizResponse,
} from '@/lib/quiz';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

/**
 * Taking a quiz, one question at a time: answer, check (with the explanation), next. At the end,
 * the score and the questions to go over, saved as an attempt.
 * URL: /quiz-play?quizId=…[&mode=wrong] (wrong = only the questions not yet answered right)
 */
export default function QuizPlayScreen() {
  const db = useSQLiteContext();
  const { quizId, mode: modeParam } = useLocalSearchParams<{ quizId: string; mode?: string }>();
  const mode: AttemptMode = modeParam === 'wrong' ? 'wrong' : 'all';
  const [state, setState] = useState<{ quiz: Quiz; questions: QuizQuestion[] } | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void (async () => {
      const quiz = await getQuiz(db, quizId);
      if (!quiz) return null;
      const questions = mode === 'wrong' ? questionsToRetry(quiz.questions, await listAttempts(db, quiz.id)) : quiz.questions;
      return { quiz, questions };
    })().then((found) => {
      if (live) setState(found);
    });
    return () => {
      live = false;
    };
  }, [db, quizId, mode]);

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: state?.quiz.title ?? 'Quiz' }} />
      {state === undefined ? null : state === null ? (
        <EmptyState icon="help-circle-outline" title="Quiz not found" text="It may have been deleted." />
      ) : state.questions.length === 0 ? (
        <EmptyState icon="checkmark-done-outline" title="Nothing to retry" text="You've answered every question right. Well done!" />
      ) : (
        <Play quiz={state.quiz} questions={state.questions} mode={mode} />
      )}
    </View>
  );
}

function Play({ quiz, questions, mode }: { quiz: Quiz; questions: QuizQuestion[]; mode: AttemptMode }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const [startedAt] = useState(() => new Date().toISOString());
  const [index, setIndex] = useState(0);
  const [responses, setResponses] = useState<QuizResponse[]>([]);
  // The current question: what is picked or written, and whether it has been checked.
  const [given, setGiven] = useState<number | boolean | string | null>(null);
  const [checked, setChecked] = useState<Mark | null>(null);
  const [revealed, setRevealed] = useState(false); // written answers: model answer shown
  const [finished, setFinished] = useState(false);
  // Time on the quiz counts as study, and towards its learning-path topic when it has one.
  const source = quiz.source;
  useStudyTime(db, finished ? null : source?.kind === 'path_topic' ? { kind: 'quiz', pathId: source.pathId, nodeId: source.nodeId } : { kind: 'quiz' });

  const question = questions[index];
  const written = question.type === 'short_answer' || question.type === 'long_answer' || question.type === 'conceptual' ? question : null;
  const last = index === questions.length - 1;

  function record(mark: Mark) {
    setResponses((list) => [...list, { questionId: question.id, given, mark }]);
    setChecked(mark);
  }

  function check() {
    if (isAutoMarked(question)) record(markAnswer(question, given));
    else setRevealed(true);
  }

  async function next() {
    if (last) {
      const all = responses;
      const { score, total } = scoreOf(all);
      await saveAttempt(db, { quizId: quiz.id, mode, responses: all, score, total, startedAt });
      setFinished(true);
      return;
    }
    setIndex(index + 1);
    setGiven(null);
    setChecked(null);
    setRevealed(false);
  }

  if (finished) return <Results quiz={quiz} questions={questions} responses={responses} />;

  const canCheck = given !== null && !(typeof given === 'string' && !given.trim());

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-4 p-4" keyboardShouldPersistTaps="handled">
        <View className="flex-row items-center gap-3">
          <Text className="text-sm font-semibold text-muted">
            {mode === 'wrong' ? 'Retry · ' : ''}Question {index + 1} of {questions.length}
          </Text>
          <View className="h-2 flex-1 overflow-hidden rounded-full bg-line">
            <View className="h-2 rounded-full bg-primary" style={{ width: `${((index + (checked ? 1 : 0)) / questions.length) * 100}%` }} />
          </View>
        </View>

        <View className="gap-1">
          <Text className="text-xs font-bold uppercase text-muted">{typeLabel(question.type)}</Text>
          <Text className="text-xl font-bold leading-7 text-ink">{question.question}</Text>
        </View>

        {question.type === 'mcq' ? (
          <View className="gap-2">
            {question.options.map((option, i) => (
              <Choice
                key={i}
                label={option}
                picked={given === i}
                state={checked ? (i === question.answer ? 'right' : given === i ? 'wrong' : 'none') : 'none'}
                disabled={checked !== null}
                onPress={() => setGiven(i)}
              />
            ))}
          </View>
        ) : question.type === 'true_false' ? (
          <View className="flex-row gap-2">
            {[true, false].map((value) => (
              <View key={String(value)} className="flex-1">
                <Choice
                  label={value ? 'True' : 'False'}
                  picked={given === value}
                  state={checked ? (value === question.answer ? 'right' : given === value ? 'wrong' : 'none') : 'none'}
                  disabled={checked !== null}
                  onPress={() => setGiven(value)}
                />
              </View>
            ))}
          </View>
        ) : (
          <TextInput
            value={typeof given === 'string' ? given : ''}
            onChangeText={setGiven}
            editable={checked === null && !revealed}
            placeholder={question.type === 'fill_blank' ? 'The missing word' : 'Write your answer (optional), then show the model answer'}
            placeholderTextColor={colors.faint}
            accessibilityLabel="Your answer"
            multiline={question.type !== 'fill_blank'}
            autoCapitalize="none"
            textAlignVertical="top"
            style={NO_WEB_FOCUS_RING}
            className={`rounded-2xl border border-line bg-card px-3 py-2.5 text-base text-ink ${question.type === 'fill_blank' ? '' : 'min-h-28'}`}
          />
        )}

        {/* After checking: right or wrong, the answer and why. */}
        {checked && isAutoMarked(question) ? (
          <View className={`gap-2 rounded-2xl p-4 ${checked === 'correct' ? 'bg-calm-soft' : 'bg-alert/10'}`}>
            <View className="flex-row items-center gap-2">
              <Icon name={checked === 'correct' ? 'checkmark-circle' : 'close-circle'} size={22} color={checked === 'correct' ? colors.calm : colors.alert} />
              <Text className="text-base font-bold text-ink">{checked === 'correct' ? 'Correct' : `Not quite. The answer is: ${rightAnswer(question)}`}</Text>
            </View>
            {question.explanation ? <Text className="text-sm leading-5 text-ink">{question.explanation}</Text> : null}
          </View>
        ) : null}

        {revealed && written ? (
          <View className="gap-2 rounded-2xl bg-calm-soft p-4">
            <Text className="text-xs font-bold uppercase text-calm">Model answer</Text>
            <RichText text={written.answer} size="sm" />
            {written.keyPoints.length ? (
              <View className="gap-0.5">
                <Text className="pt-1 text-xs font-bold uppercase text-calm">A good answer mentions</Text>
                {written.keyPoints.map((point, i) => (
                  <Text key={i} className="text-sm leading-5 text-ink">
                    • {point}
                  </Text>
                ))}
              </View>
            ) : null}
            {written.explanation ? <Text className="text-sm leading-5 text-muted">{written.explanation}</Text> : null}
            {checked ? (
              <Text className="text-sm font-semibold text-ink">
                You marked it: {checked === 'correct' ? 'got it' : checked === 'partial' ? 'partly right' : 'missed it'}
              </Text>
            ) : (
              <View className="gap-2 pt-1">
                <Text className="text-sm font-semibold text-ink">How did you do?</Text>
                <View className="flex-row gap-2">
                  <MarkButton label="Got it" icon="checkmark" onPress={() => record('correct')} />
                  <MarkButton label="Partly" icon="remove" onPress={() => record('partial')} />
                  <MarkButton label="Missed it" icon="close" onPress={() => record('wrong')} />
                </View>
              </View>
            )}
          </View>
        ) : null}
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl flex-row items-center gap-2 self-center">
          <IconButton icon="close" label="Stop the quiz" onPress={() => router.back()} />
          <View className="flex-1">
            {checked ? (
              <Button label={last ? 'See results' : 'Next question'} icon={last ? 'flag-outline' : 'arrow-forward'} variant="cta" onPress={() => void next()} />
            ) : isAutoMarked(question) ? (
              <Button label="Check" icon="checkmark" variant="cta" disabled={!canCheck} onPress={check} />
            ) : revealed ? (
              <Text className="text-center text-sm text-muted">Mark your answer to go on</Text>
            ) : (
              <Button label="Show model answer" icon="eye-outline" variant="cta" onPress={check} />
            )}
          </View>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

function Choice({
  label,
  picked,
  state,
  disabled,
  onPress,
}: {
  label: string;
  picked: boolean;
  state: 'right' | 'wrong' | 'none';
  disabled: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const look =
    state === 'right'
      ? 'border-calm bg-calm-soft'
      : state === 'wrong'
        ? 'border-alert bg-alert/10'
        : picked
          ? 'border-primary bg-primary-soft'
          : 'border-line bg-card active:bg-surface';
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="radio"
      accessibilityState={{ checked: picked, disabled }}
      accessibilityLabel={label}
      className={`flex-row items-center gap-3 rounded-2xl border-2 px-4 py-3 ${look}`}
    >
      <Icon
        name={state === 'right' ? 'checkmark-circle' : state === 'wrong' ? 'close-circle' : picked ? 'radio-button-on' : 'radio-button-off'}
        size={20}
        color={state === 'right' ? colors.calm : state === 'wrong' ? colors.alert : picked ? colors.primary : colors.faint}
      />
      <Text className="flex-1 text-base leading-6 text-ink">{label}</Text>
    </Pressable>
  );
}

function MarkButton({ label, icon, onPress }: { label: string; icon: 'checkmark' | 'remove' | 'close'; onPress: () => void }) {
  return (
    <View className="flex-1">
      <Button label={label} icon={icon} variant="secondary" onPress={onPress} />
    </View>
  );
}

/** The score, and the questions not answered right, with their answers. */
function Results({ quiz, questions, responses }: { quiz: Quiz; questions: QuizQuestion[]; responses: QuizResponse[] }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { score, total, percent } = scoreOf(responses);
  const missed = responses
    .map((r) => ({ response: r, question: questions.find((q) => q.id === r.questionId) }))
    .filter((m): m is { response: QuizResponse; question: QuizQuestion } => m.question !== undefined && m.response.mark !== 'correct');

  const givenText = (q: QuizQuestion, r: QuizResponse) => {
    if (r.given === null) return '';
    if (q.type === 'mcq' && typeof r.given === 'number') return q.options[r.given] ?? '';
    if (q.type === 'true_false') return r.given ? 'True' : 'False';
    return String(r.given);
  };

  return (
    <View className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-4 p-4">
        <View className="items-center gap-1 rounded-3xl border border-line bg-card p-6" testID="quiz-score">
          <Icon name={percent >= 80 ? 'trophy-outline' : percent >= 50 ? 'thumbs-up-outline' : 'barbell-outline'} size={36} color={colors.primary} />
          <Text className="text-4xl font-extrabold text-ink">{percent}%</Text>
          <Text className="text-base text-muted">
            {score} of {total} right
          </Text>
          <Text className="pt-1 text-center text-sm text-muted">
            {percent >= 80 ? 'Great work.' : percent >= 50 ? 'Good progress. Go over the ones you missed.' : 'Keep going: retry the ones you missed.'}
          </Text>
          <Text className="pt-1 text-sm font-bold text-calm">+{quizXp(percent)} XP · your best score on each quiz counts once a day</Text>
        </View>
        {missed.length > 0 ? (
          <>
            <Text className="px-1 text-lg font-extrabold text-ink">To go over ({missed.length})</Text>
            {missed.map(({ question, response }) => (
              <QuestionWithAnswer key={question.id} question={question} index={questions.indexOf(question)} given={givenText(question, response)} />
            ))}
          </>
        ) : null}
      </ScrollView>
      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl gap-2 self-center">
          {missed.length > 0 ? (
            <Button
              label={`Retry the ${missed.length} I missed`}
              icon="refresh"
              variant="cta"
              onPress={() => router.replace({ pathname: '/quiz-play', params: { quizId: quiz.id, mode: 'wrong' } })}
            />
          ) : null}
          <Button
            label="Done"
            icon="checkmark"
            variant={missed.length > 0 ? 'secondary' : 'cta'}
            onPress={() => router.replace({ pathname: '/quiz/[id]', params: { id: quiz.id } })}
          />
        </View>
      </View>
    </View>
  );
}

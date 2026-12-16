import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AnswerQuestion, canCheck, type Given } from '@/components/quiz/answer-question';
import { QuestionWithAnswer } from '@/components/quiz/question-card';
import { Button, EmptyState, Icon, IconButton, useColors } from '@/components/ui';
import { getQuiz, listAttempts, saveAttempt, type Quiz } from '@/data/quizzes';
import { useStudyTime } from '@/hooks/use-study-time';
import { quizXp } from '@/lib/achievements';
import { isAutoMarked, markAnswer, questionsToRetry, scoreOf, type AttemptMode, type Mark, type QuizQuestion, type QuizResponse } from '@/lib/quiz';
import { shuffleChoices } from '@/lib/tab-quiz';
import { useAdBreakOnLeave } from '@/hooks/use-ad-break';

/**
 * Taking a quiz, one question at a time: answer, check (with the explanation), next. At the end,
 * the score and the questions to go over, saved as an attempt.
 * URL: /quiz-play?quizId=…[&mode=wrong] (wrong = only the questions not yet answered right)
 */
export default function QuizPlayScreen() {
  // Leaving is a break: a break ad may show then (Free), never while studying.
  useAdBreakOnLeave();
  const db = useSQLiteContext();
  const { quizId, mode: modeParam } = useLocalSearchParams<{ quizId: string; mode?: string }>();
  const mode: AttemptMode = modeParam === 'wrong' ? 'wrong' : 'all';
  const [state, setState] = useState<{ quiz: Quiz; questions: QuizQuestion[] } | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void (async () => {
      const quiz = await getQuiz(db, quizId);
      if (!quiz) return null;
      const chosen = mode === 'wrong' ? questionsToRetry(quiz.questions, await listAttempts(db, quiz.id)) : quiz.questions;
      // A student's own multiple choice may have the right option first: mixed up each time.
      const questions = quiz.source?.kind === 'tab' ? chosen.map((q) => shuffleChoices(q)) : chosen;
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
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const [startedAt] = useState(() => new Date().toISOString());
  const [index, setIndex] = useState(0);
  const [responses, setResponses] = useState<QuizResponse[]>([]);
  // The current question: what is picked or written, and whether it has been checked.
  const [given, setGiven] = useState<Given>(null);
  const [checked, setChecked] = useState<Mark | null>(null);
  const [revealed, setRevealed] = useState(false); // written answers: model answer shown
  const [finished, setFinished] = useState(false);
  // Time on the quiz counts as study, and towards its learning-path topic when it has one.
  const source = quiz.source;
  useStudyTime(db, finished ? null : source?.kind === 'path_topic' ? { kind: 'quiz', pathId: source.pathId, nodeId: source.nodeId } : { kind: 'quiz' });

  const question = questions[index];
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

        <AnswerQuestion
          question={question}
          given={given}
          onGive={setGiven}
          checked={checked}
          revealed={revealed}
          onMark={record}
          onSubmit={() => {
            if (!checked && canCheck(given)) check();
          }}
        />
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl flex-row items-center gap-2 self-center">
          <IconButton icon="close" label="Stop the quiz" onPress={() => router.back()} />
          <View className="flex-1">
            {checked ? (
              <Button label={last ? 'See results' : 'Next question'} icon={last ? 'flag-outline' : 'arrow-forward'} variant="cta" onPress={() => void next()} />
            ) : isAutoMarked(question) ? (
              <Button label="Check" icon="checkmark" variant="cta" disabled={!canCheck(given)} onPress={check} />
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

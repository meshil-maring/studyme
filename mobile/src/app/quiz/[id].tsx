import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MathText } from '@/components/ui/math-text';
import { Button, EmptyState, Icon, IconButton, useColors } from '@/components/ui';
import { deleteQuiz, getQuiz, hideTabQuiz, listAttempts, type Quiz } from '@/data/quizzes';
import { confirm } from '@/lib/confirm';
import { syncedAgo } from '@/lib/dates';
import { DIFFICULTIES, percentOf, questionsToRetry, troubleQuestions, type QuizAttempt } from '@/lib/quiz';

/** One quiz: start it, retry the questions not yet right, past scores, and the hardest questions. URL: /quiz/<id> */
export default function QuizScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [quiz, setQuiz] = useState<Quiz | null | undefined>(undefined);
  const [attempts, setAttempts] = useState<QuizAttempt[]>([]);

  useFocusEffect(
    useCallback(() => {
      let live = true;
      void Promise.all([getQuiz(db, id), listAttempts(db, id)]).then(([q, a]) => {
        if (!live) return;
        setQuiz(q);
        setAttempts(a);
      });
      return () => {
        live = false;
      };
    }, [db, id]),
  );

  if (quiz === undefined) return <View className="flex-1 bg-page" />;
  if (quiz === null) {
    return (
      <View className="flex-1 bg-page">
        <EmptyState icon="help-circle-outline" title="Quiz not found" text="It may have been deleted." />
      </View>
    );
  }
  const current = quiz;
  const retry = questionsToRetry(quiz.questions, attempts);
  const trouble = troubleQuestions(quiz.questions, attempts);
  const full = attempts.filter((a) => a.mode === 'all');
  const best = full.length ? Math.max(...full.map(percentOf)) : null;

  // A note's Quiz tab is the student's own: it can only be taken out of Quizzes here.
  const fromTab = current.source?.kind === 'tab' ? current.source : null;

  async function remove() {
    if (fromTab) {
      const ok = await confirm(
        'Take out of Quizzes?',
        `The questions stay in the Quiz tab of “${fromTab.title}”, with your scores. Turn Quizzes back on there to bring it back.`,
        'Take out',
        'default',
      );
      if (!ok) return;
      await hideTabQuiz(db, current.id);
      router.back();
      return;
    }
    if (!(await confirm('Delete this quiz?', `“${current.title}” and its scores will be deleted from all your devices.`))) return;
    await deleteQuiz(db, current.id);
    router.back();
  }

  function openSource() {
    const source = current.source;
    if (source?.kind === 'tab') router.push({ pathname: '/note/[id]', params: { id: source.noteId, tab: source.tabId } });
    else if (source?.kind === 'note') router.push({ pathname: '/note/[id]', params: { id: source.id } });
    else if (source?.kind === 'folder') router.push({ pathname: '/folder/[id]', params: { id: source.id } });
    else if (source?.kind === 'path_topic' && source.noteId) router.push({ pathname: '/note/[id]', params: { id: source.noteId } });
  }

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen
        options={{
          title: quiz.title,
          headerRight: () => (
            <IconButton
              icon="alarm-outline"
              label="Remind me to take this quiz"
              onPress={() => router.push({ pathname: '/calendar/reminder', params: { linkKind: 'quiz', linkId: quiz.id, linkTitle: quiz.title } })}
            />
          ),
        }}
      />
      <ScrollView contentContainerClassName="w-full max-w-2xl self-center gap-4 p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <View className="gap-3 rounded-3xl border border-line bg-card p-4">
          <Text className="text-xl font-extrabold text-ink">{quiz.title}</Text>
          <Text className="text-sm text-muted">
            {quiz.questions.length} questions ·{' '}
            {fromTab ? (quiz.createdBy ? `Written with ${quiz.createdBy}` : 'Your own questions') : DIFFICULTIES.find((d) => d.value === quiz.difficulty)?.label}
            {best !== null ? ` · Best ${best}%` : ''}
          </Text>
          {quiz.source &&
          (quiz.source.kind === 'note' || quiz.source.kind === 'folder' || quiz.source.kind === 'tab' || (quiz.source.kind === 'path_topic' && quiz.source.noteId)) ? (
            <Pressable onPress={openSource} accessibilityRole="link" className="flex-row items-center gap-1.5 self-start">
              <Icon name={quiz.source.kind === 'folder' ? 'folder-outline' : 'document-text-outline'} size={16} color={colors.primary} />
              <Text className="text-sm font-semibold text-primary">From {quiz.source.title}</Text>
            </Pressable>
          ) : quiz.source ? (
            <Text className="text-sm text-muted">From {quiz.source.title}</Text>
          ) : null}
          <Button label={attempts.length ? 'Take it again' : 'Start quiz'} icon="play" variant="cta" onPress={() => router.push({ pathname: '/quiz-play', params: { quizId: quiz.id } })} />
          {retry.length > 0 ? (
            <Button
              label={`Retry ${retry.length} not yet right`}
              icon="refresh"
              variant="secondary"
              onPress={() => router.push({ pathname: '/quiz-play', params: { quizId: quiz.id, mode: 'wrong' } })}
            />
          ) : null}
        </View>

        {trouble.length > 0 ? (
          <View className="gap-2">
            <Text className="px-1 text-lg font-extrabold text-ink">Needs work</Text>
            <View className="overflow-hidden rounded-2xl bg-card">
              {trouble.map(({ question, wrong, asked }, i) => (
                <View key={question.id} className={`gap-0.5 px-4 py-3 ${i > 0 ? 'border-t border-line' : ''}`}>
                  <MathText className="text-sm text-ink" numberOfLines={2}>
                    {question.question}
                  </MathText>
                  <Text className="text-xs text-muted">
                    Missed {wrong} of {asked} {asked === 1 ? 'time' : 'times'}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        <View className="gap-2">
          <Text className="px-1 text-lg font-extrabold text-ink">Your scores</Text>
          {attempts.length === 0 ? (
            <Text className="px-1 text-sm text-muted">No attempts yet.</Text>
          ) : (
            <View className="overflow-hidden rounded-2xl bg-card">
              {attempts.map((attempt, i) => (
                <View key={attempt.id} className={`flex-row items-center gap-3 px-4 py-3 ${i > 0 ? 'border-t border-line' : ''}`}>
                  <Text className="w-14 text-lg font-extrabold text-ink">{percentOf(attempt)}%</Text>
                  <View className="flex-1">
                    <Text className="text-sm text-ink">
                      {attempt.score} of {attempt.total} right{attempt.mode === 'wrong' ? ' · retry of missed questions' : ''}
                    </Text>
                    <Text className="text-xs text-muted">{syncedAgo(attempt.finishedAt)}</Text>
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>

        {fromTab ? (
          <Button
            label="Edit the questions"
            icon="create-outline"
            variant="secondary"
            onPress={() => router.push({ pathname: '/note-tab', params: { noteId: fromTab.noteId, tabId: fromTab.tabId } })}
          />
        ) : null}
        <Button
          label={fromTab ? 'Take out of Quizzes' : 'Delete quiz'}
          icon={fromTab ? 'eye-off-outline' : 'trash-outline'}
          variant="secondary"
          onPress={() => void remove()}
        />
      </ScrollView>
    </View>
  );
}

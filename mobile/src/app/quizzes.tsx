import { router, Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, EmptyState, Icon, useColors } from '@/components/ui';
import { listQuizzes, type QuizSummary } from '@/data/quizzes';

/** The student's quizzes with their scores, and a way to make one. URL: /quizzes */
export default function QuizzesScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const [quizzes, setQuizzes] = useState<QuizSummary[] | null>(null);

  useFocusEffect(
    useCallback(() => {
      void listQuizzes(db).then(setQuizzes);
    }, [db]),
  );

  const make = () => router.push('/quiz-new');

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Quizzes' }} />
      {quizzes === null ? null : quizzes.length === 0 ? (
        <EmptyState
          icon="help-circle-outline"
          title="Test yourself with a quiz"
          text="AI makes questions from your notes: multiple choice, true or false, fill in the blanks and written answers, with explanations. Questions you write in a note's Quiz tab show here too."
          action={<Button label="Make a quiz" icon="sparkles" onPress={make} />}
        />
      ) : (
        <ScrollView contentContainerClassName="w-full max-w-3xl gap-3 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
          <Button label="Make a quiz" icon="sparkles" onPress={make} />
          <View className="overflow-hidden rounded-2xl bg-card">
            {quizzes.map((quiz, i) => (
              <Pressable
                key={quiz.id}
                onPress={() => router.push({ pathname: '/quiz/[id]', params: { id: quiz.id } })}
                accessibilityRole="button"
                className={`flex-row items-center gap-3 px-4 py-3 active:bg-surface ${i > 0 ? 'border-t border-line' : ''}`}
              >
                <Icon name={quiz.source?.kind === 'tab' ? 'checkbox-outline' : 'help-circle-outline'} size={22} color={colors.primary} />
                <View className="flex-1">
                  <Text className="text-base font-semibold text-ink" numberOfLines={1}>
                    {quiz.title}
                  </Text>
                  <Text className="text-xs text-muted">
                    {quiz.questions.length} questions
                    {quiz.source?.kind === 'tab' ? ' · from a Quiz tab' : ''}
                    {quiz.attempts === 0 ? ' · not taken yet' : ` · last ${quiz.last ?? '–'}% · best ${quiz.best ?? '–'}%`}
                  </Text>
                </View>
                <Icon name="chevron-forward" size={18} color={colors.muted} />
              </Pressable>
            ))}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

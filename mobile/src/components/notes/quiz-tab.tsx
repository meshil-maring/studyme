// A note's Quiz tab (lib/tab-quiz.ts) as a page to answer: each question right there, checked as
// soon as it is answered, with a running score; and where else its questions show (Quizzes,
// Memories).
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { AnswerQuestion, canCheck, isWritten, type Given } from '@/components/quiz/answer-question';
import { Icon, plural, useColors, type IconName } from '@/components/ui';
import { isAutoMarked, markAnswer, tabQuizId, type Mark, type QuizQuestion } from '@/lib/quiz';
import type { NoteTab } from '@/lib/note-tabs';
import { parseTabQuiz, shuffleChoices } from '@/lib/tab-quiz';

type Answering = { given: Given; checked: Mark | null; revealed: boolean };
const FRESH: Answering = { given: null, checked: null, revealed: false };

export function QuizTabPage({ tab, onAddQuestion }: { tab: NoteTab; onAddQuestion: () => void }) {
  const colors = useColors();
  const quiz = useMemo(() => parseTabQuiz(tab.body), [tab.body]);
  // Options in another order than written (the right one may have been written first); kept while the page is open.
  const questions = useMemo(() => quiz.questions.map((q) => shuffleChoices(q)), [quiz]);
  const [answers, setAnswers] = useState<Record<string, Answering>>({});
  const stateOf = (q: QuizQuestion) => answers[q.id] ?? FRESH;
  const change = (q: QuizQuestion, next: Partial<Answering>) => setAnswers((all) => ({ ...all, [q.id]: { ...stateOf(q), ...next } }));

  const marked = questions.filter((q) => stateOf(q).checked !== null);
  const right = marked.reduce((sum, q) => sum + (stateOf(q).checked === 'correct' ? 1 : stateOf(q).checked === 'partial' ? 0.5 : 0), 0);

  function give(q: QuizQuestion, given: Given) {
    // Picking an option or True / False checks it at once; typed answers wait for Check.
    if (q.type === 'mcq' || q.type === 'true_false') change(q, { given, checked: markAnswer(q, given) });
    else change(q, { given });
  }

  function check(q: QuizQuestion) {
    const now = stateOf(q);
    if (now.checked || !canCheck(now.given)) return;
    change(q, { checked: markAnswer(q, now.given) });
  }

  return (
    <View className="gap-4">
      <View className="flex-row flex-wrap items-center gap-2">
        {quiz.inQuizzes && questions.length > 0 ? (
          <Chip
            icon="play"
            label="Take as a quiz"
            tone="cta"
            onPress={() => router.push({ pathname: '/quiz-play', params: { quizId: tabQuizId(tab.id) } })}
          />
        ) : null}
        {quiz.inMemories && questions.length > 0 ? <Chip icon="repeat-outline" label="In Memories" onPress={() => router.push('/memories')} /> : null}
        {marked.length > 0 ? <Chip icon="refresh" label="Start again" onPress={() => setAnswers({})} /> : null}
      </View>
      {!quiz.inQuizzes && !quiz.inMemories && questions.length > 0 ? (
        <Text className="-mt-2 text-xs text-muted">Not shown in Quizzes or Memories. Tap Edit to turn them on.</Text>
      ) : null}

      {questions.length === 0 ? (
        <Text className="text-base text-muted">
          No questions yet. Tap Edit to write some, or select words in the note and tap Make question.
        </Text>
      ) : (
        <Text className="text-sm font-semibold text-muted" accessibilityLiveRegion="polite">
          {marked.length === 0
            ? `${plural(questions.length, 'question')}: answer each one to check it.`
            : `${right} of ${marked.length} right · ${questions.length - marked.length} to go`}
        </Text>
      )}

      {questions.map((q, i) => {
        const now = stateOf(q);
        return (
          <View key={q.id} className="gap-3 rounded-2xl border border-line bg-card p-4" testID="quiz-tab-question">
            <Text className="text-sm font-extrabold text-primary">Q{i + 1}</Text>
            <AnswerQuestion
              question={q}
              given={now.given}
              onGive={(given) => give(q, given)}
              checked={now.checked}
              revealed={now.revealed}
              onMark={(mark) => change(q, { checked: mark })}
              onSubmit={() => check(q)}
              size="sm"
            />
            {now.checked || now.revealed ? (
              <Pressable onPress={() => change(q, FRESH)} accessibilityRole="button" className="flex-row items-center gap-1.5 self-start py-1">
                <Icon name="refresh" size={15} color={colors.primary} />
                <Text className="text-sm font-semibold text-primary">Try again</Text>
              </Pressable>
            ) : isWritten(q) ? (
              <Pressable
                onPress={() => change(q, { revealed: true })}
                accessibilityRole="button"
                className="flex-row items-center justify-center gap-2 rounded-xl border border-dashed border-line py-2.5 active:bg-primary-soft"
              >
                <Icon name="eye-outline" size={16} color={colors.muted} />
                <Text className="text-sm font-semibold text-muted">Show the answer</Text>
              </Pressable>
            ) : isAutoMarked(q) && q.type === 'fill_blank' ? (
              <Pressable
                onPress={() => check(q)}
                disabled={!canCheck(now.given)}
                accessibilityRole="button"
                accessibilityState={{ disabled: !canCheck(now.given) }}
                className={`flex-row items-center justify-center gap-2 rounded-xl py-2.5 ${canCheck(now.given) ? 'bg-cta active:bg-cta-dark' : 'bg-line'}`}
              >
                <Icon name="checkmark" size={16} color={canCheck(now.given) ? colors.white : colors.faint} />
                <Text className={`text-sm font-semibold ${canCheck(now.given) ? 'text-white' : 'text-muted'}`}>Check</Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}

      <Pressable
        onPress={onAddQuestion}
        accessibilityRole="button"
        className="flex-row items-center justify-center gap-2 rounded-2xl border border-dashed border-primary py-3 active:bg-primary-soft"
      >
        <Icon name="add" size={20} color={colors.primary} />
        <Text className="text-base font-semibold text-primary">Add a question</Text>
      </Pressable>
    </View>
  );
}

function Chip({ icon, label, onPress, tone }: { icon: IconName; label: string; onPress: () => void; tone?: 'cta' }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      className={`flex-row items-center gap-1.5 rounded-full px-3 py-2 ${tone === 'cta' ? 'bg-cta active:bg-cta-dark' : 'bg-card active:bg-primary-soft'}`}
    >
      <Icon name={icon} size={16} color={tone === 'cta' ? colors.white : colors.primary} />
      <Text className={`text-sm font-semibold ${tone === 'cta' ? 'text-white' : 'text-primary'}`}>{label}</Text>
    </Pressable>
  );
}

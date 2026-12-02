import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

import type { Tip } from '@/lib/insights';

function open(action: NonNullable<Tip['action']>) {
  if (action.to === 'deck') router.push({ pathname: '/deck/[id]', params: { id: action.deckId } });
  else if (action.to === 'quiz') {
    if (action.retry) router.push({ pathname: '/quiz-play', params: { quizId: action.quizId, mode: 'wrong' } });
    else router.push({ pathname: '/quiz/[id]', params: { id: action.quizId } });
  }
  else if (action.to === 'due') router.push({ pathname: '/revise', params: { due: '1' } });
  else router.navigate('/flashcards');
}

/** Tips worked out on the device (lib/insights.ts), each with its button if it has one. */
export function TipList({ tips }: { tips: Tip[] }) {
  return (
    <>
      {tips.map((tip) => (
        <View key={tip.id} className="gap-1">
          <Text className="text-sm font-semibold text-ink">{tip.title}</Text>
          <Text className="text-xs text-muted">{tip.detail}</Text>
          {tip.action ? (
            <Pressable
              onPress={() => open(tip.action!)}
              accessibilityRole="button"
              hitSlop={6}
              className="mt-1 self-start rounded-full bg-primary px-4 py-1.5"
            >
              <Text className="text-sm font-semibold text-white">{tip.action.label}</Text>
            </Pressable>
          ) : null}
        </View>
      ))}
    </>
  );
}

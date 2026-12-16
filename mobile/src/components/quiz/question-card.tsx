import { Text, View } from 'react-native';

import { Icon, IconButton, useColors } from '@/components/ui';
import { InlineMath, MathText, mathLineClass } from '@/components/ui/math-text';
import { RichText } from '@/components/ui/rich-text';
import { typeLabel, type QuizQuestion } from '@/lib/quiz';

/**
 * A question with its right answer and explanation: for checking a new quiz before it is saved
 * (with a remove button), and for going over mistakes after an attempt.
 */
export function QuestionWithAnswer({
  question,
  index,
  onRemove,
  given,
}: {
  question: QuizQuestion;
  index: number;
  onRemove?: () => void;
  /** What the student answered, shown above the right answer. */
  given?: string;
}) {
  const colors = useColors();
  return (
    <View className="gap-2 rounded-2xl border border-line bg-card p-4" testID="quiz-question">
      <View className="flex-row items-start gap-2">
        <View className="flex-1 gap-1">
          <Text className="text-xs font-bold uppercase text-muted">
            {index + 1}. {typeLabel(question.type)}
          </Text>
          <MathText className="text-base font-semibold leading-6 text-ink">{question.question}</MathText>
        </View>
        {onRemove ? <IconButton icon="trash-outline" label={`Remove question ${index + 1}`} onPress={onRemove} /> : null}
      </View>

      {question.type === 'mcq' ? (
        <View className="gap-1">
          {question.options.map((option, i) => (
            <View key={i} className="flex-row items-start gap-2">
              <Icon
                name={i === question.answer ? 'checkmark-circle' : 'ellipse-outline'}
                size={18}
                color={i === question.answer ? colors.calm : colors.faint}
              />
              <MathText className={`flex-1 text-sm leading-5 ${i === question.answer ? 'font-semibold text-ink' : 'text-muted'}`}>{option}</MathText>
            </View>
          ))}
        </View>
      ) : null}

      {given !== undefined ? (
        <Text className={mathLineClass('text-sm leading-5 text-alert', given ?? '')}>
          <Text className="font-semibold">Your answer: </Text>
          {given ? <InlineMath text={given} className="text-sm text-alert" /> : '(no answer)'}
        </Text>
      ) : null}

      {question.type !== 'mcq' ? (
        <View className="gap-1 rounded-xl bg-calm-soft p-3">
          <Text className="text-xs font-bold uppercase text-calm">
            {question.type === 'true_false' || question.type === 'fill_blank' ? 'Answer' : 'Model answer'}
          </Text>
          {question.type === 'true_false' ? (
            <Text className="text-sm font-semibold text-ink">{question.answer ? 'True' : 'False'}</Text>
          ) : question.type === 'fill_blank' ? (
            <Text className={mathLineClass('text-sm font-semibold text-ink', question.answer)}>
              <InlineMath text={question.answer} className="text-sm font-semibold text-ink" />
              {question.accept.length ? <Text className="font-normal text-muted">{` (also: ${question.accept.join(', ')})`}</Text> : null}
            </Text>
          ) : (
            <RichText text={question.answer} size="sm" plainMath />
          )}
          {'keyPoints' in question && question.keyPoints.length ? (
            <View className="gap-0.5 pt-1">
              {question.keyPoints.map((point, i) => (
                <MathText key={i} className="text-sm leading-5 text-ink">
                  {`• ${point}`}
                </MathText>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {question.explanation ? <MathText className="text-sm leading-5 text-muted">{question.explanation}</MathText> : null}
    </View>
  );
}

import { Pressable, Text, TextInput, View, type TextStyle } from 'react-native';

import { Button, Icon, useColors } from '@/components/ui';
import { InlineMath, MathText, mathLineClass } from '@/components/ui/math-text';
import { RichText } from '@/components/ui/rich-text';
import { spokenMath } from '@/lib/plain-math';
import { isAutoMarked, rightAnswer, typeLabel, type Mark, type QuizQuestion } from '@/lib/quiz';
import { blankParts } from '@/lib/tab-quiz';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

/** The option picked (multiple choice), true or false, or the words written; null = nothing yet. */
export type Given = number | boolean | string | null;

/** Whether there is an answer to check. */
export const canCheck = (given: Given) => given !== null && !(typeof given === 'string' && !given.trim());

/** A written answer (short, long or conceptual): the student marks it against the model answer. */
export const isWritten = (q: QuizQuestion) => q.type === 'short_answer' || q.type === 'long_answer' || q.type === 'conceptual';

/**
 * One question to answer: its kind and text, then its options, True / False, or a box to write
 * in (a blank shows what is typed in it). After checking: right or wrong, with the answer and why;
 * for a written answer, the model answer to mark yourself against. The buttons to check and to go
 * on are the screen's own (Quizzes, Memories, a note's Quiz tab).
 */
export function AnswerQuestion({
  question,
  given,
  onGive,
  checked,
  revealed,
  onMark,
  onSubmit,
  size = 'lg',
}: {
  question: QuizQuestion;
  given: Given;
  onGive: (given: Given) => void;
  /** The mark, once checked (or marked by the student); null before. */
  checked: Mark | null;
  /** A written answer's model answer is showing. */
  revealed: boolean;
  onMark: (mark: Mark) => void;
  /** The keyboard's Done in a fill-in-the-blank box. */
  onSubmit?: () => void;
  /** lg: one question on the screen; sm: one of a list. */
  size?: 'lg' | 'sm';
}) {
  const colors = useColors();
  const big = size === 'lg';
  const written = isWritten(question) ? (question as Extract<QuizQuestion, { keyPoints: string[] }>) : null;
  const parts = question.type === 'fill_blank' ? blankParts(question.question) : null;
  const typed = typeof given === 'string' ? given.trim() : '';
  const questionClass = big ? 'text-xl font-bold leading-7 text-ink' : 'text-base font-semibold leading-6 text-ink';

  return (
    <View className={big ? 'gap-4' : 'gap-3'}>
      <View className="gap-1">
        <Text className="text-xs font-bold uppercase text-muted">{typeLabel(question.type)}</Text>
        {parts ? (
          // The blank, with what has been typed in it.
          <Text className={mathLineClass(questionClass, parts.before, parts.after)}>
            <InlineMath text={parts.before} className={questionClass} />
            <Text
              className={`underline ${checked === 'correct' ? 'text-calm' : checked ? 'text-alert' : 'text-primary'}`}
              accessibilityLabel={typed ? `blank: ${typed}` : 'blank'}
            >
              {typed ? ` ${typed} ` : '______'}
            </Text>
            <InlineMath text={parts.after} className={questionClass} />
          </Text>
        ) : (
          <MathText className={questionClass}>{question.question}</MathText>
        )}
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
              onPress={() => onGive(i)}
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
                onPress={() => onGive(value)}
              />
            </View>
          ))}
        </View>
      ) : (
        <TextInput
          value={typeof given === 'string' ? given : ''}
          onChangeText={onGive}
          editable={checked === null && !revealed}
          placeholder={question.type === 'fill_blank' ? 'The missing word' : 'Write your answer (optional), then show the model answer'}
          placeholderTextColor={colors.faint}
          accessibilityLabel="Your answer"
          multiline={question.type !== 'fill_blank'}
          autoCapitalize="none"
          autoCorrect={question.type !== 'fill_blank'}
          returnKeyType={question.type === 'fill_blank' ? 'done' : undefined}
          onSubmitEditing={question.type === 'fill_blank' ? onSubmit : undefined}
          textAlignVertical="top"
          style={NO_WEB_FOCUS_RING}
          className={`rounded-2xl border border-line bg-card px-3 py-2.5 text-base text-ink ${question.type === 'fill_blank' ? '' : big ? 'min-h-28' : 'min-h-20'}`}
        />
      )}

      {/* After checking: right or wrong, the answer and why. */}
      {checked && isAutoMarked(question) ? (
        <View className={`gap-2 rounded-2xl p-4 ${checked === 'correct' ? 'bg-calm-soft' : 'bg-alert/10'}`}>
          <View className="flex-row items-center gap-2">
            <Icon name={checked === 'correct' ? 'checkmark-circle' : 'close-circle'} size={22} color={checked === 'correct' ? colors.calm : colors.alert} />
            <MathText className="flex-1 text-base font-bold text-ink">
              {checked === 'correct' ? 'Correct' : `Not quite. The answer is: ${rightAnswer(question)}`}
            </MathText>
          </View>
          {question.explanation ? <MathText className="text-sm leading-5 text-ink">{question.explanation}</MathText> : null}
        </View>
      ) : null}

      {revealed && written ? (
        <View className="gap-2 rounded-2xl bg-calm-soft p-4">
          <Text className="text-xs font-bold uppercase text-calm">Model answer</Text>
          <RichText text={written.answer} size="sm" plainMath />
          {written.keyPoints.length ? (
            <View className="gap-0.5">
              <Text className="pt-1 text-xs font-bold uppercase text-calm">A good answer mentions</Text>
              {written.keyPoints.map((point, i) => (
                <MathText key={i} className="text-sm leading-5 text-ink">
                  {`• ${point}`}
                </MathText>
              ))}
            </View>
          ) : null}
          {written.explanation ? <MathText className="text-sm leading-5 text-muted">{written.explanation}</MathText> : null}
          {checked ? (
            <Text className="text-sm font-semibold text-ink">
              You marked it: {checked === 'correct' ? 'got it' : checked === 'partial' ? 'partly right' : 'missed it'}
            </Text>
          ) : (
            <View className="gap-2 pt-1">
              <Text className="text-sm font-semibold text-ink">How did you do?</Text>
              <View className="flex-row gap-2">
                <MarkButton label="Got it" icon="checkmark" onPress={() => onMark('correct')} />
                <MarkButton label="Partly" icon="remove" onPress={() => onMark('partial')} />
                <MarkButton label="Missed it" icon="close" onPress={() => onMark('wrong')} />
              </View>
            </View>
          )}
        </View>
      ) : null}
    </View>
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
      accessibilityLabel={spokenMath(label)}
      className={`flex-row items-center gap-3 rounded-2xl border-2 px-4 py-3 ${look}`}
    >
      <Icon
        name={state === 'right' ? 'checkmark-circle' : state === 'wrong' ? 'close-circle' : picked ? 'radio-button-on' : 'radio-button-off'}
        size={20}
        color={state === 'right' ? colors.calm : state === 'wrong' ? colors.alert : picked ? colors.primary : colors.faint}
      />
      {/* The button reads the option out (its label); the text itself isn't read a second time. */}
      <MathText aria-hidden className="flex-1 text-base leading-6 text-ink">
        {label}
      </MathText>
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

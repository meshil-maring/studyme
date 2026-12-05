// One question of a note's Quiz tab, being written (app/note-tab.tsx): its kind, then what that
// kind needs. A fill-in-the-blank sentence can be written in full and the missing words picked
// out of it with Make blank.
import { useState } from 'react';
import { Pressable, Text, TextInput, View, type TextStyle } from 'react-native';

import { Icon, IconButton, useColors } from '@/components/ui';
import { RichTextInput } from '@/components/ui/rich-text-input';
import type { QuizQuestion } from '@/lib/quiz';
import {
  BLANK,
  convertQuestion,
  editorType,
  filledIn,
  MAX_OPTIONS,
  MIN_OPTIONS,
  parseAccepted,
  TAB_QUESTION_TYPES,
} from '@/lib/tab-quiz';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;
const FIELD = 'rounded-xl bg-primary-soft/60 px-3 py-2.5 text-base text-ink';

export function QuizQuestionEditor({
  question,
  index,
  onChange,
  onRemove,
  problem,
  autoFocus,
}: {
  question: QuizQuestion;
  index: number;
  onChange: (next: QuizQuestion) => void;
  onRemove: () => void;
  /** What is still missing, shown once the student has tried to save. */
  problem: string | null;
  autoFocus?: boolean;
}) {
  const colors = useColors();
  const n = index + 1;
  const type = editorType(question);

  return (
    <View className={`gap-2.5 rounded-3xl border bg-card p-3 ${problem ? 'border-alert' : 'border-line'}`} testID="quiz-question-editor">
      <View className="flex-row items-center">
        <Text className="flex-1 text-sm font-bold text-muted">Question {n}</Text>
        <IconButton icon="trash-outline" label={`Remove question ${n}`} tone="danger" onPress={onRemove} />
      </View>

      <View className="flex-row flex-wrap gap-1.5" accessibilityRole="radiogroup" accessibilityLabel={`Kind of question ${n}`}>
        {TAB_QUESTION_TYPES.map((option) => {
          const on = option.type === type;
          return (
            <Pressable
              key={option.type}
              onPress={() => onChange(convertQuestion(question, option.type))}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={`${option.label}, question ${n}`}
              className={`flex-row items-center gap-1 rounded-full px-3 py-1.5 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
            >
              <Icon name={option.icon} size={14} color={on ? colors.white : colors.muted} />
              <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>

      {question.type === 'fill_blank' ? (
        <FillBlankFields question={question} n={n} onChange={onChange} autoFocus={autoFocus} />
      ) : question.type === 'mcq' ? (
        <ChoiceFields question={question} n={n} onChange={onChange} autoFocus={autoFocus} />
      ) : question.type === 'true_false' ? (
        <>
          <Field
            label="Statement"
            value={question.question}
            onChange={(text) => onChange({ ...question, question: text })}
            placeholder="e.g. The heart has four chambers."
            a11y={`Statement ${n}`}
            autoFocus={autoFocus}
          />
          <View className="flex-row items-center gap-2">
            <Text className="text-sm font-semibold text-muted">It is</Text>
            {[true, false].map((value) => {
              const on = question.answer === value;
              return (
                <Pressable
                  key={String(value)}
                  onPress={() => onChange({ ...question, answer: value })}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={`${value ? 'True' : 'False'}, question ${n}`}
                  className={`flex-row items-center gap-1.5 rounded-full px-4 py-2 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
                >
                  <Icon name={value ? 'checkmark' : 'close'} size={16} color={on ? colors.white : colors.muted} />
                  <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{value ? 'True' : 'False'}</Text>
                </Pressable>
              );
            })}
          </View>
        </>
      ) : (
        <>
          <Field
            label="Question"
            value={question.question}
            onChange={(text) => onChange({ ...question, question: text })}
            placeholder="e.g. Why do leaves change colour in autumn?"
            a11y={`Question ${n}`}
            autoFocus={autoFocus}
          />
          <Text className="px-1 text-xs font-bold text-muted">Answer</Text>
          <RichTextInput
            value={question.type === 'short_answer' || question.type === 'long_answer' || question.type === 'conceptual' ? question.answer : ''}
            onChangeText={(answer) => onChange({ ...question, answer } as QuizQuestion)}
            placeholder="The answer you'll mark yourself against"
            label={`Answer ${n}`}
            compact
          />
        </>
      )}

      <Field
        label="Why (optional)"
        value={question.explanation}
        onChange={(explanation) => onChange({ ...question, explanation })}
        placeholder="Shown after answering"
        a11y={`Explanation ${n}`}
        small
      />

      {problem ? (
        <View className="flex-row items-center gap-1.5 px-1">
          <Icon name="alert-circle" size={16} color={colors.alert} />
          <Text className="flex-1 text-sm font-semibold text-alert">{problem}</Text>
        </View>
      ) : null}
    </View>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  a11y,
  autoFocus,
  small,
  onSelection,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  a11y: string;
  autoFocus?: boolean;
  small?: boolean;
  onSelection?: (selection: { start: number; end: number }) => void;
}) {
  const colors = useColors();
  return (
    <View className="gap-1">
      <Text className="px-1 text-xs font-bold text-muted">{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        onSelectionChange={onSelection ? (e) => onSelection(e.nativeEvent.selection) : undefined}
        placeholder={placeholder}
        placeholderTextColor={colors.faint}
        accessibilityLabel={a11y}
        autoFocus={autoFocus}
        multiline={!small}
        style={NO_WEB_FOCUS_RING}
        className={small ? 'rounded-xl bg-surface px-3 py-2 text-sm text-ink' : FIELD}
      />
    </View>
  );
}

type FillBlank = Extract<QuizQuestion, { type: 'fill_blank' }>;

function FillBlankFields({ question, n, onChange, autoFocus }: { question: FillBlank; n: number; onChange: (q: QuizQuestion) => void; autoFocus?: boolean }) {
  const colors = useColors();
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  // "Also accept" as typed (commas and all), kept apart from the list it makes.
  const [acceptText, setAcceptText] = useState(question.accept.join(', '));
  const hasBlank = /_{3,}/.test(question.question);
  const picked = question.question.slice(selection.start, selection.end);
  const canBlank = !hasBlank && picked.trim().length > 0;

  function makeBlank() {
    if (!canBlank) return;
    // The picked words without the spaces around them, so the sentence keeps its own.
    const lead = picked.length - picked.trimStart().length;
    const trail = picked.length - picked.trimEnd().length;
    const start = selection.start + lead;
    const end = selection.end - trail;
    onChange({ ...question, question: `${question.question.slice(0, start)}${BLANK}${question.question.slice(end)}`, answer: question.question.slice(start, end) });
    setSelection({ start: 0, end: 0 });
  }

  return (
    <>
      <Field
        label="Sentence"
        value={question.question}
        onChange={(text) => onChange({ ...question, question: text })}
        onSelection={setSelection}
        placeholder={`e.g. The heart pumps ${BLANK} around the body.`}
        a11y={`Sentence ${n}`}
        autoFocus={autoFocus}
      />
      <View className="flex-row flex-wrap items-center gap-2">
        {hasBlank ? (
          <Pressable
            onPress={() => onChange({ ...question, question: filledIn(question.question, question.answer) })}
            accessibilityRole="button"
            accessibilityLabel={`Put the words back, question ${n}`}
            className="flex-row items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 active:bg-line"
          >
            <Icon name="arrow-undo-outline" size={15} color={colors.primary} />
            <Text className="text-sm font-semibold text-primary">Put the words back</Text>
          </Pressable>
        ) : (
          <Pressable
            onPress={makeBlank}
            disabled={!canBlank}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canBlank }}
            accessibilityLabel={`Make blank, question ${n}`}
            className={`flex-row items-center gap-1.5 rounded-full px-3 py-1.5 ${canBlank ? 'bg-primary active:bg-primary-dark' : 'bg-surface'}`}
          >
            <Icon name="remove-outline" size={15} color={canBlank ? colors.white : colors.faint} />
            <Text className={`text-sm font-semibold ${canBlank ? 'text-white' : 'text-muted'}`}>Make blank</Text>
          </Pressable>
        )}
        <Text className="flex-1 text-xs leading-4 text-muted">
          {hasBlank ? 'The blank is what gets typed in.' : `Select the missing words in the sentence and tap Make blank, or type ${BLANK} where they go.`}
        </Text>
      </View>
      <Field
        label="Answer"
        value={question.answer}
        onChange={(answer) => onChange({ ...question, answer })}
        placeholder="The missing words"
        a11y={`Answer ${n}`}
        small
      />
      <Field
        label="Also accept (optional)"
        value={acceptText}
        onChange={(text) => {
          setAcceptText(text);
          onChange({ ...question, accept: parseAccepted(text) });
        }}
        placeholder="Other spellings, separated by commas"
        a11y={`Also accept ${n}`}
        small
      />
    </>
  );
}

type Choice = Extract<QuizQuestion, { type: 'mcq' }>;

function ChoiceFields({ question, n, onChange, autoFocus }: { question: Choice; n: number; onChange: (q: QuizQuestion) => void; autoFocus?: boolean }) {
  const colors = useColors();
  const setOption = (i: number, text: string) => onChange({ ...question, options: question.options.map((o, k) => (k === i ? text : o)) });
  function removeOption(i: number) {
    const options = question.options.filter((_, k) => k !== i);
    const answer = i === question.answer ? 0 : i < question.answer ? question.answer - 1 : question.answer;
    onChange({ ...question, options, answer });
  }
  return (
    <>
      <Field
        label="Question"
        value={question.question}
        onChange={(text) => onChange({ ...question, question: text })}
        placeholder="e.g. Which organ pumps blood?"
        a11y={`Question ${n}`}
        autoFocus={autoFocus}
      />
      <Text className="px-1 text-xs font-bold text-muted">Options: tap the circle by the right one</Text>
      {question.options.map((option, i) => {
        const right = i === question.answer;
        return (
          <View key={i} className="flex-row items-center gap-2">
            <Pressable
              onPress={() => onChange({ ...question, answer: i })}
              hitSlop={6}
              accessibilityRole="radio"
              accessibilityState={{ checked: right }}
              accessibilityLabel={`Option ${i + 1} is right, question ${n}`}
            >
              <Icon name={right ? 'checkmark-circle' : 'ellipse-outline'} size={24} color={right ? colors.calm : colors.faint} />
            </Pressable>
            <TextInput
              value={option}
              onChangeText={(text) => setOption(i, text)}
              placeholder={right ? 'The right answer' : `A wrong answer`}
              placeholderTextColor={colors.faint}
              accessibilityLabel={`Option ${i + 1}, question ${n}`}
              style={NO_WEB_FOCUS_RING}
              className={`flex-1 rounded-xl px-3 py-2 text-base text-ink ${right ? 'bg-calm-soft' : 'bg-surface'}`}
            />
            {question.options.length > MIN_OPTIONS ? (
              <Pressable onPress={() => removeOption(i)} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Remove option ${i + 1}, question ${n}`}>
                <Icon name="close" size={20} color={colors.muted} />
              </Pressable>
            ) : null}
          </View>
        );
      })}
      {question.options.length < MAX_OPTIONS ? (
        <Pressable
          onPress={() => onChange({ ...question, options: [...question.options, ''] })}
          accessibilityRole="button"
          accessibilityLabel={`Add an option, question ${n}`}
          className="flex-row items-center gap-1.5 self-start rounded-full px-2 py-1 active:bg-surface"
        >
          <Icon name="add" size={18} color={colors.primary} />
          <Text className="text-sm font-semibold text-primary">Add an option</Text>
        </Pressable>
      ) : null}
    </>
  );
}

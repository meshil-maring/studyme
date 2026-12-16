import { router, Stack } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AnswerQuestion, canCheck, type Given } from '@/components/quiz/answer-question';
import { Button, EmptyState, Icon, IconButton, plural, useColors } from '@/components/ui';
import { loadMemories, saveMemoryReview } from '@/data/memories';
import { useStudyTime } from '@/hooks/use-study-time';
import { ratingFor, whenDue, type MemoryItem, type MemoryPlan } from '@/lib/memories';
import { isAutoMarked, markAnswer, type Mark } from '@/lib/quiz';
import { shuffleChoices } from '@/lib/tab-quiz';
import { useAdBreakOnLeave } from '@/hooks/use-ad-break';

/**
 * Today's Memories, one question at a time: the ones coming back, then new ones. Each answer is
 * saved as soon as it is checked (stopping part way keeps what was done), and the ones missed come
 * round once more at the end, for practice. URL: /memories-review
 */
export default function MemoriesReviewScreen() {
  // Leaving is a break: a break ad may show then (Free), never while studying.
  useAdBreakOnLeave();
  const db = useSQLiteContext();
  const [items, setItems] = useState<MemoryItem[] | null>(null);

  useEffect(() => {
    let live = true;
    void loadMemories(db).then(({ plan }) => {
      if (live) setItems([...plan.due, ...plan.fresh].map((item) => ({ ...item, question: shuffleChoices(item.question) })));
    });
    return () => {
      live = false;
    };
  }, [db]);

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Memories' }} />
      {items === null ? null : items.length === 0 ? (
        <EmptyState
          icon="checkmark-done-outline"
          title="Nothing to answer now"
          text="Every question is done for today. Come back tomorrow."
          action={<Button label="Back" icon="arrow-back" onPress={() => router.back()} />}
        />
      ) : (
        <Review items={items} />
      )}
    </View>
  );
}

function Review({ items }: { items: MemoryItem[] }) {
  const db = useSQLiteContext();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // Grows when a missed question is asked again at the end.
  const [queue, setQueue] = useState(items);
  const [index, setIndex] = useState(0);
  const [given, setGiven] = useState<Given>(null);
  const [checked, setChecked] = useState<Mark | null>(null);
  const [revealed, setRevealed] = useState(false); // written answers: model answer shown
  // The first answer to each question (those are what is saved and scheduled).
  const [marks, setMarks] = useState<Mark[]>([]);
  // Once the last question is done: the saving of the answers, for the end of the round to wait on.
  const [finished, setFinished] = useState<Promise<void> | null>(null);
  const askedAgain = useRef(new Set<string>());
  // The answers being saved, one after another, so the end of the round sees them all.
  const saving = useRef<Promise<void>>(Promise.resolve());
  useStudyTime(db, finished ? null : { kind: 'memories' });

  const item = queue[index];
  // The round at the end: missed questions once more, not saved again (they're due tomorrow anyway).
  const again = index >= items.length;
  const last = index === queue.length - 1;

  function record(mark: Mark) {
    setChecked(mark);
    if (again) return;
    setMarks((all) => [...all, mark]);
    const review = { key: item.key, noteId: item.noteId, rating: ratingFor(mark) };
    saving.current = saving.current.then(() => saveMemoryReview(db, review)).catch(() => undefined);
    if (mark !== 'correct' && !askedAgain.current.has(item.key)) {
      askedAgain.current.add(item.key);
      setQueue((all) => [...all, { ...item, question: shuffleChoices(item.question) }]);
    }
  }

  function check() {
    if (checked) return;
    if (isAutoMarked(item.question)) record(markAnswer(item.question, given));
    else setRevealed(true);
  }

  function next() {
    if (last) {
      setFinished(saving.current);
      return;
    }
    setIndex(index + 1);
    setGiven(null);
    setChecked(null);
    setRevealed(false);
  }

  if (finished) return <Finished marks={marks} saved={finished} />;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-4 p-4" keyboardShouldPersistTaps="handled">
        <View className="flex-row items-center gap-3">
          <Text className="text-sm font-semibold text-muted">
            {again ? 'Once more · ' : ''}
            {index + 1} of {queue.length}
          </Text>
          <View className="h-2 flex-1 overflow-hidden rounded-full bg-line">
            <View className="h-2 rounded-full bg-primary" style={{ width: `${((index + (checked ? 1 : 0)) / queue.length) * 100}%` }} />
          </View>
        </View>
        <View className="flex-row items-center gap-1.5">
          <Icon name="document-text-outline" size={14} color={colors.muted} />
          <Text className="flex-1 text-xs text-muted" numberOfLines={1}>
            {item.noteTitle} · {item.tabTitle}
          </Text>
        </View>

        <AnswerQuestion
          question={item.question}
          given={given}
          onGive={setGiven}
          checked={checked}
          revealed={revealed}
          onMark={record}
          onSubmit={() => {
            if (canCheck(given)) check();
          }}
        />
        {checked && !again ? (
          <Text className="text-center text-sm text-muted">
            {checked === 'correct' ? 'It comes back in a few days.' : "It comes back tomorrow, and once more before you finish."}
          </Text>
        ) : null}
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl flex-row items-center gap-2 self-center">
          <IconButton icon="close" label="Stop" onPress={() => router.back()} />
          <View className="flex-1">
            {checked ? (
              <Button label={last ? 'Finish' : 'Next'} icon={last ? 'flag-outline' : 'arrow-forward'} variant="cta" onPress={next} />
            ) : isAutoMarked(item.question) ? (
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

/** How the round went, and when the questions come back. */
function Finished({ marks, saved }: { marks: Mark[]; saved: Promise<void> }) {
  const db = useSQLiteContext();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [plan, setPlan] = useState<MemoryPlan | null>(null);
  useEffect(() => {
    let live = true;
    void saved
      .then(() => loadMemories(db))
      .then(({ plan: now }) => {
        if (live) setPlan(now);
      });
    return () => {
      live = false;
    };
  }, [db, saved]);
  const right = marks.filter((m) => m === 'correct').length;
  const left = plan ? plan.due.length + plan.fresh.length : 0;

  return (
    <View className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-4 p-4">
        <View className="items-center gap-1 rounded-3xl border border-line bg-card p-6" testID="memories-done">
          <Icon name={right === marks.length ? 'trophy-outline' : 'barbell-outline'} size={36} color={colors.primary} />
          <Text className="text-3xl font-extrabold text-ink">
            {right} of {marks.length} right
          </Text>
          <Text className="pt-1 text-center text-sm text-muted">
            {right === marks.length
              ? 'Every one remembered. They come back in a few days.'
              : `The ${plural(marks.length - right, 'one')} you missed ${marks.length - right === 1 ? 'comes' : 'come'} back tomorrow.`}
          </Text>
          {plan && left === 0 && plan.next ? (
            <Text className="pt-1 text-center text-sm font-semibold text-ink">
              Next: {plural(plan.next.count, 'question')} {whenDue(plan.next.day)}
            </Text>
          ) : null}
        </View>
      </ScrollView>
      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl gap-2 self-center">
          {left > 0 ? (
            <Button label={`Keep going (${left} more)`} icon="play" variant="cta" onPress={() => router.replace('/memories-review')} />
          ) : null}
          <Button label="Done" icon="checkmark" variant={left > 0 ? 'secondary' : 'cta'} onPress={() => router.back()} />
        </View>
      </View>
    </View>
  );
}

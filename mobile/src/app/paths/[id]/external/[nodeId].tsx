import * as Clipboard from 'expo-clipboard';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, Text, TextInput, View, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox } from '@/components/ai/ai-parts';
import { Card } from '@/components/paths/parts';
import { QuestionWithAnswer } from '@/components/quiz/question-card';
import { Button, EmptyState, Icon, IconButton, plural, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import { createCard } from '@/data/cards';
import { getNote } from '@/data/notes';
import { pathDeck } from '@/data/path-integration';
import { saveGeneratedExercises, saveLesson } from '@/data/path-lessons';
import { createQuiz } from '@/data/quizzes';
import { usePath, type PathData } from '@/hooks/use-path';
import { noteForAi } from '@/lib/ai';
import { confirm } from '@/lib/confirm';
import { toast } from '@/lib/dialogs';
import { AI_APPS, appUrl, externalKind, readAnswer, stepPrompt, type Answer, type ExternalKind } from '@/lib/external-step';
import { defaultKinds } from '@/lib/path-practice';
import type { StepKey } from '@/lib/path-skip';
import { EXERCISE_LABELS } from '@/lib/path-view';
import type { PathNode } from '@/lib/paths';
import { quizTitle } from '@/lib/quiz';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

/** Saved as who wrote it when the student didn't open one of the AI apps from here. */
const OTHER_AI = 'another AI';

const MAKES: Record<ExternalKind, string> = { lesson: 'a lesson', exercises: 'exercises', quiz: 'a quiz', cards: 'flashcards' };

/**
 * Doing one step of a topic with another AI (ChatGPT, Claude, Gemini…): copy the prompt, send it
 * there, paste the answer back, check it, save it. No account, connection or credits needed.
 * URL: /paths/[id]/external/[nodeId]?step=learn|practise|quiz|revise
 */
export default function ExternalStepScreen() {
  const db = useSQLiteContext();
  const params = useLocalSearchParams<{ id: string; nodeId: string; step?: string }>();
  const { data } = usePath(params.id);
  const node = data?.nodes.find((n) => n.id === params.nodeId);
  const noteId = node?.noteId ?? null;
  // The topic's lesson, for the prompt; undefined until it is read.
  const [lesson, setLesson] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!data) return;
    let live = true;
    void (noteId ? getNote(db, noteId) : Promise.resolve(null)).then((note) => {
      if (live) setLesson(note ? noteForAi(note) || null : null);
    });
    return () => {
      live = false;
    };
  }, [db, data, noteId]);

  if (data === null || (data && !node)) return <EmptyState icon="map-outline" title="This topic isn't here" text="It may have been removed from the path." />;
  if (!data || !node || lesson === undefined) return <View className="flex-1 bg-page" />;
  const step: StepKey = params.step === 'practise' || params.step === 'quiz' || params.step === 'revise' ? params.step : 'learn';
  return <ExternalStep data={data} node={node} lesson={lesson} kind={externalKind(step, Boolean(lesson))} />;
}

function ExternalStep({ data, node, lesson, kind }: { data: PathData; node: PathNode; lesson: string | null; kind: ExternalKind }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const { path, nodes } = data;
  const [copied, setCopied] = useState(false);
  const [whole, setWhole] = useState(false);
  const [pasted, setPasted] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [writer, setWriter] = useState(OTHER_AI);
  const [saving, setSaving] = useState(false);

  const isProject = node.kind === 'project';
  const makes = isProject ? (kind === 'lesson' ? 'a project brief' : kind === 'exercises' ? 'the project' : MAKES[kind]) : MAKES[kind];
  const prompt = stepPrompt(kind, {
    path,
    node,
    nodes,
    // A new lesson is written fresh; the rest is made from the lesson.
    lesson: kind === 'lesson' ? null : lesson,
    exercises: data.exercises.filter((x) => x.nodeId === node.id).map((x) => x.title),
  });

  async function copy() {
    await Clipboard.setStringAsync(prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function open(app: (typeof AI_APPS)[number]) {
    setWriter(app.name);
    // Copied as well: not every app writes it in the chat by itself.
    await copy();
    await Linking.openURL(appUrl(app, prompt)).catch(() => setProblem(`${app.name} couldn’t be opened. The prompt is copied: paste it there yourself.`));
  }

  function check(text: string) {
    const result = readAnswer(kind, text, { language: path.preferences.codeLanguage, difficulty: node.difficulty, kinds: defaultKinds(path, node) });
    setProblem(result.ok ? null : result.problem);
    setAnswer(result.ok ? result.answer : null);
  }

  async function paste() {
    const text = await Clipboard.getStringAsync().catch(() => '');
    if (!text.trim()) {
      setProblem('Nothing to paste. Copy the AI’s answer first, or hold the box below and choose Paste.');
      return;
    }
    setPasted(text);
    check(text);
  }

  /** Back to the topic, also when this screen was opened straight from a link. */
  function leave() {
    if (router.canGoBack()) router.back();
    else router.replace({ pathname: '/paths/[id]/topic/[nodeId]', params: { id: path.id, nodeId: node.id } });
  }

  async function save(start = false) {
    if (!answer || saving) return;
    if (answer.kind === 'lesson' && node.noteId) {
      const ok = await confirm('Replace the lesson?', 'This topic’s lesson note is written over with this one, with anything you changed in it.', 'Replace');
      if (!ok) return;
    }
    setSaving(true);
    try {
      if (answer.kind === 'lesson') {
        await saveLesson(db, node.id, answer, writer);
        toast(isProject ? 'Brief saved' : 'Lesson saved');
        leave();
      } else if (answer.kind === 'exercises') {
        // Practice runs each coding solution against its tests before showing it (data/path-lessons.ts).
        await saveGeneratedExercises(db, node.id, answer.exercises);
        router.replace({ pathname: '/paths/[id]/practice/[nodeId]', params: { id: path.id, nodeId: node.id } });
      } else if (answer.kind === 'quiz') {
        const id = await createQuiz(db, {
          title: quizTitle(node.title),
          source: { kind: 'path_topic', pathId: path.id, nodeId: node.id, noteId: node.noteId, title: node.title },
          difficulty: node.difficulty,
          questions: answer.questions.map((q, i) => ({ ...q, id: `q${i + 1}` })), // some may have been removed
          createdBy: writer,
        });
        if (start) router.replace({ pathname: '/quiz-play', params: { quizId: id } });
        else {
          toast('Quiz saved');
          leave();
        }
      } else {
        const deckId = await pathDeck(db, path.id);
        for (const card of answer.cards) await createCard(db, deckId, { ...card, noteId: node.noteId, createdBy: writer });
        toast(`${plural(answer.cards.length, 'card')} added`);
        leave();
      }
    } catch {
      setSaving(false);
      setProblem('Could not save it. Please try again.');
    }
  }

  const count = answer?.kind === 'exercises' ? answer.exercises.length : answer?.kind === 'quiz' ? answer.questions.length : answer?.kind === 'cards' ? answer.cards.length : 1;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Use another AI' }} />
      <ScrollView contentContainerClassName="w-full max-w-2xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }} keyboardShouldPersistTaps="handled">
        {answer ? (
          <>
            <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
              <Icon name="eye-outline" size={22} color={colors.calm} />
              <Text className="flex-1 text-sm leading-5 text-ink">
                Check it before you save it: AI can make mistakes.
                {answer.kind !== 'lesson' && answer.dropped > 0 ? ` ${answer.dropped} more didn’t pass the checks and ${answer.dropped === 1 ? 'was' : 'were'} left out.` : ''}
              </Text>
            </View>
            <Preview answer={answer} onChange={setAnswer} />
            {problem ? <AiErrorBox message={problem} /> : null}
            {answer.kind === 'quiz' ? (
              <>
                <Button label={`Save and start (${count})`} icon="play" variant="cta" disabled={saving || count === 0} onPress={() => void save(true)} />
                <Button label="Save for later" icon="bookmark-outline" variant="secondary" disabled={saving || count === 0} onPress={() => void save()} />
              </>
            ) : (
              <Button
                label={answer.kind === 'lesson' ? (isProject ? 'Save the brief' : 'Save the lesson') : answer.kind === 'exercises' ? `Save and practise (${count})` : `Add ${plural(count, 'card')}`}
                icon="checkmark"
                variant="cta"
                disabled={saving || count === 0}
                onPress={() => void save()}
              />
            )}
            <Pressable onPress={() => setAnswer(null)} disabled={saving} accessibilityRole="button" className="items-center py-2">
              <Text className="text-sm font-semibold text-primary">Paste another answer</Text>
            </Pressable>
          </>
        ) : (
          <>
            <View className="gap-1 px-1">
              <Text className="text-lg font-extrabold text-ink">{node.title}</Text>
              <Text className="text-sm leading-5 text-muted">Have ChatGPT, Claude, Gemini or any other AI make {makes} for this topic, then bring it back here. This uses none of your AI credits.</Text>
            </View>

            <Part number={1} title="Copy the prompt">
              <View className="gap-1 rounded-2xl border border-line bg-surface p-3">
                <Text selectable accessibilityLabel="Your prompt" className="text-sm leading-5 text-ink" numberOfLines={whole ? undefined : 5}>
                  {prompt}
                </Text>
                <Pressable onPress={() => setWhole(!whole)} accessibilityRole="button" accessibilityState={{ expanded: whole }} hitSlop={8} className="self-start py-1">
                  <Text className="text-sm font-semibold text-primary">{whole ? 'Show less' : 'Show all of it'}</Text>
                </Pressable>
              </View>
              <Button label={copied ? 'Copied' : 'Copy prompt'} icon={copied ? 'checkmark' : 'copy-outline'} variant="cta" onPress={() => void copy()} />
            </Part>

            <Part number={2} title="Send it to your AI app">
              <View className="flex-row gap-2">
                {AI_APPS.map((app) => (
                  <Pressable
                    key={app.name}
                    onPress={() => void open(app)}
                    accessibilityRole="button"
                    accessibilityLabel={`Open ${app.name}`}
                    className="flex-1 flex-row items-center justify-center gap-1.5 rounded-2xl border border-line bg-surface px-2 py-3 active:bg-line"
                  >
                    <Text className="text-sm font-semibold text-ink">{app.name}</Text>
                    <Icon name="open-outline" size={14} color={colors.muted} />
                  </Pressable>
                ))}
              </View>
              <Text className="text-xs leading-4 text-muted">These copy the prompt too: if the chat opens empty, paste it there. Any other AI app works the same way.</Text>
            </Part>

            <Part number={3} title="Paste its answer here">
              <Button label="Paste the answer" icon="clipboard-outline" variant="secondary" onPress={() => void paste()} />
              <TextInput
                value={pasted}
                onChangeText={(text) => {
                  setPasted(text);
                  setProblem(null);
                }}
                placeholder="Or hold here and choose Paste"
                placeholderTextColor={colors.faint}
                accessibilityLabel="The AI’s answer"
                multiline
                textAlignVertical="top"
                style={NO_WEB_FOCUS_RING}
                className="max-h-60 min-h-28 rounded-xl border border-line bg-card px-3 py-2.5 text-sm text-ink"
              />
              {problem ? <AiErrorBox message={problem} /> : null}
              {pasted.trim() ? <Button label="Check the answer" icon="checkmark-circle-outline" onPress={() => check(pasted)} /> : null}
            </Part>
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** One of the three things to do, with its number. */
function Part({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <View className="h-6 w-6 items-center justify-center rounded-full bg-primary">
          <Text className="text-xs font-bold text-white">{number}</Text>
        </View>
        <Text className="flex-1 text-base font-bold text-ink">{title}</Text>
      </View>
      {children}
    </Card>
  );
}

/** What was read from the answer, to look over; anything in a list can be taken out. */
function Preview({ answer, onChange }: { answer: Answer; onChange: (answer: Answer) => void }) {
  const without = <T,>(list: T[], index: number) => list.filter((_, i) => i !== index);
  if (answer.kind === 'lesson') {
    return (
      <Card>
        <RichText text={answer.body} />
      </Card>
    );
  }
  if (answer.kind === 'quiz') {
    return answer.questions.map((question, i) => (
      <QuestionWithAnswer key={question.id} question={question} index={i} onRemove={() => onChange({ ...answer, questions: without(answer.questions, i) })} />
    ));
  }
  if (answer.kind === 'exercises') {
    return answer.exercises.map((x, i) => (
      <Item
        key={x.title}
        title={x.title}
        note={[EXERCISE_LABELS[x.kind], x.language, x.difficulty].filter(Boolean).join(' · ')}
        text={x.prompt}
        remove={`Remove ${x.title}`}
        onRemove={() => onChange({ ...answer, exercises: without(answer.exercises, i) })}
      />
    ));
  }
  return answer.cards.map((card, i) => (
    <Item key={card.front} title={card.front} text={card.back} remove={`Remove card ${i + 1}`} onRemove={() => onChange({ ...answer, cards: without(answer.cards, i) })} />
  ));
}

function Item({ title, note, text, remove, onRemove }: { title: string; note?: string; text: string; remove: string; onRemove: () => void }) {
  return (
    <View className="flex-row items-start gap-2 rounded-2xl border border-line bg-card p-4">
      <View className="flex-1 gap-1">
        {note ? <Text className="text-xs font-semibold uppercase text-muted">{note}</Text> : null}
        <Text className="text-base font-semibold leading-6 text-ink">{title}</Text>
        <RichText text={text} size="sm" />
      </View>
      <IconButton icon="trash-outline" label={remove} onPress={onRemove} />
    </View>
  );
}

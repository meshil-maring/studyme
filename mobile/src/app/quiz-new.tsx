import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiUsageLine, AiWorking, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { FolderPicker } from '@/components/notes/folder-picker';
import { NotePicker } from '@/components/notes/note-picker';
import { QuestionWithAnswer } from '@/components/quiz/question-card';
import { Button, Icon, useColors } from '@/components/ui';
import { getFolder } from '@/data/folders';
import { getNote, listNotesInside } from '@/data/notes';
import { completeRecommendation } from '@/data/path-adapt';
import { getNode } from '@/data/paths';
import { createQuiz } from '@/data/quizzes';
import type { Note } from '@/data/types';
import { AI_AUTHOR, noteForAi } from '@/lib/ai';
import {
  DIFFICULTIES,
  QUESTION_COUNTS,
  QUESTION_TYPES,
  quizTitle,
  type Difficulty,
  type QuestionType,
  type QuizQuestion,
  type QuizSource,
} from '@/lib/quiz';
import { topicOutline } from '@/lib/path-practice';
import { folderSource } from '@/lib/summaries';
import { AiRequestError, runAi } from '@/services/ai-api';

/** The material a quiz is made from, as text for the AI. */
type Material = { source: QuizSource; text: string; detail: string };

async function materialFor(
  db: Parameters<typeof getNote>[0],
  about: { noteId?: string; folderId?: string; noteIds?: string; pathNodeId?: string },
): Promise<Material | null> {
  // A learning-path topic: its lesson (or, when that was skipped, what the topic is about), and the
  // quiz counts towards the topic's mastery.
  if (about.pathNodeId) {
    const node = await getNode(db, about.pathNodeId);
    if (!node) return null;
    const lesson = node.noteId ? await getNote(db, node.noteId) : null;
    const written = lesson ? noteForAi(lesson) : '';
    return {
      source: { kind: 'path_topic', pathId: node.pathId, nodeId: node.id, noteId: lesson?.id ?? null, title: node.title },
      text: written || topicOutline(node),
      detail: `Learning path topic · ${written ? 'its lesson' : 'from its goals, as it has no lesson yet'}`,
    };
  }
  if (about.noteId) {
    const note = await getNote(db, about.noteId);
    if (!note) return null;
    return { source: { kind: 'note', id: note.id, title: note.title || 'Untitled' }, text: noteForAi(note), detail: 'Note' };
  }
  const several = async (notes: Note[], source: QuizSource): Promise<Material> => {
    const joined = folderSource(notes);
    const detail =
      joined.included === joined.total
        ? `${joined.total} ${joined.total === 1 ? 'note' : 'notes'}`
        : `The first ${joined.included} of ${joined.total} notes (the rest is too long for one quiz)`;
    return { source, text: joined.text, detail };
  };
  if (about.folderId) {
    const folder = await getFolder(db, about.folderId);
    if (!folder) return null;
    return several(await listNotesInside(db, folder.id), { kind: 'folder', id: folder.id, title: folder.name });
  }
  if (about.noteIds) {
    const notes = (await Promise.all(about.noteIds.split(',').map((id) => getNote(db, id)))).filter((n): n is Note => n !== null);
    if (notes.length === 0) return null;
    const title = notes.length === 1 ? notes[0].title : `${notes[0].title || 'Untitled'} and ${notes.length - 1} more`;
    return several(notes, { kind: 'notes', ids: notes.map((n) => n.id), title });
  }
  return null;
}

/**
 * Makes a quiz with AI from a note, a folder, or several notes, then shows every question (with its
 * answer) to keep or remove before the quiz is saved.
 * URL: /quiz-new[?noteId=…|folderId=…|noteIds=a,b,c|pathNodeId=…[&rec=<recommendation key>]]
 */
export default function NewQuizScreen() {
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'New quiz' }} />
      <AiGate>
        <NewQuiz />
      </AiGate>
    </View>
  );
}

function NewQuiz() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const updateUsage = useUpdateAiUsage();
  const params = useLocalSearchParams<{ noteId?: string; folderId?: string; noteIds?: string; pathNodeId?: string; rec?: string }>();

  const [about, setAbout] = useState(params);
  const [material, setMaterial] = useState<Material | null | undefined>(undefined); // undefined = loading
  const [choosing, setChoosing] = useState<'folder' | 'note' | null>(null);
  const [types, setTypes] = useState<QuestionType[]>(['mcq', 'true_false', 'fill_blank']);
  const [count, setCount] = useState(10);
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [instructions, setInstructions] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ questions: QuizQuestion[]; dropped: number } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    void materialFor(db, about).then((found) => {
      if (live) setMaterial(found);
    });
    return () => {
      live = false;
    };
  }, [db, about]);

  function toggleType(type: QuestionType) {
    setTypes((now) => (now.includes(type) ? now.filter((t) => t !== type) : [...now, type]));
  }

  async function generate() {
    if (!material || working || types.length === 0) return;
    setWorking(true);
    setError(null);
    try {
      const { usage, questions, dropped } = await runAi('quiz', {
        title: material.source.title,
        body: material.text,
        source: material.source.kind === 'folder' || material.source.kind === 'notes' ? material.source.kind : 'note',
        types,
        count,
        difficulty,
        instructions: instructions.trim() || undefined,
      });
      updateUsage(usage);
      setDraft({ questions, dropped });
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  async function save(start: boolean) {
    if (!material || !draft || saving || draft.questions.length === 0) return;
    setSaving(true);
    try {
      // Numbered again, in case some were removed.
      const questions = draft.questions.map((q, i) => ({ ...q, id: `q${i + 1}` }));
      const id = await createQuiz(db, { title: quizTitle(material.source.title), source: material.source, difficulty, questions, createdBy: AI_AUTHOR });
      // Made because a learning path suggested it: that suggestion is done.
      if (params.rec && material.source.kind === 'path_topic') await completeRecommendation(db, material.source.pathId, params.rec);
      if (start) router.replace({ pathname: '/quiz-play', params: { quizId: id } });
      else router.replace({ pathname: '/quiz/[id]', params: { id } });
    } catch {
      setSaving(false);
      setError('Could not save the quiz. Please try again.');
    }
  }

  if (material === undefined) return null;
  const hasText = Boolean(material?.text);

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-3 px-4 pb-8 pt-2" keyboardShouldPersistTaps="handled">
        {/* What it is made from. */}
        <View className="gap-2 rounded-2xl bg-primary-soft px-3 py-2.5">
          {material ? (
            <View className="flex-row items-center gap-2">
              <Icon name={material.source.kind === 'folder' ? 'folder-outline' : 'document-text-outline'} size={20} color={colors.primary} />
              <View className="flex-1">
                <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
                  {material.source.title}
                </Text>
                <Text className="text-xs text-muted">{material.detail}</Text>
              </View>
            </View>
          ) : (
            <Text className="text-sm text-ink">Choose the notes to make a quiz from.</Text>
          )}
          {!draft && !working ? (
            <View className="flex-row gap-2">
              <Pressable onPress={() => setChoosing('folder')} accessibilityRole="button" className="rounded-full bg-card px-3 py-1.5 active:bg-surface">
                <Text className="text-sm font-semibold text-primary">A folder…</Text>
              </Pressable>
              <Pressable onPress={() => setChoosing('note')} accessibilityRole="button" className="rounded-full bg-card px-3 py-1.5 active:bg-surface">
                <Text className="text-sm font-semibold text-primary">One note…</Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        {material && !hasText ? (
          <Text className="px-1 text-sm text-muted">There’s no typed text here to make questions from. To use a handwritten note, type it out with AI first: it’s in the note’s ⋮ menu.</Text>
        ) : null}

        {working ? (
          <AiWorking label="Writing and checking questions…" action="quiz" />
        ) : draft ? (
          <>
            <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
              <Icon name="eye-outline" size={22} color={colors.calm} />
              <Text className="flex-1 text-sm leading-5 text-ink">
                Check the questions and remove any you don’t want.
                {draft.dropped > 0 ? ` ${draft.dropped} more didn’t pass the checks (unclear or repeated) and were left out.` : ''} AI
                can make mistakes.
              </Text>
            </View>
            {draft.questions.map((question, i) => (
              <QuestionWithAnswer
                key={question.id}
                question={question}
                index={i}
                onRemove={() => setDraft({ ...draft, questions: draft.questions.filter((q) => q.id !== question.id) })}
              />
            ))}
            <Pressable onPress={() => setDraft(null)} accessibilityRole="button" className="items-center py-2">
              <Text className="text-sm font-semibold text-primary">Change the settings</Text>
            </Pressable>
          </>
        ) : material && hasText ? (
          <>
            <Text className="mt-2 px-1 text-lg font-extrabold text-ink">Kinds of question</Text>
            <View className="flex-row flex-wrap gap-2" accessibilityLabel="Kinds of question">
              {QUESTION_TYPES.map((t) => {
                const on = types.includes(t.type);
                return (
                  <Pressable
                    key={t.type}
                    onPress={() => toggleType(t.type)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    accessibilityLabel={`${t.label}: ${t.hint}`}
                    className={`rounded-full px-4 py-2 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
                  >
                    <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{t.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            <View className="gap-3 rounded-3xl border border-line bg-surface p-3">
              <View className="gap-1.5">
                <Text className="px-1 text-sm font-bold text-ink">How many questions?</Text>
                <Chips label="How many questions" options={QUESTION_COUNTS.map((n) => ({ value: n, label: String(n) }))} value={count} onChange={setCount} />
              </View>
              <View className="gap-1.5">
                <Text className="px-1 text-sm font-bold text-ink">Difficulty</Text>
                <Chips label="Difficulty" options={DIFFICULTIES} value={difficulty} onChange={setDifficulty} />
              </View>
              <AiField
                label="Anything else? (optional)"
                value={instructions}
                onChange={setInstructions}
                placeholder="e.g. Focus on formulas and definitions"
                multiline
                maxLength={1000}
              />
            </View>
          </>
        ) : null}
        {error ? <AiErrorBox message={error} /> : null}
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl gap-2 self-center">
          {draft && !working ? (
            <>
              <Button
                label={`Save and start (${draft.questions.length})`}
                icon="play"
                variant="cta"
                disabled={saving || draft.questions.length === 0}
                onPress={() => void save(true)}
              />
              <Button label="Save for later" icon="bookmark-outline" variant="secondary" disabled={saving || draft.questions.length === 0} onPress={() => void save(false)} />
              <Button label="Make new questions" icon="refresh" variant="secondary" disabled={saving} onPress={() => void generate()} />
            </>
          ) : (
            <Button
              label={working ? 'Working…' : types.length === 0 ? 'Pick a kind of question' : 'Make quiz'}
              icon="sparkles"
              variant="cta"
              disabled={working || !hasText || types.length === 0}
              onPress={() => void generate()}
            />
          )}
          <AiUsageLine />
        </View>
      </View>

      <FolderPicker
        visible={choosing === 'folder'}
        title="Make a quiz from a folder"
        currentFolderId={null}
        movingFolderIds={[]}
        onClose={() => setChoosing(null)}
        onPick={(folderId) => {
          setChoosing(null);
          if (folderId) setAbout({ folderId });
        }}
      />
      <NotePicker
        visible={choosing === 'note'}
        title="Make a quiz from a note"
        onClose={() => setChoosing(null)}
        onPick={(note) => {
          setChoosing(null);
          setAbout({ noteId: note.id });
        }}
      />
    </KeyboardAvoidingView>
  );
}

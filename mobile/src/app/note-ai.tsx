import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiOption, AiUsageLine, AiWorking, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { Button, EmptyState, Icon, type IconName, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import { createNoteTab, listNoteTabs, updateNoteTab } from '@/data/note-tabs';
import { createNote, getNote, updateNote } from '@/data/notes';
import type { Note } from '@/data/types';
import { AI_AUTHOR, CARD_COUNTS, ENHANCE_OPTIONS, noteForAi } from '@/lib/ai';
import { defaultTabTitle, MAX_TABS_PER_NOTE, type NoteTab } from '@/lib/note-tabs';
import { AiRequestError, runAi, type EnhanceMode } from '@/services/ai-api';

type Job =
  | { kind: 'enhance'; mode: EnhanceMode }
  | { kind: 'key_points' }
  | { kind: 'questions' }
  | { kind: 'flashcards' };

type Result = { job: Job; body: string };

const REVISE_OPTIONS: { job: Job; label: string; hint: string; icon: IconName }[] = [
  { job: { kind: 'flashcards' }, label: 'Make flashcards', hint: 'Check them, then add to a deck', icon: 'copy-outline' },
  { job: { kind: 'key_points' }, label: 'Key points tab', hint: 'The most important points, short', icon: 'list-outline' },
  { job: { kind: 'questions' }, label: 'Practice questions tab', hint: 'Questions with hidden answers', icon: 'help-circle-outline' },
];

const sameJob = (a: Job | null, b: Job) =>
  a !== null && a.kind === b.kind && (a.kind !== 'enhance' || (b.kind === 'enhance' && a.mode === b.mode));

function jobLabel(job: Job): string {
  if (job.kind === 'enhance') return ENHANCE_OPTIONS.find((o) => o.mode === job.mode)?.label ?? 'Improve';
  return REVISE_OPTIONS.find((o) => o.job.kind === job.kind)?.label ?? '';
}

/**
 * The AI assistant for one note: improve or rewrite it, add Key points or practice-question tabs,
 * or make flashcards from it. Every result is shown to check before it is saved.
 * URL: /note-ai?noteId=…
 */
export default function NoteAiScreen() {
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'AI assistant' }} />
      <AiGate>
        <NoteAi />
      </AiGate>
    </View>
  );
}

function NoteAi() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const updateUsage = useUpdateAiUsage();
  const { noteId } = useLocalSearchParams<{ noteId: string }>();

  const [note, setNote] = useState<Note | null | undefined>(undefined); // undefined = loading
  const [tabs, setTabs] = useState<NoteTab[]>([]);
  const [job, setJob] = useState<Job | null>(null);
  const [instructions, setInstructions] = useState('');
  const [count, setCount] = useState(10);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([getNote(db, noteId), listNoteTabs(db, noteId)]).then(([n, t]) => {
      if (!live) return;
      setNote(n);
      setTabs(t);
    });
    return () => {
      live = false;
    };
  }, [db, noteId]);

  if (note === undefined) return null;
  if (note === null) return <EmptyState icon="document-outline" title="Note not found" text="It may have been deleted." />;

  const text = noteForAi(note);
  if (note.style === 'handwritten') {
    return (
      <EmptyState
        icon="pencil-outline"
        title="Handwritten notes aren't supported yet"
        text="The AI assistant reads typed text. Use it on a typed or Cornell note."
      />
    );
  }
  if (!text) {
    return (
      <EmptyState
        icon="document-text-outline"
        title="This note is empty"
        text="Write something first, or make a new note with AI."
        action={<Button label="Make a note with AI" icon="sparkles" onPress={() => router.replace('/ai-note')} />}
      />
    );
  }
  const current = note;

  function choose(next: Job) {
    setJob(next);
    setError(null);
    setCount(next.kind === 'questions' ? 10 : 15);
  }

  async function run() {
    if (!job || working) return;
    if (job.kind === 'flashcards') {
      // The flashcard screen asks the AI itself, so the cards can be checked and put in a deck.
      router.replace({
        pathname: '/note-cards',
        params: { noteId, ai: '1', count: String(count), ...(instructions.trim() ? { wish: instructions.trim() } : {}) },
      });
      return;
    }
    setWorking(true);
    setError(null);
    const base = { title: current.title, body: text, instructions: instructions.trim() || undefined };
    try {
      const answer =
        job.kind === 'enhance'
          ? await runAi('enhance_note', { ...base, mode: job.mode })
          : job.kind === 'key_points'
            ? await runAi('key_points', base)
            : await runAi('questions', { ...base, count });
      updateUsage(answer.usage);
      setResult({ job, body: answer.body });
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  async function saveWith(work: () => Promise<void>) {
    if (saving) return;
    setSaving(true);
    try {
      await work();
    } catch {
      setSaving(false);
      setError('Could not save. Please try again.');
    }
  }

  const replaceNote = () =>
    saveWith(async () => {
      await updateNote(db, current.id, { title: current.title, style: 'plain', body: result!.body });
      router.back();
    });

  const saveAsNewNote = () =>
    saveWith(async () => {
      const id = await createNote(db, current.folderId, {
        title: `${current.title} (${jobLabel(result!.job).toLowerCase()})`,
        style: 'plain',
        body: result!.body,
        createdBy: AI_AUTHOR,
      });
      router.replace({ pathname: '/note/[id]', params: { id } });
    });

  const tabKind = result?.job.kind === 'questions' ? 'qa' : 'key_points';
  const sameKindTab = tabs.find((t) => t.kind === tabKind) ?? null;
  const tabsFull = tabs.length >= MAX_TABS_PER_NOTE;

  const addTab = () =>
    saveWith(async () => {
      await createNoteTab(db, current.id, { kind: tabKind, title: defaultTabTitle(tabKind), body: result!.body, createdBy: AI_AUTHOR });
      router.back();
    });

  const replaceTab = () =>
    saveWith(async () => {
      await updateNoteTab(db, sameKindTab!.id, { body: result!.body });
      router.back();
    });

  let footer;
  if (result && !working) {
    const isTab = result.job.kind !== 'enhance';
    footer = (
      <>
        {isTab ? (
          <>
            {sameKindTab ? (
              <Button label={`Replace "${sameKindTab.title}" tab`} icon="swap-horizontal" variant="cta" disabled={saving} onPress={replaceTab} />
            ) : null}
            {!tabsFull ? (
              <Button
                label={sameKindTab ? 'Add as another tab' : 'Add tab to note'}
                icon="add"
                variant={sameKindTab ? 'secondary' : 'cta'}
                disabled={saving}
                onPress={addTab}
              />
            ) : null}
          </>
        ) : (
          <>
            {current.style === 'plain' ? (
              <Button label="Replace my note" icon="checkmark" variant="cta" disabled={saving} onPress={replaceNote} />
            ) : null}
            <Button
              label="Save as a new note"
              icon="document-outline"
              variant={current.style === 'plain' ? 'secondary' : 'cta'}
              disabled={saving}
              onPress={saveAsNewNote}
            />
          </>
        )}
        <Button label="Try again" icon="refresh" variant="secondary" disabled={saving} onPress={run} />
      </>
    );
  } else {
    footer = (
      <Button
        label={working ? 'Working…' : job ? 'Ask AI' : 'Pick what to do'}
        icon="sparkles"
        variant="cta"
        disabled={!job || working || (job.kind === 'enhance' && job.mode === 'custom' && !instructions.trim())}
        onPress={run}
      />
    );
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView
        className="flex-1"
        contentContainerClassName="w-full max-w-2xl self-center gap-3 px-4 pb-8 pt-2"
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row items-center gap-2 rounded-2xl bg-primary-soft px-3 py-2.5">
          <Icon name="document-text-outline" size={20} color={colors.primary} />
          <Text className="flex-1 text-sm text-ink" numberOfLines={1}>
            <Text className="font-semibold">{current.title}</Text>
            {current.style === 'cornell' ? ' · Cornell note' : ''}
          </Text>
        </View>

        {working ? (
          <AiWorking label={`${job ? jobLabel(job) : 'Working'}…`} />
        ) : result ? (
          <>
            <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
              <Icon name="eye-outline" size={22} color={colors.calm} />
              <Text className="flex-1 text-sm leading-5 text-ink">
                {result.job.kind === 'enhance'
                  ? current.style === 'plain'
                    ? 'Check the new version. "Replace my note" swaps your note\'s text for it; "Save as a new note" keeps both.'
                    : 'Check the new version. It is saved as a new note, so your Cornell note stays as it is.'
                  : 'Check it, then add it to your note as a tab.'}{' '}
                AI can make mistakes.
              </Text>
            </View>
            <View className="rounded-3xl border border-line bg-card p-4">
              <RichText text={result.body} />
            </View>
            <Pressable onPress={() => setResult(null)} accessibilityRole="button" className="items-center py-2">
              <Text className="text-sm font-semibold text-primary">Do something else</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text className="mt-2 px-1 text-lg font-extrabold text-ink">Improve the note</Text>
            {ENHANCE_OPTIONS.map((option) => {
              const optionJob: Job = { kind: 'enhance', mode: option.mode };
              return (
                <AiOption
                  key={option.mode}
                  icon={option.icon}
                  label={option.label}
                  hint={option.hint}
                  selected={sameJob(job, optionJob)}
                  onPress={() => choose(optionJob)}
                />
              );
            })}
            <Text className="mt-3 px-1 text-lg font-extrabold text-ink">Revise with it</Text>
            {REVISE_OPTIONS.map((option) => (
              <AiOption
                key={option.job.kind}
                icon={option.icon}
                label={option.label}
                hint={option.hint}
                selected={sameJob(job, option.job)}
                onPress={() => choose(option.job)}
              />
            ))}

            {job ? (
              <View className="mt-2 gap-3 rounded-3xl border border-line bg-surface p-3">
                {job.kind === 'flashcards' || job.kind === 'questions' ? (
                  <View className="gap-1.5">
                    <Text className="px-1 text-sm font-bold text-ink">How many?</Text>
                    <Chips
                      label="How many"
                      options={CARD_COUNTS.filter((n) => job.kind === 'flashcards' || n <= 20).map((n) => ({ value: n, label: String(n) }))}
                      value={count}
                      onChange={setCount}
                    />
                  </View>
                ) : null}
                <AiField
                  label={job.kind === 'enhance' && job.mode === 'custom' ? 'What should change?' : 'Anything else? (optional)'}
                  value={instructions}
                  onChange={setInstructions}
                  placeholder={
                    job.kind === 'enhance' && job.mode === 'custom'
                      ? 'e.g. Turn it into a table, add a summary box at the end'
                      : 'e.g. Focus on definitions'
                  }
                  multiline
                  maxLength={1000}
                />
              </View>
            ) : null}
          </>
        )}
        {error ? <AiErrorBox message={error} /> : null}
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl gap-2 self-center">
          {footer}
          <AiUsageLine />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

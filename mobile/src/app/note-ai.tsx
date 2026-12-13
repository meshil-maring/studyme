import * as Clipboard from 'expo-clipboard';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiOption, AiUsageLine, AiWorking, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { Button, EmptyState, Icon, type IconName, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import { getFolderPath } from '@/data/folders';
import { createNoteTab, listNoteTabs, updateNoteTab } from '@/data/note-tabs';
import { createNote, getNote, updateNote } from '@/data/notes';
import type { Note } from '@/data/types';
import { AI_AUTHOR, CARD_COUNTS, ENHANCE_OPTIONS, noteForAi } from '@/lib/ai';
import { defaultTabTitle, MAX_TABS_PER_NOTE, parseQuestions, type NoteTab } from '@/lib/note-tabs';
import { changeWithUndo } from '@/services/ai-edits';
import { clearNoteAiJob, getWriteJob, startWriting, useWriteJob, type WriteTask } from '@/services/note-ai-jobs';
import { clearQuestionJob, getQuestionJob, startWritingQuestions, useQuestionJob } from '@/services/question-writer';

type Job = WriteTask | { kind: 'flashcards' };

type Result = { job: WriteTask; body: string };

const REVISE_OPTIONS: { job: Job; label: string; hint: string; icon: IconName }[] = [
  { job: { kind: 'flashcards' }, label: 'Make flashcards', hint: 'Check them, then add to a deck', icon: 'copy-outline' },
  { job: { kind: 'key_points' }, label: 'Key points tab', hint: 'The most important points, short', icon: 'list-outline' },
  { job: { kind: 'questions' }, label: 'Practice questions tab', hint: 'Questions with hidden answers', icon: 'help-circle-outline' },
];

const sameJob = (a: Job | null, b: Job) =>
  a !== null && a.kind === b.kind && (a.kind !== 'enhance' || (b.kind === 'enhance' && a.mode === b.mode));

/** The most the server takes as instructions. */
const MAX_INSTRUCTIONS = 1000;

/**
 * What the student asked for, and what the tab already has (so the AI writes new ones, not the
 * same again), within the server's limit.
 */
function withExisting(instructions: string, tab: NoteTab | null, job: Job): string | undefined {
  const own = instructions.trim();
  if (!tab || (job.kind !== 'questions' && job.kind !== 'key_points')) return own || undefined;
  const have =
    tab.kind === 'qa'
      ? parseQuestions(tab.body).map((qa) => qa.question)
      : tab.body
          .split('\n')
          .map((line) => line.replace(/^\s*[-*]\s+/, '').trim())
          .filter(Boolean);
  if (have.length === 0) return own || undefined;
  const lead = `${own ? `${own}\n` : ''}Write new ones: the tab already has these, so don't repeat them:`;
  let out = lead;
  for (const item of have) {
    const next = `${out}\n- ${item.length > 120 ? `${item.slice(0, 117)}…` : item}`;
    if (next.length > MAX_INSTRUCTIONS) break;
    out = next;
  }
  return out;
}

/**
 * A prompt to paste into an AI app connected to StudyMeAI (MCP), so it writes the questions
 * instead: it names the folder, the note and the tab so the AI finds the right ones.
 */
function mcpQuestionsPrompt(opts: {
  folders: string[];
  noteTitle: string;
  tab: NoteTab | null;
  count: number;
  instructions: string;
}): string {
  const where = opts.folders.length > 0 ? `in the folder "${opts.folders.join(' / ')}"` : 'not in a folder';
  const lines = [
    `In StudyMeAI, find my note "${opts.noteTitle}" (${where}) with list_folders and list_notes, then open it with get_note.`,
  ];
  if (opts.tab) {
    lines.push(
      `Write ${opts.count} new practice questions with worked answers on what the note teaches, for its "${opts.tab.title}" tab. ` +
        `Read the questions already in that tab first and don't repeat them.`,
      `Save them with update_note_tab on the "${opts.tab.title}" tab: pass all of its existing questions first, unchanged and ` +
        `in the same order, then the new ones after them, so none are lost.`,
    );
  } else {
    lines.push(
      `Write ${opts.count} practice questions with worked answers on what the note teaches, and add them to the note ` +
        `with add_note_tab (kind "qa").`,
    );
  }
  const own = opts.instructions.trim();
  if (own) lines.push(`Also: ${own}`);
  return lines.join('\n\n');
}

/** The MCP prompt with a copy button, for students who use their own AI app. */
function McpPromptBox({ prompt }: { prompt: string }) {
  const colors = useColors();
  const [copied, setCopied] = useState(false);
  async function copy() {
    await Clipboard.setStringAsync(prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }
  return (
    <View className="gap-2.5 rounded-3xl border border-line bg-surface p-3">
      <View className="flex-row items-center gap-2 px-1">
        <Icon name="link-outline" size={18} color={colors.primary} />
        <Text className="flex-1 text-sm font-bold text-ink">Or use your own AI app</Text>
      </View>
      <Text className="px-1 text-xs leading-4 text-muted">
        Connected ChatGPT, Claude or Gemini to StudyMeAI? Paste this prompt there. It names the folder, note and tab, and
        the questions show up in the tab on your next sync. It doesn&apos;t use your AI credits here.
      </Text>
      <View className="rounded-2xl border border-line bg-card p-3">
        <Text selectable className="text-xs leading-5 text-ink">
          {prompt}
        </Text>
      </View>
      <View className="flex-row items-center gap-3">
        <View className="flex-1">
          <Button label={copied ? 'Copied' : 'Copy prompt'} icon={copied ? 'checkmark' : 'copy-outline'} variant="secondary" onPress={copy} />
        </View>
        <Pressable onPress={() => router.push('/connect-ai')} accessibilityRole="link" className="px-2 py-2">
          <Text className="text-sm font-semibold text-primary">How to connect</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** The job that adds more to a tab of this kind. */
const jobForTab = (tab: NoteTab | undefined): Job | null =>
  tab?.kind === 'qa' ? { kind: 'questions' } : tab?.kind === 'key_points' ? { kind: 'key_points' } : null;

function jobLabel(job: Job): string {
  if (job.kind === 'enhance') return ENHANCE_OPTIONS.find((o) => o.mode === job.mode)?.label ?? 'Improve';
  return REVISE_OPTIONS.find((o) => o.job.kind === job.kind)?.label ?? '';
}

/**
 * The AI assistant for one note: improve or rewrite it, add Key points or practice-question tabs,
 * or make flashcards from it. Every result is shown to check before it is saved.
 * URL: /note-ai?noteId=…[&tabId=…][&only=questions]
 * (only=questions: just more practice questions for the Q&A tab, from the end of the tab).
 */
export default function NoteAiScreen() {
  const { only } = useLocalSearchParams<{ only?: string }>();
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: only === 'questions' ? 'More questions' : 'AI assistant' }} />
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
  // tabId: opened from a tab (the reader's AI button), so it starts on adding more to that tab.
  const { noteId, tabId, only } = useLocalSearchParams<{ noteId: string; tabId?: string; only?: string }>();
  // Only more practice questions: no other jobs to pick, and they can only go into the tab.
  const questionsOnly = only === 'questions';

  const [note, setNote] = useState<Note | null | undefined>(undefined); // undefined = loading
  const [tabs, setTabs] = useState<NoteTab[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [job, setJob] = useState<Job | null>(null);
  const [instructions, setInstructions] = useState('');
  const [count, setCount] = useState(10);
  const [localError, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The AI writes in the background, so the student can go back to the note while it does. More
  // questions for a tab (services/question-writer.ts) show in that tab as being written, anything
  // else (services/note-ai-jobs.ts) in the note. Either is still here when they come back.
  const background = questionsOnly && !!tabId;
  const questions = useQuestionJob(background ? tabId : null);
  const write = useWriteJob(background ? null : noteId);
  const working = background ? questions?.status === 'writing' : write?.status === 'working';
  const writing = !write ? 'questions' : write.task.kind === 'enhance' ? 'enhance_note' : write.task.kind;
  const error = localError ?? (background ? questions?.error : write?.error) ?? null;
  const result: Result | null = background
    ? questions?.status === 'ready' && questions.body
      ? { job: { kind: 'questions' }, body: questions.body }
      : null
    : write?.status === 'ready' && write.body !== null
      ? { job: write.task, body: write.body }
      : null;
  function clearResult() {
    if (background) clearQuestionJob(tabId!);
    else if (write) clearNoteAiJob(write.id);
  }

  useEffect(() => {
    let live = true;
    Promise.all([getNote(db, noteId), listNoteTabs(db, noteId)]).then(([n, t]) => {
      if (!live) return;
      setNote(n);
      setTabs(t);
      if (n && questionsOnly) {
        void getFolderPath(db, n.folderId).then((path) => {
          if (live) setFolders(path.map((f) => f.name));
        });
      }
      const start = questionsOnly ? ({ kind: 'questions' } as const) : jobForTab(t.find((tab) => tab.id === tabId));
      if (start) {
        setJob(start);
        setCount(start.kind === 'questions' ? 10 : 15);
      }
      // Back on the screen while (or after) questions are written: what was asked for.
      const running = questionsOnly && tabId ? getQuestionJob(tabId) : null;
      if (running) {
        setCount(running.count);
        setInstructions(running.instructions);
      }
      const writing = questionsOnly && tabId ? null : getWriteJob(noteId);
      if (writing) {
        setJob(writing.task);
        setCount(writing.count);
        setInstructions(writing.instructions);
      }
    });
    return () => {
      live = false;
    };
  }, [db, noteId, tabId, questionsOnly]);

  if (note === undefined) return null;
  if (note === null) return <EmptyState icon="document-outline" title="Note not found" text="It may have been deleted." />;

  const text = noteForAi(note);
  if (note.style === 'handwritten') {
    // These tools read typed text: the AI types the handwriting out first, then the note opens typed.
    const handwritten = note;
    return (
      <EmptyState
        icon="brush-outline"
        title="Type it out first"
        text="These AI tools read typed text, and this note is handwritten. The AI can type out your handwriting for you."
        action={
          <Button
            label="Type it with AI"
            icon="sparkles"
            onPress={() => router.replace({ pathname: '/handwriting-ai', params: { noteId: handwritten.id, from: 'ai' } })}
          />
        }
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

  /** The tab a questions or key points job adds to: the one it was opened from, or the first of its kind. */
  function addingTo(of: Job): NoteTab | null {
    const kind = of.kind === 'questions' ? 'qa' : of.kind === 'key_points' ? 'key_points' : null;
    if (!kind) return null;
    const fromId = write ? write.tabId : tabId;
    const from = tabs.find((t) => t.id === fromId);
    return from?.kind === kind ? from : (tabs.find((t) => t.kind === kind) ?? null);
  }

  function choose(next: Job) {
    setJob(next);
    setError(null);
    // Another choice after one that didn't work: its message goes.
    if (write?.status === 'failed') clearNoteAiJob(write.id);
    setCount(next.kind === 'questions' ? 10 : 15);
  }

  function run() {
    if (!job || working) return;
    if (job.kind === 'flashcards') {
      // The flashcard screen asks the AI itself, so the cards can be checked and put in a deck.
      router.replace({
        pathname: '/note-cards',
        params: { noteId, ai: '1', count: String(count), ...(instructions.trim() ? { wish: instructions.trim() } : {}) },
      });
      return;
    }
    setError(null);
    const base = { title: current.title, body: text, instructions: withExisting(instructions, addingTo(job), job) };
    if (background && job.kind === 'questions') {
      startWritingQuestions(tabId!, { ...base, count }, { shownInstructions: instructions, onUsage: updateUsage });
      return;
    }
    startWriting({ noteId, tabId: tabId ?? null, task: job, instructions, count, request: base }, updateUsage);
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
      await changeWithUndo(db, { noteId: current.id, tabId: null }, 'ai', () =>
        updateNote(db, current.id, { title: current.title, style: 'plain', body: result!.body }),
      );
      clearResult();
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
      clearResult();
      router.replace({ pathname: '/note/[id]', params: { id } });
    });

  const tabKind = result?.job.kind === 'questions' ? 'qa' : 'key_points';
  // The tab new questions or points go into: the one it was opened from, or else the first of the kind.
  const sameKindTab = result ? addingTo(result.job) : null;
  const tabsFull = tabs.length >= MAX_TABS_PER_NOTE;
  // The note can be edited while the AI writes: say so before those edits are replaced.
  const changedSince = result?.job.kind === 'enhance' && current.style === 'plain' && write !== null && write.source !== text;

  const addTab = () =>
    saveWith(async () => {
      await createNoteTab(db, current.id, { kind: tabKind, title: defaultTabTitle(tabKind), body: result!.body, createdBy: AI_AUTHOR });
      clearResult();
      router.back();
    });

  // More of the same, after what the tab has.
  const addToTab = () =>
    saveWith(async () => {
      // The tab as it is now: it may have changed while the questions were written.
      const now = (await listNoteTabs(db, current.id)).find((t) => t.id === sameKindTab!.id) ?? sameKindTab!;
      const before = now.body.trim();
      await changeWithUndo(db, { noteId: current.id, tabId: now.id }, 'ai', () =>
        updateNoteTab(db, now.id, { body: before ? `${before}\n\n${result!.body.trim()}` : result!.body }),
      );
      clearResult();
      router.back();
    });

  const replaceTab = () =>
    saveWith(async () => {
      await changeWithUndo(db, { noteId: current.id, tabId: sameKindTab!.id }, 'ai', () =>
        updateNoteTab(db, sameKindTab!.id, { body: result!.body }),
      );
      clearResult();
      router.back();
    });

  // How many, and anything else to ask for.
  const jobPanel = job ? (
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
            : questionsOnly
              ? 'e.g. Harder ones, or only on the median'
              : 'e.g. Focus on definitions'
        }
        multiline
        maxLength={1000}
      />
    </View>
  ) : null;

  let footer;
  if (result && !working) {
    const isTab = result.job.kind !== 'enhance';
    footer = (
      <>
        {isTab ? (
          <>
            {sameKindTab ? (
              <>
                <Button label={`Add to "${sameKindTab.title}" tab`} icon="add-circle-outline" variant="cta" disabled={saving} onPress={addToTab} />
                {questionsOnly ? null : (
                  <Button
                    label={`Replace "${sameKindTab.title}" tab`}
                    icon="swap-horizontal"
                    variant="secondary"
                    disabled={saving}
                    onPress={replaceTab}
                  />
                )}
              </>
            ) : null}
            {!tabsFull && !(questionsOnly && sameKindTab) ? (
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
          <>
            <AiWorking label={questionsOnly ? 'Writing questions…' : `${job ? jobLabel(job) : 'Working'}…`} action={writing} />
            <Text className="px-2 text-center text-sm leading-5 text-muted">
              {background
                ? 'You can go back to the tab: it keeps writing, and the tab shows when they are ready.'
                : 'You can go back to the note: the AI keeps working, and the note shows when it is ready.'}
            </Text>
          </>
        ) : result ? (
          <>
            <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
              <Icon name="eye-outline" size={22} color={colors.calm} />
              <Text className="flex-1 text-sm leading-5 text-ink">
                {result.job.kind === 'enhance'
                  ? current.style === 'plain'
                    ? 'Check the new version. "Replace my note" swaps your note\'s text for it; "Save as a new note" keeps both.'
                    : 'Check the new version. It is saved as a new note, so your Cornell note stays as it is.'
                  : questionsOnly
                    ? 'Check the questions, then add them after the ones in the tab.'
                    : 'Check it, then add it to your note as a tab.'}{' '}
                AI can make mistakes.
              </Text>
            </View>
            {changedSince ? (
              <Text className="px-2 text-sm leading-5 text-ink">
                You changed the note after asking for this. &quot;Replace my note&quot; takes those changes out too (Undo in the note brings them
                back).
              </Text>
            ) : null}
            <View className="rounded-3xl border border-line bg-card p-4">
              <RichText text={result.body} />
            </View>
            <Pressable onPress={clearResult} accessibilityRole="button" className="items-center py-2">
              <Text className="text-sm font-semibold text-primary">{questionsOnly ? 'Change how many, or what to ask' : 'Do something else'}</Text>
            </Pressable>
          </>
        ) : questionsOnly ? (
          <>
            <View className="mt-2 gap-1 px-1">
              <Text className="text-lg font-extrabold text-ink">More practice questions</Text>
              <Text className="text-sm leading-5 text-muted">
                New questions with answers on this note, added after the ones you have. It won&apos;t repeat those.
              </Text>
            </View>
            {jobPanel}
            <McpPromptBox
              prompt={mcpQuestionsPrompt({
                folders,
                noteTitle: current.title,
                tab: addingTo({ kind: 'questions' }),
                count,
                instructions,
              })}
            />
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

            {jobPanel}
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

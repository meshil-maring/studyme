import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiOption, AiUsageLine, AiWorking, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { Button, EmptyState, Icon, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import { getFolder } from '@/data/folders';
import { createNoteTab, listNoteTabs } from '@/data/note-tabs';
import { createNote, getNote, listNotesInside } from '@/data/notes';
import { AI_AUTHOR, noteForAi } from '@/lib/ai';
import { MAX_TABS_PER_NOTE } from '@/lib/note-tabs';
import { folderSource, formatLabel, SUMMARY_FORMATS, SUMMARY_LENGTHS, summaryTitle } from '@/lib/summaries';
import { AiRequestError, runAi, type SummaryFormat, type SummaryLength } from '@/services/ai-api';

/** What is being summarised: one note, or a folder's notes put together. */
type Source = {
  kind: 'note' | 'folder';
  id: string;
  title: string;
  text: string;
  /** Where a summary saved as a note goes. */
  folderId: string | null;
  /** Folders: notes put in, and notes with text. */
  included?: number;
  total?: number;
  /** Notes: how many tabs it has (at most MAX_TABS_PER_NOTE). */
  tabs?: number;
  /** Notes: handwritten, so the AI types it out before it can be summarized. */
  handwritten?: boolean;
};

type Result = { format: SummaryFormat; length: SummaryLength; body: string; cached: boolean };

/**
 * The smart summarizer: a note or a folder (chapter) as a quick or detailed summary, exam notes,
 * key points, definitions or last-minute revision notes, checked before it is saved as a new note
 * (or as a tab on the note). URL: /summarize?noteId=… or /summarize?folderId=…
 */
export default function SummarizeScreen() {
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Summarize' }} />
      <AiGate>
        <Summarize />
      </AiGate>
    </View>
  );
}

function Summarize() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const updateUsage = useUpdateAiUsage();
  const params = useLocalSearchParams<{ noteId?: string; folderId?: string }>();

  const [source, setSource] = useState<Source | null | undefined>(undefined); // undefined = loading
  const [format, setFormat] = useState<SummaryFormat>('quick');
  const [length, setLength] = useState<SummaryLength>('medium');
  const [instructions, setInstructions] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    (async (): Promise<Source | null> => {
      if (params.noteId) {
        const note = await getNote(db, params.noteId);
        if (!note) return null;
        const tabs = await listNoteTabs(db, note.id);
        return {
          kind: 'note',
          id: note.id,
          title: note.title,
          text: noteForAi(note),
          folderId: note.folderId,
          tabs: tabs.length,
          handwritten: note.style === 'handwritten',
        };
      }
      if (params.folderId) {
        const folder = await getFolder(db, params.folderId);
        if (!folder) return null;
        const joined = folderSource(await listNotesInside(db, folder.id));
        return { kind: 'folder', id: folder.id, title: folder.name, text: joined.text, folderId: folder.id, included: joined.included, total: joined.total };
      }
      return null;
    })().then((found) => {
      if (live) setSource(found);
    });
    return () => {
      live = false;
    };
  }, [db, params.noteId, params.folderId]);

  if (source === undefined) return null;
  if (source === null) return <EmptyState icon="document-outline" title="Nothing to summarize" text="The note or folder may have been deleted." />;
  if (!source.text) {
    const { id, handwritten } = source;
    return handwritten ? (
      <EmptyState
        icon="brush-outline"
        title="Type it out first"
        text="The summarizer reads typed text, and this note is handwritten. The AI can type out your handwriting for you."
        action={
          <Button
            label="Type it with AI"
            icon="sparkles"
            onPress={() => router.replace({ pathname: '/handwriting-ai', params: { noteId: id, from: 'ai' } })}
          />
        }
      />
    ) : (
      <EmptyState
        icon="document-text-outline"
        title={source.kind === 'folder' ? 'No typed notes here' : 'Nothing to summarize yet'}
        text="The summarizer reads typed text. To use a handwritten note, type it out with AI first: it's in the note's ⋮ menu."
      />
    );
  }
  const current = source;

  async function run(fresh = false) {
    if (working) return;
    setWorking(true);
    setError(null);
    try {
      const { usage, cached, body } = await runAi(
        'summarize',
        {
          title: current.title,
          body: current.text,
          format,
          length,
          source: current.kind,
          instructions: instructions.trim() || undefined,
        },
        { fresh },
      );
      updateUsage(usage);
      setResult({ format, length, body, cached: Boolean(cached) });
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  async function save(work: () => Promise<void>) {
    if (saving) return;
    setSaving(true);
    try {
      await work();
    } catch {
      setSaving(false);
      setError('Could not save. Please try again.');
    }
  }

  const saveAsNote = () =>
    save(async () => {
      const id = await createNote(db, current.folderId, {
        title: summaryTitle(current.title, result!.format),
        style: 'plain',
        body: result!.body,
        createdBy: AI_AUTHOR,
      });
      router.replace({ pathname: '/note/[id]', params: { id } });
    });

  const saveAsTab = () =>
    save(async () => {
      const keyPoints = result!.format === 'key_points';
      await createNoteTab(db, current.id, {
        kind: keyPoints ? 'key_points' : 'custom',
        title: formatLabel(result!.format),
        body: result!.body,
        createdBy: AI_AUTHOR,
      });
      router.back();
    });

  const canTab = current.kind === 'note' && (current.tabs ?? 0) < MAX_TABS_PER_NOTE;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView
        className="flex-1"
        contentContainerClassName="w-full max-w-2xl self-center gap-3 px-4 pb-8 pt-2"
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row items-center gap-2 rounded-2xl bg-primary-soft px-3 py-2.5">
          <Icon name={current.kind === 'folder' ? 'folder-outline' : 'document-text-outline'} size={20} color={colors.primary} />
          <Text className="flex-1 text-sm text-ink" numberOfLines={2}>
            <Text className="font-semibold">{current.title || 'Untitled'}</Text>
            {current.kind === 'folder'
              ? current.included === current.total
                ? ` · ${current.total} ${current.total === 1 ? 'note' : 'notes'}`
                : ` · the first ${current.included} of ${current.total} notes (the rest is too long for one summary)`
              : ''}
          </Text>
        </View>

        {working ? (
          <AiWorking label={`Writing the ${formatLabel(format).toLowerCase()}…`} action="summarize" />
        ) : result ? (
          <>
            <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
              <Icon name="eye-outline" size={22} color={colors.calm} />
              <Text className="flex-1 text-sm leading-5 text-ink">
                {result.cached
                  ? 'The same summary you got earlier (no AI credits used). Tap Regenerate for a new one. '
                  : 'Check it before you save it. '}
                AI can make mistakes.
              </Text>
            </View>
            <View className="gap-2 rounded-3xl border border-line bg-card p-4" testID="summary">
              <Text className="text-xs font-bold uppercase text-muted">{formatLabel(result.format)}</Text>
              <RichText text={result.body} />
            </View>
            <Pressable onPress={() => setResult(null)} accessibilityRole="button" className="items-center py-2">
              <Text className="text-sm font-semibold text-primary">Choose another format</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text className="mt-2 px-1 text-lg font-extrabold text-ink">What kind of summary?</Text>
            {SUMMARY_FORMATS.map((option) => (
              <AiOption
                key={option.format}
                icon={option.icon}
                label={option.label}
                hint={option.hint}
                selected={format === option.format}
                onPress={() => setFormat(option.format)}
              />
            ))}
            <View className="mt-2 gap-3 rounded-3xl border border-line bg-surface p-3">
              <View className="gap-1.5">
                <Text className="px-1 text-sm font-bold text-ink">Length</Text>
                <Chips label="Length" options={SUMMARY_LENGTHS.map((l) => ({ value: l.length, label: l.label }))} value={length} onChange={setLength} />
              </View>
              <AiField
                label="Anything else? (optional)"
                value={instructions}
                onChange={setInstructions}
                placeholder="e.g. Focus on formulas, or explain for Class 10"
                multiline
                maxLength={1000}
              />
            </View>
          </>
        )}
        {error ? <AiErrorBox message={error} /> : null}
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl gap-2 self-center">
          {result && !working ? (
            <>
              <Button label="Save as a new note" icon="document-outline" variant="cta" disabled={saving} onPress={saveAsNote} />
              {canTab ? (
                <Button label="Add as a tab on this note" icon="albums-outline" variant="secondary" disabled={saving} onPress={saveAsTab} />
              ) : null}
              <Button label="Regenerate" icon="refresh" variant="secondary" disabled={saving} onPress={() => void run(true)} />
            </>
          ) : (
            <Button label={working ? 'Working…' : 'Summarize'} icon="sparkles" variant="cta" disabled={working} onPress={() => void run()} />
          )}
          <AiUsageLine />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

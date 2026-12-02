import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiUsageLine, AiWorking, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { FolderPicker } from '@/components/notes/folder-picker';
import { Button, Icon, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import { getFolderPath } from '@/data/folders';
import { createNote } from '@/data/notes';
import { AI_AUTHOR, NOTE_LENGTHS } from '@/lib/ai';
import { AiRequestError, runAi, type NoteLength } from '@/services/ai-api';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

type Draft = { title: string; body: string };

/**
 * The AI writes a study note on a topic, or from text the student pastes; they check it and save
 * it into a folder. URL: /ai-note[?folderId=…]
 */
export default function AiNoteScreen() {
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Make a note with AI' }} />
      <AiGate>
        <MakeNote />
      </AiGate>
    </View>
  );
}

function MakeNote() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const updateUsage = useUpdateAiUsage();
  const params = useLocalSearchParams<{ folderId?: string }>();

  const [topic, setTopic] = useState('');
  const [source, setSource] = useState('');
  const [showSource, setShowSource] = useState(false);
  const [level, setLevel] = useState('');
  const [length, setLength] = useState<NoteLength>('medium');
  const [instructions, setInstructions] = useState('');
  const [folderId, setFolderId] = useState<string | null>(params.folderId ?? null);
  const [folderLabel, setFolderLabel] = useState('Notes (top level)');
  const [pickingFolder, setPickingFolder] = useState(false);

  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    getFolderPath(db, folderId).then((path) => {
      if (live) setFolderLabel(path.length ? path.map((f) => f.name).join(' › ') : 'Notes (top level)');
    });
    return () => {
      live = false;
    };
  }, [db, folderId]);

  const canWrite = (topic.trim().length > 0 || source.trim().length > 0) && !working;

  async function write() {
    if (!canWrite) return;
    setWorking(true);
    setError(null);
    try {
      const result = await runAi('make_note', {
        topic: topic.trim(),
        source: source.trim() || undefined,
        level: level.trim() || undefined,
        length,
        instructions: instructions.trim() || undefined,
      });
      updateUsage(result.usage);
      setDraft({ title: result.title, body: result.body });
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  async function save() {
    if (!draft || saving) return;
    setSaving(true);
    try {
      const id = await createNote(db, folderId, {
        title: draft.title.trim() || topic.trim() || 'New note',
        style: 'plain',
        body: draft.body,
        createdBy: AI_AUTHOR,
      });
      router.replace({ pathname: '/note/[id]', params: { id } });
    } catch {
      setSaving(false);
      setError('Could not save the note. Please try again.');
    }
  }

  const footer = draft ? (
    <View className="flex-row gap-2">
      <Button label="Try again" icon="refresh" variant="secondary" disabled={working || saving} onPress={write} className="flex-1" />
      <Button label={saving ? 'Saving…' : 'Save note'} icon="checkmark" variant="cta" disabled={working || saving} onPress={save} className="flex-1" />
    </View>
  ) : (
    <Button label={working ? 'Writing…' : 'Write my note'} icon="sparkles" variant="cta" disabled={!canWrite} onPress={write} />
  );

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView
        className="flex-1"
        contentContainerClassName="w-full max-w-2xl self-center gap-4 px-4 pb-8 pt-2"
        keyboardShouldPersistTaps="handled"
      >
        {working ? (
          <AiWorking label={draft ? 'Writing it again…' : 'Writing your note…'} />
        ) : draft ? (
          <>
            <View className="flex-row items-start gap-3 rounded-2xl bg-primary-soft p-4">
              <Icon name="eye-outline" size={22} color={colors.primary} />
              <Text className="flex-1 text-sm leading-5 text-ink">
                Check the note before saving it: AI can make mistakes. You can edit it any time after saving.
              </Text>
            </View>
            <TextInput
              value={draft.title}
              onChangeText={(title) => setDraft({ ...draft, title })}
              accessibilityLabel="Note title"
              style={NO_WEB_FOCUS_RING}
              className="rounded-xl border border-line bg-card px-3 py-2.5 text-xl font-bold text-ink"
            />
            <View className="rounded-3xl border border-line bg-card p-4">
              <RichText text={draft.body} />
            </View>
            <Pressable onPress={() => setDraft(null)} accessibilityRole="button" className="items-center py-2">
              <Text className="text-sm font-semibold text-primary">Change what to write</Text>
            </Pressable>
          </>
        ) : (
          <>
            <AiField
              label="Topic"
              value={topic}
              onChange={setTopic}
              placeholder="e.g. Photosynthesis, The French Revolution, Ohm's law"
              maxLength={300}
            />
            {showSource ? (
              <AiField
                label="Make it from this text"
                hint="Paste a textbook page or your rough notes. The note will stick to what it says."
                value={source}
                onChange={setSource}
                placeholder="Paste text here"
                multiline
                maxLength={100000}
              />
            ) : (
              <Pressable
                onPress={() => setShowSource(true)}
                accessibilityRole="button"
                className="flex-row items-center gap-2 rounded-2xl border border-dashed border-primary px-4 py-3 active:bg-primary-soft"
              >
                <Icon name="clipboard-outline" size={20} color={colors.primary} />
                <Text className="flex-1 text-sm font-semibold text-primary">Make it from text you paste (optional)</Text>
              </Pressable>
            )}
            <AiField label="Level (optional)" value={level} onChange={setLevel} placeholder="e.g. Class 10, A-level, university" maxLength={100} />
            <View className="gap-1.5">
              <Text className="px-1 text-sm font-bold text-ink">Length</Text>
              <Chips label="Length" options={NOTE_LENGTHS.map((l) => ({ value: l.length, label: l.label }))} value={length} onChange={setLength} />
            </View>
            <AiField
              label="Anything else? (optional)"
              value={instructions}
              onChange={setInstructions}
              placeholder="e.g. Add a labelled diagram, focus on exam questions"
              multiline
              maxLength={1000}
            />
            <View className="gap-1.5">
              <Text className="px-1 text-sm font-bold text-ink">Save in</Text>
              <Pressable
                onPress={() => setPickingFolder(true)}
                accessibilityRole="button"
                accessibilityLabel={`Folder: ${folderLabel}. Change`}
                className="flex-row items-center gap-3 rounded-xl border border-line bg-card px-3 py-3 active:bg-surface"
              >
                <Icon name="folder-outline" size={20} color={colors.primary} />
                <Text className="flex-1 text-base text-ink" numberOfLines={1}>
                  {folderLabel}
                </Text>
                <Text className="text-sm font-semibold text-primary">Change</Text>
              </Pressable>
            </View>
          </>
        )}
        {error ? <AiErrorBox message={error} /> : null}
      </ScrollView>

      <View className="gap-2 border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl gap-2 self-center">
          {footer}
          <AiUsageLine />
        </View>
      </View>

      <FolderPicker
        visible={pickingFolder}
        title="Save the note in"
        currentFolderId={folderId}
        movingFolderIds={[]}
        onPick={(id) => {
          setFolderId(id);
          setPickingFolder(false);
        }}
        onClose={() => setPickingFolder(false)}
      />
    </KeyboardAvoidingView>
  );
}

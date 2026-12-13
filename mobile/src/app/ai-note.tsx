import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiUsageLine, AiWorking, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { ExternalAiNote } from '@/components/ai/external-ai-note';
import { FolderPicker } from '@/components/notes/folder-picker';
import { Button, Icon, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import { getFolderPath } from '@/data/folders';
import { createNote } from '@/data/notes';
import { AI_AUTHOR, NOTE_LENGTHS } from '@/lib/ai';
import { AiRequestError, runAi, type NoteLength } from '@/services/ai-api';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

type Draft = { title: string; body: string };

/** Ready-made prompts a student can tap to see what a good request looks like. */
const NOTE_PROMPT_EXAMPLES: { chip: string; topic: string; level: string; instructions: string }[] = [
  {
    chip: 'Photosynthesis',
    topic: 'Photosynthesis',
    level: 'Class 10',
    instructions: 'Explain the light and dark reactions step by step, include the word equation and 3 likely exam questions.',
  },
  {
    chip: 'French Revolution',
    topic: 'Causes of the French Revolution',
    level: 'A-level',
    instructions: 'Group the causes into social, economic and political, with key dates and one example for each.',
  },
  {
    chip: "Ohm's law",
    topic: "Ohm's law and resistance in circuits",
    level: 'Class 9',
    instructions: 'Use simple language, show the formula with units and add two worked examples.',
  },
];

/**
 * The AI writes a study note on a topic, or from text the student pastes; they check it and save
 * it into a folder. URL: /ai-note[?folderId=…]
 */
export default function AiNoteScreen() {
  const colors = useColors();
  const { folderId } = useLocalSearchParams<{ folderId?: string }>();
  const [tab, setTab] = useState<'studyme' | 'external'>('studyme');
  const tabs = [
    { id: 'studyme', label: 'StudyMe AI', icon: 'sparkles' },
    { id: 'external', label: 'ChatGPT or Claude', icon: 'chatbubble-ellipses-outline' },
  ] as const;
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Make a note with AI' }} />
      <View className="w-full max-w-2xl self-center px-4 pb-2 pt-2">
        <View className="flex-row rounded-full bg-surface p-1" accessibilityRole="tablist">
          {tabs.map((t) => {
            const on = tab === t.id;
            return (
              <Pressable
                key={t.id}
                onPress={() => setTab(t.id)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                className={`h-10 flex-1 flex-row items-center justify-center gap-1.5 rounded-full ${on ? 'bg-primary' : 'active:bg-line'}`}
              >
                <Icon name={t.icon} size={16} color={on ? colors.white : colors.muted} />
                <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-muted'}`} numberOfLines={1}>
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {tab === 'studyme' ? (
        <AiGate>
          <MakeNote />
        </AiGate>
      ) : (
        <ExternalAiNote folderId={folderId ?? null} />
      )}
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
  const [showMore, setShowMore] = useState(false);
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
          <AiWorking label={draft ? 'Writing it again…' : 'Writing your note…'} action="make_note" />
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
            {!topic.trim() && !source.trim() ? (
              // Small chips, not cards: an idea to start from without filling the screen.
              <View className="-mt-1 flex-row flex-wrap items-center gap-2 px-1">
                <Text className="text-sm text-muted">Try:</Text>
                {NOTE_PROMPT_EXAMPLES.map((ex) => (
                  <Pressable
                    key={ex.chip}
                    onPress={() => {
                      setTopic(ex.topic);
                      setLevel(ex.level);
                      setInstructions(ex.instructions);
                      setShowMore(true); // so they can see the whole example prompt
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Use example: ${ex.topic}`}
                    className="flex-row items-center gap-1 rounded-full bg-surface px-3 py-1.5 active:bg-line"
                  >
                    <Icon name="bulb-outline" size={14} color={colors.primary} />
                    <Text className="text-sm font-semibold text-ink">{ex.chip}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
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
                hitSlop={6}
                className="flex-row items-center gap-2 self-start px-1"
              >
                <Icon name="clipboard-outline" size={18} color={colors.primary} />
                <Text className="text-sm font-semibold text-primary">Or make it from text you paste</Text>
              </Pressable>
            )}
            {/* Level, length and extra wishes are optional, so they stay folded away until wanted. */}
            <Pressable
              onPress={() => setShowMore(!showMore)}
              accessibilityRole="button"
              accessibilityState={{ expanded: showMore }}
              className="flex-row items-center gap-2 rounded-xl px-1 py-2 active:bg-surface"
            >
              <Icon name="options-outline" size={18} color={colors.muted} />
              <Text className="flex-1 text-sm font-bold text-ink">More options</Text>
              {!showMore ? (
                <Text className="text-sm text-muted" numberOfLines={1}>
                  {[level.trim(), NOTE_LENGTHS.find((l) => l.length === length)?.label].filter(Boolean).join(' · ')}
                </Text>
              ) : null}
              <Icon name={showMore ? 'chevron-up' : 'chevron-down'} size={18} color={colors.muted} />
            </Pressable>
            {showMore ? (
              <View className="-mt-2 gap-4">
                <AiField label="Level" value={level} onChange={setLevel} placeholder="e.g. Class 10, A-level, university" maxLength={100} />
                <View className="gap-1.5">
                  <Text className="px-1 text-sm font-bold text-ink">Length</Text>
                  <Chips label="Length" options={NOTE_LENGTHS.map((l) => ({ value: l.length, label: l.label }))} value={length} onChange={setLength} />
                </View>
                <AiField
                  label="Anything else?"
                  value={instructions}
                  onChange={setInstructions}
                  placeholder="e.g. Add a labelled diagram, focus on exam questions"
                  multiline
                  maxLength={1000}
                />
              </View>
            ) : null}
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

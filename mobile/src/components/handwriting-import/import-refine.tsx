import { useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiWorking, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { OptionRow } from '@/components/handwriting-import/import-parts';
import { Button, Icon, IconButton, useColors } from '@/components/ui';
import { NoteImageProvider, RichText } from '@/components/ui/rich-text';
import { ENHANCE_OPTIONS } from '@/lib/ai';
import { MAX_REFINE_CHARS } from '@/lib/handwriting-import';
import { AiRequestError, runAi, type EnhanceMode } from '@/services/ai-api';

// Refining an imported note with AI before it is saved (components/handwriting-import/import-review.tsx):
// the same ways to improve a note as the note's AI assistant (enhance_note), in a sheet opened from
// Refine beside Save note. The AI version is shown to check and edit, and saved only if the student
// keeps it; the pages stay as they were checked, so the student can go back to them.

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

/** What the AI made of the note. */
export type Refined = {
  /** Its text, the drawings still ":::image drawing-…" lines (lib/handwriting-import.ts refineSource). */
  text: string;
  /** The pages it was made from: changed since, the note is saved from the pages until the student says otherwise. */
  basis: string;
  mode: EnhanceMode;
  /** Whether the note is saved from it. */
  use: boolean;
};

/** Words still to check stand out in the preview, as they do on the pages. */
const markUnread = (text: string) => text.replace(/\[\?\]/g, '==[?]==');

export function RefineSheet({
  visible,
  onClose,
  editing,
  onEditing,
  title,
  source,
  basis,
  refined,
  unchecked,
  preview,
  renderImage,
  onRefined,
  onBusy,
}: {
  visible: boolean;
  onClose: () => void;
  /** Editing the AI version's text (opened from Edit beside Save note while it is the one saved). */
  editing: boolean;
  onEditing: (on: boolean) => void;
  title: string;
  /** The note as the pages make it (refineSource): what the AI refines. */
  source: string;
  /** What the pages are now (compared with `refined.basis`). */
  basis: string;
  refined: Refined | null;
  /** Words on the pages still marked: unsure or unreadable. */
  unchecked: number;
  /** The note as it would be saved from a text like `source`, with its drawings, to show. */
  preview: (text: string) => string;
  renderImage: (ref: string) => ReactNode;
  onRefined: (refined: Refined | null) => void;
  /** While the AI works: the note can't be saved, or it would be saved without what is coming. */
  onBusy: (busy: boolean) => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const updateUsage = useUpdateAiUsage();
  // Kept here, outside the Modal's content, so closing the sheet keeps what was chosen.
  const [mode, setMode] = useState<EnhanceMode>('improve');
  const [instructions, setInstructions] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<'ai' | 'before'>('ai');

  const option = ENHANCE_OPTIONS.find((o) => o.mode === mode) ?? ENHANCE_OPTIONS[0];
  const custom = mode === 'custom';
  const tooLong = source.length > MAX_REFINE_CHARS;
  const stale = refined !== null && refined.basis !== basis;
  const usedLabel = refined ? (ENHANCE_OPTIONS.find((o) => o.mode === refined.mode)?.label ?? 'Refined') : '';

  async function run() {
    if (working || tooLong || (custom && !instructions.trim())) return;
    setWorking(true);
    onBusy(true);
    onEditing(false);
    setError(null);
    try {
      const answer = await runAi('enhance_note', {
        title: title.trim(),
        body: source,
        mode,
        instructions: instructions.trim() || undefined,
      });
      updateUsage(answer.usage);
      setShown('ai');
      onRefined({ text: answer.body, basis, mode, use: true });
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
      onBusy(false);
    }
  }

  let content: ReactNode;
  let action: ReactNode = null;
  if (working) {
    content = (
      <>
        <AiWorking label="Refining your note…" action="enhance_note" />
        <Text className="px-1 text-center text-xs leading-4 text-muted">You can close this: it carries on, and Refine shows when it&apos;s done.</Text>
      </>
    );
  } else if (refined && editing) {
    content = (
      <>
        <Text className="px-1 text-xs leading-4 text-muted">
          Lines like :::image drawing-1-1 are your drawings: keep them where they go. [?] is a word still to check.
        </Text>
        <TextInput
          value={refined.text}
          onChangeText={(text) => onRefined({ ...refined, text })}
          multiline
          textAlignVertical="top"
          accessibilityLabel="Text of the AI version"
          style={NO_WEB_FOCUS_RING}
          className="min-h-64 rounded-xl border border-line bg-card px-3 py-2.5 text-base text-ink"
        />
      </>
    );
    action = <Button label="Done editing" icon="checkmark" onPress={() => onEditing(false)} />;
  } else if (refined) {
    content = (
      <>
        {stale ? (
          <View className="gap-2 rounded-2xl bg-surface p-3">
            <Text className="text-sm leading-5 text-ink">
              You changed your pages after the AI refined them, so the note will be saved from your pages. Refine it again to
              include your changes.
            </Text>
            <Button label="Refine again" icon="sparkles" variant="secondary" onPress={() => void run()} />
            <Pressable onPress={() => onRefined({ ...refined, basis, use: true })} accessibilityRole="button" className="items-center py-1">
              <Text className="text-sm font-semibold text-primary">Save the earlier AI version anyway</Text>
            </Pressable>
          </View>
        ) : (
          <View className="rounded-2xl bg-card px-3 py-1">
            <OptionRow
              label="Save the AI version"
              hint={refined.use ? `${usedLabel}: this is what is saved` : 'Off: your checked pages are saved as they are'}
              value={refined.use}
              onChange={(use) => onRefined({ ...refined, use })}
            />
          </View>
        )}
        <Chips
          label="Show the note"
          options={[
            { value: 'ai', label: 'AI version' },
            { value: 'before', label: 'Before' },
          ]}
          value={shown}
          onChange={setShown}
        />
        <View className="rounded-2xl border border-line bg-card p-3">
          <NoteImageProvider render={renderImage}>
            <RichText text={markUnread(preview(shown === 'ai' ? refined.text : source))} />
          </NoteImageProvider>
        </View>
        <Text className="px-1 text-xs leading-4 text-muted">AI can make mistakes: check the new version against your pages.</Text>
        <View className="flex-row gap-2">
          <Button label="Edit" icon="create-outline" variant="secondary" className="flex-1" onPress={() => onEditing(true)} />
          <Button label="Try again" icon="refresh" variant="secondary" className="flex-1" onPress={() => void run()} />
        </View>
        <Pressable
          onPress={() => {
            onRefined(null);
            setError(null);
          }}
          accessibilityRole="button"
          className="items-center py-1"
        >
          <Text className="text-sm font-semibold text-primary">Refine it another way</Text>
        </Pressable>
      </>
    );
    action = <Button label="Done" icon="checkmark" onPress={onClose} />;
  } else {
    content = (
      <>
        <Text className="px-1 text-sm leading-5 text-muted">
          Have AI polish the note before you save it. You see the new version first, and can keep yours instead.
        </Text>
        <Chips
          label="How to refine the note"
          options={ENHANCE_OPTIONS.map((o) => ({ value: o.mode, label: o.label }))}
          value={mode}
          onChange={(next) => {
            setMode(next);
            setError(null);
          }}
        />
        <Text className="px-1 text-xs text-muted">{option.hint}</Text>
        <AiField
          label={custom ? 'What should change?' : 'Anything else? (optional)'}
          value={instructions}
          onChange={setInstructions}
          placeholder={custom ? 'e.g. Turn the lists into a table' : 'e.g. Keep my headings'}
          multiline
          maxLength={1000}
        />
        {unchecked > 0 ? (
          <Text className="px-1 text-xs leading-4 text-muted">
            {unchecked === 1 ? '1 word is' : `${unchecked} words are`} still marked: the AI keeps {unchecked === 1 ? 'it' : 'them'} marked
            [?]. Check {unchecked === 1 ? 'it' : 'them'} first to have {unchecked === 1 ? 'it' : 'them'} refined too.
          </Text>
        ) : null}
        {tooLong ? (
          <Text className="px-1 text-sm leading-5 text-muted">
            This note is too long for AI to refine in one go. Save it, then improve it a part at a time from the note.
          </Text>
        ) : null}
      </>
    );
    action = tooLong ? null : (
      <Button label="Refine the note" icon="sparkles" disabled={custom && !instructions.trim()} onPress={() => void run()} />
    );
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 justify-end">
        <Pressable className="absolute inset-0 bg-black/40" onPress={onClose} accessibilityLabel="Close refine with AI" />
        <View
          className="w-full max-w-2xl self-center rounded-t-3xl bg-page"
          style={{ maxHeight: '92%', paddingBottom: Math.max(insets.bottom, 12) }}
        >
          <View className="flex-row items-center gap-2 pl-4 pr-1 pt-2">
            <Icon name="sparkles-outline" size={20} color={colors.primary} />
            <Text className="flex-1 text-lg font-bold text-ink">Refine with AI</Text>
            <IconButton icon="close" label="Close" onPress={onClose} />
          </View>
          <ScrollView className="grow-0" contentContainerClassName="gap-3 px-4 pb-3" keyboardShouldPersistTaps="handled">
            {content}
            {error ? <AiErrorBox message={error} /> : null}
          </ScrollView>
          {action ? <View className="border-t border-line px-4 pt-3">{action}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextStyle,
} from 'react-native';

import { AiErrorBox, AiInlineGate, AiUsageLine, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { MathText } from '@/components/ui/math-text';
import { Button, Icon, IconButton, plural, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import type { Note } from '@/data/types';
import { noteForAi } from '@/lib/ai';
import { replaceSelection, type ReaderSelection } from '@/lib/selection';
import { clearNoteAiJob, startAsking, useAskJob, type AskJob } from '@/services/note-ai-jobs';

// The pop-up that opens from "AI" on the reader's selection bar: the student types what they want
// done with the selected text ("make it short", "make a flashcard", "explain it"), and the AI
// works out whether to rewrite it, make flashcards from it, or answer. The request runs in the
// background (services/note-ai-jobs.ts): closing the pop-up while the AI works doesn't stop it, and
// the note shows how it is going (components/notes/note-ai-bar.tsx) and opens the pop-up again.

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

type Card = { front: string; back: string };

/** Ready-made requests, one tap each. */
export const SELECTION_SUGGESTIONS = [
  'Simplify it',
  'Make it shorter',
  'Explain it',
  'Make flashcards',
  'Expand it',
  'Add examples',
];

export function SelectionAiSheet({
  note,
  tabId = null,
  selection,
  jobId = null,
  onClose,
  onChange,
}: {
  note: Note;
  /** The note's tab the text is in; null = the note itself. */
  tabId?: string | null;
  /** The selected text; the pop-up shows while there is one. */
  selection: ReaderSelection | null;
  /** A request about it sent earlier, to open again: still being worked on, or done. */
  jobId?: number | null;
  onClose: () => void;
  /** The note with the selected text replaced, to save. */
  onChange: (next: Note) => void;
}) {
  // The request sent since the pop-up opened, if any; else the one it was opened for.
  const [sentId, setSentId] = useState<number | null>(null);
  const job = useAskJob(sentId ?? jobId);

  function close() {
    // Still being worked on: it carries on without the pop-up. Anything else has been seen.
    if (job && job.status !== 'working') clearNoteAiJob(job.id);
    setSentId(null);
    onClose();
  }

  return (
    <Modal visible={selection !== null} transparent animationType="fade" onRequestClose={close}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        className="flex-1 items-center justify-center bg-black/50 px-4 py-8"
      >
        <Pressable className="absolute inset-0" onPress={close} accessibilityLabel="Close" />
        {/* Mounted only while open, so each selection starts fresh. */}
        {selection ? (
          <SelectionAi
            note={note}
            tabId={tabId}
            selection={selection}
            job={job}
            onSent={setSentId}
            onClose={close}
            onChange={onChange}
          />
        ) : null}
      </KeyboardAvoidingView>
    </Modal>
  );
}

type AskProps = {
  note: Note;
  tabId: string | null;
  selection: ReaderSelection;
  /** What was asked, and how it is going; null before anything is. */
  job: AskJob | null;
  onSent: (jobId: number) => void;
  onClose: () => void;
  onChange: (next: Note) => void;
};

function SelectionAi(props: AskProps) {
  const { selection, job, onClose } = props;
  const colors = useColors();
  // Opened for something asked already: shown even when the AI can't be reached any more.
  const [reopened] = useState(job !== null);
  return (
    <View className="max-h-full w-full max-w-lg gap-3 rounded-3xl bg-card p-4 shadow-xl" testID="selection-ai">
      <View className="flex-row items-center gap-3">
        <View className="h-9 w-9 items-center justify-center rounded-full bg-primary-soft">
          <Icon name="sparkles" size={18} color={colors.primary} />
        </View>
        <Text className="flex-1 text-lg font-extrabold text-ink">Ask AI</Text>
        <IconButton icon="close" label="Close" onPress={onClose} />
      </View>
      <View className="rounded-xl border-l-4 border-primary bg-surface px-3 py-2">
        <Text className="text-sm leading-5 text-ink" numberOfLines={3}>
          {selection.text}
        </Text>
      </View>
      {reopened ? (
        <Ask {...props} />
      ) : (
        <AiInlineGate onLeave={onClose}>
          <Ask {...props} />
        </AiInlineGate>
      )}
    </View>
  );
}

function Ask({ note, tabId, selection, job, onSent, onClose, onChange }: AskProps) {
  const colors = useColors();
  const updateUsage = useUpdateAiUsage();
  const [request, setRequest] = useState(job?.request ?? '');
  const working = job?.status === 'working';
  const answer = job?.answer ?? null;
  /** The new version couldn't be put in the note. */
  const [notFound, setNotFound] = useState<string | null>(null);
  const error = notFound ?? job?.error ?? null;
  const [copied, setCopied] = useState(false);
  /** The student's own changes to the AI's text, while or after editing it. */
  const [draft, setDraft] = useState<string | null>(null);
  /** The same for flashcards. */
  const [draftCards, setDraftCards] = useState<Card[] | null>(null);
  const [editing, setEditing] = useState(false);

  /** Back to asking, with nothing kept from the last answer. */
  function startOver() {
    if (job) clearNoteAiJob(job.id);
    setNotFound(null);
    setCopied(false);
    setDraft(null);
    setDraftCards(null);
    setEditing(false);
  }

  function ask(text: string) {
    const wish = text.trim();
    if (!wish || working) return;
    startOver();
    setRequest(wish);
    onSent(
      startAsking(
        { noteId: note.id, tabId, selection, request: wish, title: note.title, body: noteForAi(note) || undefined },
        updateUsage,
      ),
    );
  }

  function replace(text: string) {
    const next = replaceSelection(note, selection, text);
    if (!next) {
      setNotFound("Couldn't find the selected text in the note. Copy the new version instead.");
      return;
    }
    onChange(next);
    onClose();
  }

  function copy(text: string) {
    void Clipboard.setStringAsync(text);
    setCopied(true);
  }

  function addCards(cards: Card[]) {
    onClose();
    router.push({
      pathname: '/note-cards',
      params: { noteId: note.id, cards: JSON.stringify(cards) },
    });
  }

  if (working) {
    return (
      <View className="items-center gap-2 py-6">
        <ActivityIndicator size="large" color={colors.primary} />
        <Text className="text-base font-semibold text-ink">Working on “{request}”…</Text>
        <Text className="text-center text-xs leading-4 text-muted">
          This can take up to a minute. You can close this and keep reading: the note shows when it&apos;s ready.
        </Text>
      </View>
    );
  }

  if (answer) {
    const text = answer.kind === 'flashcards' ? '' : (draft ?? answer.text);
    const cards = answer.kind === 'flashcards' ? (draftCards ?? answer.cards) : [];
    // Cards the student emptied out are left behind.
    const keptCards = cards
      .map((card) => ({ front: card.front.trim(), back: card.back.trim() }))
      .filter((card) => card.front || card.back);
    const editCard = (i: number, side: keyof Card, value: string) =>
      setDraftCards(cards.map((card, j) => (j === i ? { ...card, [side]: value } : card)));
    return (
      <>
        <Text className="text-xs font-bold uppercase text-muted">
          {answer.kind === 'rewrite'
            ? 'New version'
            : answer.kind === 'flashcards'
              ? plural(answer.cards.length, 'flashcard')
              : 'Answer'}
          {' · AI can make mistakes'}
        </Text>
        <ScrollView className="shrink rounded-2xl border border-line bg-page" contentContainerClassName="gap-3 p-3">
          {answer.kind === 'flashcards' ? (
            cards.map((card, i) =>
              editing ? (
                <View key={i} className="gap-2 rounded-xl border border-line bg-card p-3">
                  <TextInput
                    value={card.front}
                    onChangeText={(value) => editCard(i, 'front', value)}
                    placeholder="Question"
                    placeholderTextColor={colors.faint}
                    accessibilityLabel={`Card ${i + 1} question`}
                    multiline
                    textAlignVertical="top"
                    style={NO_WEB_FOCUS_RING}
                    className="rounded-lg border border-line bg-page px-2 py-1.5 text-sm font-bold text-ink"
                  />
                  <TextInput
                    value={card.back}
                    onChangeText={(value) => editCard(i, 'back', value)}
                    placeholder="Answer"
                    placeholderTextColor={colors.faint}
                    accessibilityLabel={`Card ${i + 1} answer`}
                    multiline
                    textAlignVertical="top"
                    style={NO_WEB_FOCUS_RING}
                    className="min-h-16 rounded-lg border border-line bg-page px-2 py-1.5 text-sm text-ink"
                  />
                </View>
              ) : (
                <View key={i} className="gap-1 rounded-xl border border-line bg-card p-3">
                  <MathText className="text-sm font-bold text-ink">{card.front}</MathText>
                  <RichText text={card.back} size="sm" plainMath />
                </View>
              ),
            )
          ) : editing ? (
            <TextInput
              value={text}
              onChangeText={(value) => {
                setDraft(value);
                setCopied(false);
              }}
              accessibilityLabel="Edit the AI's text"
              multiline
              autoFocus
              textAlignVertical="top"
              style={NO_WEB_FOCUS_RING}
              className="min-h-40 text-base leading-6 text-ink"
            />
          ) : (
            <RichText text={text} />
          )}
        </ScrollView>
        {answer.kind === 'rewrite' ? (
          <Button
            label="Replace selected text"
            icon="checkmark"
            variant="cta"
            disabled={!text.trim()}
            onPress={() => replace(text)}
          />
        ) : answer.kind === 'flashcards' ? (
          <Button
            label="Check and add to a deck"
            icon="add"
            variant="cta"
            disabled={keptCards.length === 0}
            onPress={() => addCards(keptCards)}
          />
        ) : null}
        <View className="flex-row gap-2">
          {answer.kind !== 'flashcards' ? (
            <Button
              label={copied ? 'Copied' : 'Copy'}
              icon={copied ? 'checkmark' : 'copy-outline'}
              variant="secondary"
              className="flex-1"
              onPress={() => copy(text)}
            />
          ) : null}
          <Button
            label={editing ? 'Done' : 'Edit'}
            icon={editing ? 'eye-outline' : 'create-outline'}
            variant="secondary"
            className="flex-1"
            onPress={() => setEditing(!editing)}
          />
          <Button
            label="Ask again"
            icon="chatbubble-ellipses-outline"
            variant="secondary"
            className="flex-1"
            onPress={startOver}
          />
        </View>
        {error ? <AiErrorBox message={error} /> : null}
        <AiUsageLine />
      </>
    );
  }

  return (
    <>
      <View className="flex-row items-end gap-2">
        <TextInput
          value={request}
          onChangeText={setRequest}
          placeholder="What should AI do? e.g. make it short, make a flashcard, explain it"
          placeholderTextColor={colors.faint}
          accessibilityLabel="What should AI do?"
          multiline
          autoFocus
          maxLength={1000}
          textAlignVertical="top"
          style={NO_WEB_FOCUS_RING}
          className="min-h-20 flex-1 rounded-2xl border border-line bg-page px-3 py-2.5 text-base text-ink"
          onKeyPress={(e) => {
            // On the web, Enter sends and Shift+Enter starts a new line.
            const key = e.nativeEvent as unknown as {
              key: string;
              shiftKey?: boolean;
            };
            if (Platform.OS === 'web' && key.key === 'Enter' && !key.shiftKey) {
              (e as unknown as { preventDefault?: () => void }).preventDefault?.();
              ask(request);
            }
          }}
        />
        <Pressable
          onPress={() => ask(request)}
          disabled={!request.trim()}
          accessibilityRole="button"
          accessibilityLabel="Send"
          className={`h-12 w-12 items-center justify-center rounded-full ${request.trim() ? 'bg-cta active:bg-cta-dark' : 'bg-line'}`}
        >
          <Icon name="arrow-up" size={22} color={request.trim() ? colors.white : colors.faint} />
        </Pressable>
      </View>
      <View className="flex-row flex-wrap gap-2">
        {SELECTION_SUGGESTIONS.map((suggestion) => (
          <Pressable
            key={suggestion}
            onPress={() => ask(suggestion)}
            accessibilityRole="button"
            className="rounded-full border border-line bg-surface px-3 py-1.5 active:bg-primary-soft"
          >
            <Text className="text-sm font-semibold text-ink">{suggestion}</Text>
          </Pressable>
        ))}
      </View>
      {error ? <AiErrorBox message={error} onRetry={() => ask(request)} /> : null}
      <AiUsageLine />
    </>
  );
}

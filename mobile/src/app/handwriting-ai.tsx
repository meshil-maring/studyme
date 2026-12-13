import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiOption, AiUsageLine, AiWorking, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { Button, EmptyState, Icon, type IconName, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import { typeOutNote } from '@/data/note-pages';
import { createNote, getNote } from '@/data/notes';
import type { Note } from '@/data/types';
import { AI_AUTHOR } from '@/lib/ai';
import { handwritingParts, joinParts, partPages, unreadWords, type HandwritingStyle } from '@/lib/handwriting-ai';
import { hasInk, inkPreviews, parseSheets } from '@/lib/ink';
import { AiRequestError, runAi } from '@/services/ai-api';
import { changeWithUndo } from '@/services/ai-edits';

const STYLES: { style: HandwritingStyle; label: string; hint: string; icon: IconName }[] = [
  { style: 'tidy', label: 'Tidy study note', hint: 'Headings and bullet points, spelling fixed. Nothing added', icon: 'sparkles-outline' },
  { style: 'exact', label: 'Word for word', hint: 'Exactly what you wrote, laid out as you did', icon: 'create-outline' },
];

/**
 * Typing out a handwritten note with AI: the AI reads the handwriting and types it, word for word or
 * as a tidy study note. The student checks it against their writing, then makes the note a typed one
 * (its handwriting stays with it, under the text) or saves the text as a new note.
 * URL: /handwriting-ai?noteId=…[&from=ai] (from=ai: opened from the AI tools, so the note opens once it is typed)
 */
export default function HandwritingAiScreen() {
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Type with AI' }} />
      <AiGate>
        <TypeHandwriting />
      </AiGate>
    </View>
  );
}

function TypeHandwriting() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const updateUsage = useUpdateAiUsage();
  const { noteId, from } = useLocalSearchParams<{ noteId: string; from?: string }>();

  const [note, setNote] = useState<Note | null | undefined>(undefined); // undefined = loading
  const [style, setStyle] = useState<HandwritingStyle>('tidy');
  const [instructions, setInstructions] = useState('');
  // A long note is read a few pages at a time: what each part came back as, and the part being read.
  const [typed, setTyped] = useState<string[]>([]);
  const [reading, setReading] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [shown, setShown] = useState<'typed' | 'writing'>('typed');
  // Leaving the screen stops the reading, so no AI credits go on pages no one will see.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    void getNote(db, noteId).then((n) => {
      if (live) setNote(n);
    });
    return () => {
      live = false;
    };
  }, [db, noteId]);

  const sheets = useMemo(() => (note?.style === 'handwritten' ? parseSheets(note.body) : []), [note]);
  const parts = useMemo(() => handwritingParts(sheets), [sheets]);
  // Pictures of the writing, to check the typed text against; drawn only when asked for.
  const pictures = useMemo(() => (shown === 'writing' ? inkPreviews(sheets) : []), [sheets, shown]);

  if (note === undefined) return null;
  if (note === null) return <EmptyState icon="document-outline" title="Note not found" text="It may have been deleted." />;
  if (note.style !== 'handwritten') {
    return (
      <EmptyState
        icon="document-text-outline"
        title="This note is typed already"
        text="Open it to read it, or to use the AI tools in its ⋮ menu."
        action={<Button label="Open the note" icon="document-text-outline" onPress={() => router.replace({ pathname: '/note/[id]', params: { id: note.id } })} />}
      />
    );
  }
  if (parts.length === 0) {
    return (
      <EmptyState
        icon="brush-outline"
        title="Nothing written yet"
        text="Write on the page first, then the AI can type it out."
        action={<Button label="Write on it" icon="brush-outline" onPress={() => router.replace({ pathname: '/note-editor', params: { noteId: note.id } })} />}
      />
    );
  }
  const current = note;
  const written = sheets.filter(hasInk).length;
  const done = typed.length === parts.length;
  const body = done ? joinParts(typed, current.title) : '';
  const unread = unreadWords(body);

  /** Reads the parts not read yet (all of them when starting `again`), one after another. */
  async function read(again: boolean) {
    if (reading !== null) return;
    const results = again ? [] : [...typed];
    setTyped(results);
    setError(null);
    setShown('typed');
    for (let i = results.length; i < parts.length; i++) {
      setReading(i);
      try {
        const answer = await runAi('read_handwriting', {
          title: current.title,
          ink: parts[i].ink,
          firstPage: parts[i].firstPage,
          pageCount: sheets.length,
          style,
          instructions: instructions.trim() || undefined,
        });
        if (!open.current) return;
        updateUsage(answer.usage);
        results.push(answer.body);
        setTyped([...results]);
      } catch (e) {
        if (!open.current) return;
        if (e instanceof AiRequestError) updateUsage(e.usage);
        setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
        break;
      }
    }
    setReading(null);
  }

  /** Back to choosing how it is typed. */
  function startOver() {
    setTyped([]);
    setError(null);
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

  const makeTyped = () =>
    saveWith(async () => {
      if (!(await changeWithUndo(db, { noteId: current.id, tabId: null }, 'ai', () => typeOutNote(db, current.id, body)))) {
        setSaving(false);
        setError("This note isn't handwritten any more, so it was left as it is. You can save the text as a new note.");
        return;
      }
      if (from === 'ai') router.replace({ pathname: '/note/[id]', params: { id: current.id } });
      else router.back();
    });

  const saveAsNewNote = () =>
    saveWith(async () => {
      const id = await createNote(db, current.folderId, {
        title: `${current.title || 'Handwritten note'} (typed)`,
        style: 'plain',
        body,
        createdBy: AI_AUTHOR,
      });
      router.replace({ pathname: '/note/[id]', params: { id } });
    });

  const working = reading !== null;
  const stopped = !working && typed.length > 0 && !done;
  const nothingFound = done && !body;

  let content;
  let footer;
  if (working) {
    content = <AiWorking label={parts.length > 1 ? `Reading ${partPages(parts[reading])} of ${sheets.length}…` : 'Reading your handwriting…'} action="read_handwriting" />;
    footer = <Button label="Working…" icon="sparkles" variant="cta" disabled onPress={() => undefined} />;
  } else if (done && !nothingFound) {
    content = (
      <>
        <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
          <Icon name="eye-outline" size={22} color={colors.calm} />
          <Text className="flex-1 text-sm leading-5 text-ink">
            Check it against your handwriting
            {unread > 0 ? `: [?] marks ${unread === 1 ? 'a word' : `${unread} words`} the AI couldn't read` : ''}. &quot;Make this a typed
            note&quot; puts the text in your note and keeps your handwriting under it. AI can make mistakes.
          </Text>
        </View>
        <Chips
          label="Show"
          options={[
            { value: 'typed', label: 'Typed' },
            { value: 'writing', label: 'My handwriting' },
          ]}
          value={shown}
          onChange={setShown}
        />
        {shown === 'typed' ? (
          <View className="rounded-3xl border border-line bg-card p-4">
            <RichText text={body} />
          </View>
        ) : (
          <View className="gap-3">
            {pictures.map((picture, i) => (
              <View key={i} className="w-full overflow-hidden rounded-xl border border-line">
                <Image
                  source={{ uri: picture.uri }}
                  contentFit="contain"
                  style={{ width: '100%', aspectRatio: picture.ratio }}
                  accessibilityLabel={`Your handwriting, page ${i + 1} of ${pictures.length}`}
                />
              </View>
            ))}
          </View>
        )}
        <Pressable onPress={startOver} accessibilityRole="button" className="items-center py-2">
          <Text className="text-sm font-semibold text-primary">Type it differently</Text>
        </Pressable>
      </>
    );
    footer = (
      <>
        <Button label="Make this a typed note" icon="checkmark" variant="cta" disabled={saving} onPress={makeTyped} />
        <Button label="Save as a new note" icon="document-outline" variant="secondary" disabled={saving} onPress={saveAsNewNote} />
        <Button label="Try again" icon="refresh" variant="secondary" disabled={saving} onPress={() => void read(true)} />
      </>
    );
  } else if (stopped) {
    // A long note stopped part way: what is typed so far is kept, so it can carry on from there.
    const last = parts[typed.length - 1];
    const upTo = last.firstPage + last.pages - 1;
    content = (
      <Text className="px-1 text-sm leading-5 text-ink">
        {upTo === 1 ? 'Page 1 is typed.' : `Pages 1–${upTo} are typed.`} Tap Carry on to read {partPages(parts[typed.length])}.
      </Text>
    );
    footer = (
      <>
        <Button label="Carry on" icon="play" variant="cta" onPress={() => void read(false)} />
        <Button label="Start again" icon="refresh" variant="secondary" onPress={startOver} />
      </>
    );
  } else {
    content = (
      <>
        {nothingFound ? (
          <AiErrorBox message="The AI didn't find anything to type besides the title. Try again, or type it differently." />
        ) : null}
        <Text className="mt-2 px-1 text-lg font-extrabold text-ink">How should it be typed?</Text>
        {STYLES.map((option) => (
          <AiOption
            key={option.style}
            icon={option.icon}
            label={option.label}
            hint={option.hint}
            selected={style === option.style}
            onPress={() => setStyle(option.style)}
          />
        ))}
        <View className="mt-2 gap-3 rounded-3xl border border-line bg-surface p-3">
          <AiField
            label="Anything else? (optional)"
            value={instructions}
            onChange={setInstructions}
            placeholder={'e.g. It\'s in Hindi, or "the arrows mean leads to"'}
            multiline
            maxLength={1000}
          />
        </View>
        <Text className="px-2 text-center text-xs leading-4 text-muted">
          The AI reads pictures of your pages. Your note stays as it is until you choose how to save the text.
        </Text>
      </>
    );
    footer = <Button label="Type it with AI" icon="sparkles" variant="cta" onPress={() => void read(true)} />;
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-3 px-4 pb-8 pt-2" keyboardShouldPersistTaps="handled">
        <View className="flex-row items-center gap-2 rounded-2xl bg-primary-soft px-3 py-2.5">
          <Icon name="brush-outline" size={20} color={colors.primary} />
          <Text className="flex-1 text-sm text-ink" numberOfLines={1}>
            <Text className="font-semibold">{current.title}</Text>
            {` · Handwritten, ${written === 1 ? '1 page' : `${written} pages`}`}
          </Text>
        </View>
        {content}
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

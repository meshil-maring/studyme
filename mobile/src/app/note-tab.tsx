import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View, type ScrollViewInstance, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, IconButton, useColors } from '@/components/ui';
import { RichTextInput } from '@/components/ui/rich-text-input';
import { createNoteTab, deleteNoteTab, listNoteTabs, updateNoteTab } from '@/data/note-tabs';
import { confirm } from '@/lib/confirm';
import {
  defaultTabTitle,
  formatQuestions,
  parseQuestions,
  TAB_KINDS,
  type NoteTab,
  type QuestionAnswer,
  type TabKind,
} from '@/lib/note-tabs';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

let counter = 0;
const newKey = () => `qa-${(counter += 1)}`;
type Draft = QuestionAnswer & { key: string };

/**
 * Adds a tab to a note, or edits one: its kind (Key points, Questions & answers or any title), its
 * title and its text, or its questions with their answers. URL: /note-tab?noteId=…[&tabId=…][&add=1]
 * (add=1: a Q&A tab opens with a new, empty question at the end, ready to write).
 */
export default function NoteTabScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const db = useSQLiteContext();
  const { noteId, tabId, add } = useLocalSearchParams<{ noteId: string; tabId?: string; add?: string }>();
  const scroll = useRef<ScrollViewInstance>(null);
  // The question added on opening (add=1): focused, and kept in view while the page lays out.
  const [newQuestion, setNewQuestion] = useState<string | null>(null);
  const [tab, setTab] = useState<NoteTab | null>(null);
  const [loaded, setLoaded] = useState(!tabId);
  const [kind, setKind] = useState<TabKind>('key_points');
  const [title, setTitle] = useState(defaultTabTitle('key_points'));
  const [body, setBody] = useState('');
  const [questions, setQuestions] = useState<Draft[]>([{ key: newKey(), question: '', answer: '' }]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!tabId) return;
    let cancelled = false;
    void listNoteTabs(db, noteId).then((tabs) => {
      if (cancelled) return;
      const found = tabs.find((t) => t.id === tabId) ?? null;
      setTab(found);
      if (found) {
        setKind(found.kind);
        setTitle(found.title);
        setBody(found.kind === 'qa' ? '' : found.body);
        const qa = parseQuestions(found.body).map((q) => ({ ...q, key: newKey() }));
        if (found.kind === 'qa') {
          const blank = { key: newKey(), question: '', answer: '' };
          setQuestions(add === '1' ? [...qa, blank] : qa.length > 0 ? qa : [blank]);
          if (add === '1') setNewQuestion(blank.key);
        }
      }
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [db, noteId, tabId, add]);

  function chooseKind(next: TabKind) {
    // The title follows the kind until the student writes their own.
    if (!title.trim() || title === defaultTabTitle(kind)) setTitle(defaultTabTitle(next));
    setKind(next);
  }

  const updateQuestion = (key: string, change: Partial<QuestionAnswer>) => {
    // Once writing starts, the page stops following the end.
    setNewQuestion(null);
    setQuestions((prev) => prev.map((q) => (q.key === key ? { ...q, ...change } : q)));
  };

  const text = kind === 'qa' ? formatQuestions(questions) : body;
  const canSave = title.trim().length > 0 && !saving;

  async function save() {
    if (!canSave) return;
    setSaving(true);
    if (tab) await updateNoteTab(db, tab.id, { title, body: text });
    else await createNoteTab(db, noteId, { kind, title, body: text });
    router.back();
  }

  async function remove() {
    if (!tab) return;
    if (!(await confirm('Delete tab?', `"${tab.title}" will be deleted. The note stays.`))) return;
    await deleteNoteTab(db, tab.id);
    router.back();
  }

  const screenTitle = tab ? 'Edit tab' : 'Add a tab';
  if (!loaded) return <Stack.Screen options={{ title: screenTitle }} />;
  if (tabId && !tab) {
    return (
      <View className="flex-1 items-center justify-center bg-page px-6">
        <Stack.Screen options={{ title: screenTitle }} />
        <Text className="text-base text-muted">This tab no longer exists.</Text>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-page">
      <Stack.Screen
        options={{
          title: screenTitle,
          headerRight: tab ? () => <IconButton icon="trash-outline" label="Delete tab" tone="danger" onPress={remove} /> : undefined,
        }}
      />
      <ScrollView
        ref={scroll}
        onContentSizeChange={() => {
          if (newQuestion) scroll.current?.scrollToEnd({ animated: false });
        }}
        className="flex-1"
        contentContainerClassName="w-full max-w-2xl self-center gap-4 px-4 pb-8 pt-3"
        keyboardShouldPersistTaps="handled"
      >
        {/* The kind is chosen once; an existing tab keeps its own. */}
        {tab ? null : (
          <View className="gap-2">
            <Text className="px-1 text-sm font-bold text-muted">Kind of tab</Text>
            {TAB_KINDS.map((option) => {
              const selected = option.kind === kind;
              return (
                <Pressable
                  key={option.kind}
                  onPress={() => chooseKind(option.kind)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  className={`flex-row items-center gap-3 rounded-2xl border p-3 ${selected ? 'border-primary bg-primary-soft' : 'border-line bg-card'}`}
                >
                  <Icon name={selected ? 'radio-button-on' : 'radio-button-off'} size={22} color={selected ? colors.primary : colors.muted} />
                  <View className="flex-1">
                    <Text className="text-base font-semibold text-ink">{option.title || 'Your own'}</Text>
                    <Text className="text-sm text-muted">{option.hint}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}

        <View className="gap-1.5">
          <Text className="px-1 text-sm font-bold text-muted">Title</Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder={kind === 'custom' ? 'e.g. Formulas' : 'Title'}
            placeholderTextColor={colors.faint}
            accessibilityLabel="Tab title"
            maxLength={60}
            style={NO_WEB_FOCUS_RING}
            className="rounded-xl bg-card px-3 py-3 text-base font-semibold text-ink"
          />
        </View>

        {kind === 'qa' ? (
          <View className="gap-3">
            {questions.map((q, i) => (
              <View key={q.key} className="gap-2 rounded-3xl border border-line bg-card p-3">
                <View className="flex-row items-center">
                  <Text className="flex-1 text-sm font-bold text-muted">Question {i + 1}</Text>
                  <IconButton
                    icon="trash-outline"
                    label={`Remove question ${i + 1}`}
                    tone="danger"
                    onPress={() => setQuestions((prev) => prev.filter((x) => x.key !== q.key))}
                  />
                </View>
                <TextInput
                  value={q.question}
                  onChangeText={(question) => updateQuestion(q.key, { question })}
                  placeholder="Question"
                  placeholderTextColor={colors.faint}
                  accessibilityLabel={`Question ${i + 1}`}
                  autoFocus={q.key === newQuestion}
                  multiline
                  style={NO_WEB_FOCUS_RING}
                  className="rounded-xl bg-primary-soft/60 px-3 py-2.5 text-base font-semibold text-ink"
                />
                <RichTextInput
                  value={q.answer}
                  onChangeText={(answer) => updateQuestion(q.key, { answer })}
                  placeholder="Answer"
                  label={`Answer ${i + 1}`}
                  compact
                />
              </View>
            ))}
            <Pressable
              onPress={() => setQuestions((prev) => [...prev, { key: newKey(), question: '', answer: '' }])}
              accessibilityRole="button"
              className="flex-row items-center justify-center gap-2 rounded-2xl border border-dashed border-primary py-3 active:bg-primary-soft"
            >
              <Icon name="add" size={22} color={colors.primary} />
              <Text className="text-base font-semibold text-primary">Add question</Text>
            </Pressable>
          </View>
        ) : (
          <RichTextInput
            value={body}
            onChangeText={setBody}
            placeholder={kind === 'key_points' ? '- The most important point\n- Another one' : 'Write this tab'}
            label={title || 'Tab text'}
          />
        )}
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl self-center">
          <Pressable
            disabled={!canSave}
            onPress={save}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSave }}
            className={`flex-row items-center justify-center gap-2 rounded-2xl py-4 ${canSave ? 'bg-cta active:bg-cta-dark' : 'bg-cta/40'}`}
          >
            <Icon name={saving ? 'hourglass-outline' : 'checkmark'} size={22} color={colors.white} />
            <Text className="text-base font-semibold text-white">{saving ? 'Saving…' : tab ? 'Save' : 'Add tab'}</Text>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

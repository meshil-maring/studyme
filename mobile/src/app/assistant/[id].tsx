import * as Clipboard from 'expo-clipboard';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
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
  type ScrollViewInstance,
  type TextStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiGate, AiUsageLine, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { FolderPicker } from '@/components/notes/folder-picker';
import { Icon, IconButton, type IconName, useColors } from '@/components/ui';
import { ActionSheet } from '@/components/ui/action-sheet';
import { RichText } from '@/components/ui/rich-text';
import { SearchBox } from '@/components/ui/search-box';
import {
  createChat,
  getChat,
  newMessageId,
  saveChatMessages,
  setChatScope,
  type ChatMessage,
  type ChatScope,
} from '@/data/assistant';
import { getFolder } from '@/data/folders';
import { createNote, getNote, listNotesInside } from '@/data/notes';
import type { Note } from '@/data/types';
import { AI_AUTHOR } from '@/lib/ai';
import { ASSISTANT_STARTERS, chatTitle, pickSources, scopeForPrompt, scopeLabel } from '@/lib/assistant';
import { AiRequestError, runAi, type ChatBasis } from '@/services/ai-api';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

/** Earlier messages sent with each question, for follow-ups (the server keeps what fits). */
const HISTORY = 40;

/**
 * A chat with the study assistant. URL: /assistant/<id>, or /assistant/new[?noteId=…|folderId=…]
 * to start one about a note or a folder (else about all the student's notes).
 */
export default function AssistantChatScreen() {
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Study assistant' }} />
      <AiGate>
        <ChatView />
      </AiGate>
    </View>
  );
}

function ChatView() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const updateUsage = useUpdateAiUsage();
  const params = useLocalSearchParams<{ id: string; noteId?: string; folderId?: string }>();
  const scroller = useRef<ScrollViewInstance>(null);

  const [chatId, setChatId] = useState<string | null>(params.id && params.id !== 'new' ? params.id : null);
  const [scope, setScope] = useState<ChatScope | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [choosing, setChoosing] = useState<'menu' | 'folder' | 'note' | null>(null);

  // Load the chat, or work out what a new one is about.
  useEffect(() => {
    let live = true;
    (async () => {
      if (chatId) {
        const chat = await getChat(db, chatId);
        if (!live) return;
        if (!chat) {
          setScope({ kind: 'all' });
          setChatId(null);
          return;
        }
        setScope(chat.scope);
        setMessages(chat.messages);
        return;
      }
      let start: ChatScope = { kind: 'all' };
      if (params.noteId) {
        const note = await getNote(db, params.noteId);
        if (note) start = { kind: 'note', id: note.id, title: note.title || 'Untitled' };
      } else if (params.folderId) {
        const folder = await getFolder(db, params.folderId);
        if (folder) start = { kind: 'folder', id: folder.id, name: folder.name };
      }
      if (live) setScope(start);
    })();
    return () => {
      live = false;
    };
    // Only when the screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db]);

  async function notesFor(about: ChatScope): Promise<Note[]> {
    if (about.kind === 'note') {
      const note = await getNote(db, about.id);
      return note ? [note] : [];
    }
    if (about.kind === 'folder') return listNotesInside(db, about.id);
    if (about.kind === 'all') return listNotesInside(db, null);
    return [];
  }

  /** Asks about the last message of `history` (the student's question), and adds the answer. */
  async function answer(history: ChatMessage[], id: string) {
    if (!scope) return;
    setWorking(true);
    setError(null);
    try {
      const questions = history.filter((m) => m.role === 'user').slice(-2);
      const picked = pickSources(scope, await notesFor(scope), questions.map((m) => m.content).join('\n'));
      const { usage, ...result } = await runAi('chat', {
        messages: history.slice(-HISTORY).map((m) => ({ role: m.role, content: m.content })),
        sources: picked.sources,
        scope: scopeForPrompt(scope),
      });
      updateUsage(usage);
      const reply: ChatMessage = {
        id: newMessageId(),
        role: 'assistant',
        content: result.answer,
        createdAt: new Date().toISOString(),
        sources: result.sources.flatMap((ref) => picked.notes.get(ref) ?? []),
        basis: result.basis,
      };
      const next = [...history, reply];
      setMessages(next);
      await saveChatMessages(db, id, next);
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  async function send(text: string) {
    const question = text.trim();
    if (!question || working || !scope) return;
    const asked: ChatMessage = { id: newMessageId(), role: 'user', content: question, createdAt: new Date().toISOString() };
    const history = [...messages, asked];
    setMessages(history);
    setInput('');
    let id = chatId;
    if (!id) {
      id = await createChat(db, scope, chatTitle(question));
      setChatId(id);
      router.setParams({ id, noteId: undefined, folderId: undefined });
    }
    await saveChatMessages(db, id, history);
    await answer(history, id);
  }

  async function changeScope(next: ChatScope) {
    setScope(next);
    setChoosing(null);
    if (chatId) await setChatScope(db, chatId, next);
  }

  async function saveAsNote(message: ChatMessage) {
    const index = messages.findIndex((m) => m.id === message.id);
    const question = messages
      .slice(0, index)
      .reverse()
      .find((m) => m.role === 'user');
    let folderId: string | null = null;
    if (scope?.kind === 'folder') folderId = scope.id;
    else if (scope?.kind === 'note') folderId = (await getNote(db, scope.id))?.folderId ?? null;
    const noteId = await createNote(db, folderId, {
      title: question ? chatTitle(question.content) : 'From the study assistant',
      style: 'plain',
      body: message.content,
      createdBy: AI_AUTHOR,
    });
    setSaved((s) => ({ ...s, [message.id]: noteId }));
  }

  function copy(message: ChatMessage) {
    void Clipboard.setStringAsync(message.content);
    setCopied(message.id);
  }

  if (!scope) return null;
  const lastQuestion = messages[messages.length - 1]?.role === 'user' ? messages[messages.length - 1] : null;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1" keyboardVerticalOffset={90}>
      {/* What the chat is about. */}
      <View className="w-full max-w-3xl flex-row items-center gap-2 self-center px-4 pt-3">
        <Text className="text-sm text-muted">About</Text>
        <Pressable
          onPress={() => setChoosing('menu')}
          accessibilityRole="button"
          accessibilityLabel={`About: ${scopeLabel(scope)}. Change`}
          className="max-w-[80%] flex-row items-center gap-1.5 rounded-full border border-line bg-card px-3 py-1.5 active:bg-surface"
        >
          <Icon name={SCOPE_ICONS[scope.kind]} size={16} color={colors.primary} />
          <Text className="shrink text-sm font-semibold text-ink" numberOfLines={1}>
            {scopeLabel(scope)}
          </Text>
          <Icon name="chevron-down" size={16} color={colors.muted} />
        </Pressable>
      </View>

      <ScrollView
        ref={scroller}
        className="flex-1"
        contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4"
        onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: true })}
        keyboardShouldPersistTaps="handled"
      >
        {messages.length === 0 ? (
          <View className="gap-3 py-6">
            <Text className="text-center text-base font-semibold text-ink">What would you like to understand?</Text>
            <Text className="text-center text-sm leading-5 text-muted">
              {scope.kind === 'none'
                ? 'Ask anything. Answers come from general knowledge.'
                : 'Answers come from your notes first, and say which note they used, or when something isn’t in your notes.'}
            </Text>
            <View className="flex-row flex-wrap justify-center gap-2 pt-2">
              {ASSISTANT_STARTERS.map((starter) => (
                <Pressable
                  key={starter}
                  onPress={() => void send(starter)}
                  accessibilityRole="button"
                  className="rounded-full border border-line bg-surface px-3 py-1.5 active:bg-primary-soft"
                >
                  <Text className="text-sm font-semibold text-ink">{starter}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}

        {messages.map((message) =>
          message.role === 'user' ? (
            <View key={message.id} className="max-w-[85%] self-end rounded-2xl rounded-br-md bg-primary-soft px-4 py-2.5">
              <Text className="text-base leading-6 text-ink" selectable>
                {message.content}
              </Text>
            </View>
          ) : (
            <View key={message.id} className="gap-3 rounded-2xl border border-line bg-card p-4" testID="assistant-answer">
              <RichText text={message.content} />
              <Basis basis={message.basis} scope={scope} />
              {message.sources && message.sources.length > 0 ? (
                <View className="flex-row flex-wrap gap-2">
                  {message.sources.map((source) => (
                    <Pressable
                      key={source.noteId}
                      onPress={() => router.push({ pathname: '/note/[id]', params: { id: source.noteId } })}
                      accessibilityRole="link"
                      accessibilityLabel={`Open note ${source.title}`}
                      className="max-w-full flex-row items-center gap-1.5 rounded-full bg-surface px-3 py-1 active:bg-primary-soft"
                    >
                      <Icon name="document-text-outline" size={14} color={colors.primary} />
                      <Text className="shrink text-xs font-semibold text-primary" numberOfLines={1}>
                        {source.title}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
              <View className="flex-row flex-wrap gap-2 border-t border-line pt-2">
                <SmallAction
                  icon={copied === message.id ? 'checkmark' : 'copy-outline'}
                  label={copied === message.id ? 'Copied' : 'Copy'}
                  onPress={() => copy(message)}
                />
                {saved[message.id] ? (
                  <SmallAction
                    icon="open-outline"
                    label="Saved · Open note"
                    onPress={() => router.push({ pathname: '/note/[id]', params: { id: saved[message.id] } })}
                  />
                ) : (
                  <SmallAction icon="document-text-outline" label="Save as note" onPress={() => void saveAsNote(message)} />
                )}
              </View>
            </View>
          ),
        )}

        {working ? (
          <View className="flex-row items-center gap-3 self-start rounded-2xl border border-line bg-card px-4 py-3">
            <ActivityIndicator color={colors.primary} />
            <Text className="text-sm text-muted">Thinking…</Text>
          </View>
        ) : null}
        {error ? (
          <AiErrorBox message={error} onRetry={lastQuestion && chatId ? () => void answer(messages, chatId) : undefined} />
        ) : null}
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-3xl gap-2 self-center">
          <View className="flex-row items-end gap-2">
            <TextInput
              value={input}
              onChangeText={setInput}
              placeholder={scope.kind === 'none' ? 'Ask anything…' : 'Ask about your notes…'}
              placeholderTextColor={colors.faint}
              accessibilityLabel="Your question"
              multiline
              maxLength={4000}
              textAlignVertical="top"
              style={NO_WEB_FOCUS_RING}
              className="max-h-32 min-h-12 flex-1 rounded-2xl border border-line bg-page px-3 py-2.5 text-base text-ink"
              onKeyPress={(e) => {
                // On the web, Enter sends and Shift+Enter starts a new line.
                const key = e.nativeEvent as unknown as { key: string; shiftKey?: boolean };
                if (Platform.OS === 'web' && key.key === 'Enter' && !key.shiftKey) {
                  (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                  void send(input);
                }
              }}
            />
            <Pressable
              onPress={() => void send(input)}
              disabled={!input.trim() || working}
              accessibilityRole="button"
              accessibilityLabel="Send"
              className={`h-12 w-12 items-center justify-center rounded-full ${input.trim() && !working ? 'bg-cta active:bg-cta-dark' : 'bg-line'}`}
            >
              <Icon name="arrow-up" size={22} color={input.trim() && !working ? colors.white : colors.faint} />
            </Pressable>
          </View>
          <AiUsageLine />
        </View>
      </View>

      <ActionSheet
        visible={choosing === 'menu'}
        title="What should the assistant use?"
        onClose={() => setChoosing(null)}
        actions={[
          { icon: 'library-outline', label: 'All my notes', tint: 'primary', onPress: () => void changeScope({ kind: 'all' }) },
          { icon: 'folder-outline', label: 'A folder…', tint: 'calm', onPress: () => setChoosing('folder') },
          { icon: 'document-text-outline', label: 'One note…', tint: 'cta', onPress: () => setChoosing('note') },
          { icon: 'globe-outline', label: 'General knowledge (no notes)', onPress: () => void changeScope({ kind: 'none' }), divider: true },
        ]}
      />
      <FolderPicker
        visible={choosing === 'folder'}
        title="Ask about a folder"
        currentFolderId={scope.kind === 'folder' ? scope.id : null}
        movingFolderIds={[]}
        onClose={() => setChoosing(null)}
        onPick={(folderId) => {
          if (!folderId) {
            void changeScope({ kind: 'all' });
            return;
          }
          void getFolder(db, folderId).then((folder) => folder && changeScope({ kind: 'folder', id: folder.id, name: folder.name }));
        }}
      />
      <NotePicker
        visible={choosing === 'note'}
        onClose={() => setChoosing(null)}
        onPick={(note) => void changeScope({ kind: 'note', id: note.id, title: note.title || 'Untitled' })}
      />
    </KeyboardAvoidingView>
  );
}

const SCOPE_ICONS: Record<ChatScope['kind'], IconName> = {
  all: 'library-outline',
  folder: 'folder-outline',
  note: 'document-text-outline',
  none: 'globe-outline',
};

/** Where an answer came from, so the student can tell their notes from general knowledge. */
function Basis({ basis, scope }: { basis?: ChatBasis; scope: ChatScope }) {
  const colors = useColors();
  if (!basis) return null;
  const shown: Record<ChatBasis, { icon: IconName; text: string; color: string } | null> = {
    notes: { icon: 'checkmark-circle-outline', text: 'From your notes', color: colors.calm },
    mixed: { icon: 'git-merge-outline', text: 'From your notes, plus general knowledge', color: colors.primary },
    // Asked with no notes on purpose: nothing to point out.
    general: scope.kind === 'none' ? null : { icon: 'globe-outline', text: 'General knowledge, not from your notes', color: colors.muted },
    not_found: { icon: 'alert-circle-outline', text: 'Not found in your notes', color: colors.warning },
  };
  const info = shown[basis];
  if (!info) return null;
  return (
    <View className="flex-row items-center gap-1.5" accessible accessibilityLabel={info.text}>
      <Icon name={info.icon} size={16} color={info.color} />
      <Text className="text-xs font-semibold" style={{ color: info.color }}>
        {info.text}
      </Text>
    </View>
  );
}

function SmallAction({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      className="flex-row items-center gap-1.5 rounded-full px-2.5 py-1.5 active:bg-surface"
    >
      <Icon name={icon} size={16} color={colors.muted} />
      <Text className="text-sm font-semibold text-muted">{label}</Text>
    </Pressable>
  );
}

/** Pick one note: the most recent first, or search by title. */
function NotePicker({
  visible,
  onClose: close,
  onPick,
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (note: Note) => void;
}) {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const [notes, setNotes] = useState<Note[]>([]);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (visible) void listNotesInside(db, null).then(setNotes);
  }, [db, visible]);

  // Each time it opens, the search starts empty.
  const onClose = () => {
    setQuery('');
    close();
  };

  const q = query.trim().toLowerCase();
  const shown = (q ? notes.filter((n) => n.title.toLowerCase().includes(q)) : notes).slice(0, 50);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable className="flex-1 bg-black/40" onPress={onClose} accessibilityLabel="Close" />
      <View className="max-h-[75%] gap-3 rounded-t-3xl bg-card p-4" style={{ paddingBottom: insets.bottom + 16 }}>
        <View className="flex-row items-center">
          <Text className="flex-1 text-lg font-extrabold text-ink">Ask about one note</Text>
          <IconButton icon="close" label="Close" onPress={onClose} />
        </View>
        <SearchBox value={query} onChangeText={setQuery} placeholder="Search note titles" compact />
        <ScrollView keyboardShouldPersistTaps="handled">
          {shown.length === 0 ? <Text className="py-6 text-center text-sm text-muted">No notes found.</Text> : null}
          {shown.map((note) => (
            <Pressable
              key={note.id}
              onPress={() => {
                setQuery('');
                onPick(note);
              }}
              accessibilityRole="button"
              className="flex-row items-center gap-3 rounded-xl px-2 py-3 active:bg-surface"
            >
              <Icon name="document-text-outline" size={20} color={colors.primary} />
              <Text className="flex-1 text-base text-ink" numberOfLines={1}>
                {note.title || 'Untitled'}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

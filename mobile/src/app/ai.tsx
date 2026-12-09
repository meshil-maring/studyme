import { router, Stack, useFocusEffect, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiUsageLine } from '@/components/ai/ai-parts';
import { FolderPicker } from '@/components/notes/folder-picker';
import { NotePicker } from '@/components/notes/note-picker';
import { Button, Icon, type IconName, useColors } from '@/components/ui';
import { ActionSheet } from '@/components/ui/action-sheet';
import { listChats, type Chat } from '@/data/assistant';
import { scopeLabel } from '@/lib/assistant';
import { useOptionalAccount } from '@/providers/account-context';

// 'summarize' and 'handwriting' ask which note (or folder) first.
type Tool = { icon: IconName; title: string; detail: string; open: Href | 'summarize' | 'handwriting' };

/** The AI tools, by what they help with. Each also has a shortcut where it is used (a note, a deck…). */
const GROUPS: { title: string; tools: Tool[] }[] = [
  {
    title: 'Understand',
    tools: [
      { icon: 'chatbubbles-outline', title: 'Study assistant', detail: 'Ask about your notes; answers say which note they used', open: '/assistant' },
      { icon: 'reader-outline', title: 'Summarize', detail: 'Quick, detailed, exam notes, definitions and more', open: 'summarize' },
    ],
  },
  {
    title: 'Test yourself',
    tools: [
      { icon: 'help-circle-outline', title: 'Make a quiz', detail: 'Six kinds of question from your notes', open: '/quiz-new' },
      { icon: 'clipboard-outline', title: 'Your quizzes', detail: 'Take them again, retry what you missed', open: '/quizzes' },
    ],
  },
  {
    title: 'Flashcards',
    tools: [
      { icon: 'fitness-outline', title: 'Flashcard coach', detail: 'Help with the cards you find hard', open: '/card-coach' },
      { icon: 'albums-outline', title: 'Cards on a topic', detail: 'Name a topic, check the cards, add them', open: { pathname: '/ai-cards', params: { mode: 'topic' } } },
    ],
  },
  {
    title: 'Write and plan',
    tools: [
      { icon: 'map-outline', title: 'Learning paths', detail: 'A roadmap, schedule and practice for any goal', open: '/paths' },
      { icon: 'create-outline', title: 'Make a note with AI', detail: 'From a topic or text you paste', open: '/ai-note' },
      { icon: 'brush-outline', title: 'Type your handwriting', detail: 'A handwritten note typed out, to check and keep', open: 'handwriting' },
      { icon: 'camera-outline', title: 'Import handwritten notes', detail: 'Photos or PDFs of your pages, typed into a note', open: '/handwriting-import' },
      { icon: 'analytics-outline', title: 'Learning insights', detail: 'Strong and weak topics, what to revise next', open: '/progress/insights' },
    ],
  },
];

/** Every AI tool in one place, with the AI credits left today and recent chats. URL: /ai */
export default function AiHubScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const account = useOptionalAccount();
  const signedIn = Boolean(account?.user);
  const [chats, setChats] = useState<Chat[]>([]);
  const [choosing, setChoosing] = useState<'menu' | 'note' | 'folder' | 'handwriting' | null>(null);

  useFocusEffect(
    useCallback(() => {
      void listChats(db).then((all) => setChats(all.slice(0, 3)));
    }, [db]),
  );

  function open(tool: Tool) {
    if (tool.open === 'summarize') setChoosing('menu');
    else if (tool.open === 'handwriting') setChoosing('handwriting');
    else router.push(tool.open);
  }

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'AI tools' }} />
      <ScrollView contentContainerClassName="w-full max-w-2xl self-center gap-5 p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <View className="gap-2 rounded-3xl bg-primary-soft p-4">
          <View className="flex-row items-center gap-3">
            <View className="h-10 w-10 items-center justify-center rounded-full bg-card">
              <Icon name="sparkles" size={20} color={colors.primary} />
            </View>
            <Text className="flex-1 text-lg font-extrabold text-ink">Study with AI</Text>
          </View>
          <Text className="text-sm leading-5 text-ink">
            It works from your own notes and cards, and you check everything before it is saved. AI can make mistakes.
          </Text>
          {signedIn ? (
            <AiUsageLine />
          ) : (
            <View className="gap-2 pt-1">
              <Text className="text-sm text-muted">These tools need a free StudyMeAI account.</Text>
              <Button label="Sign in" icon="person-circle-outline" onPress={() => router.push('/account')} />
            </View>
          )}
        </View>

        {chats.length > 0 ? (
          <View className="gap-2">
            <Text className="px-1 text-sm font-bold uppercase text-muted">Recent chats</Text>
            <View className="overflow-hidden rounded-2xl bg-card">
              {chats.map((chat, i) => (
                <Pressable
                  key={chat.id}
                  onPress={() => router.push({ pathname: '/assistant/[id]', params: { id: chat.id } })}
                  accessibilityRole="button"
                  className={`flex-row items-center gap-3 px-4 py-3 active:bg-surface ${i > 0 ? 'border-t border-line' : ''}`}
                >
                  <Icon name="chatbubble-ellipses-outline" size={18} color={colors.primary} />
                  <View className="flex-1">
                    <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
                      {chat.title || 'New chat'}
                    </Text>
                    <Text className="text-xs text-muted" numberOfLines={1}>
                      {scopeLabel(chat.scope)}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}

        {GROUPS.map((group) => (
          <View key={group.title} className="gap-2">
            <Text className="px-1 text-sm font-bold uppercase text-muted">{group.title}</Text>
            <View className="overflow-hidden rounded-2xl bg-card">
              {group.tools.map((tool, i) => (
                <Pressable
                  key={tool.title}
                  onPress={() => open(tool)}
                  accessibilityRole="button"
                  accessibilityLabel={`${tool.title}: ${tool.detail}`}
                  className={`flex-row items-center gap-3 px-4 py-3 active:bg-surface ${i > 0 ? 'border-t border-line' : ''}`}
                >
                  <View className="h-10 w-10 items-center justify-center rounded-xl bg-primary-soft">
                    <Icon name={tool.icon} size={20} color={colors.primary} />
                  </View>
                  <View className="flex-1">
                    <Text className="text-base font-semibold text-ink">{tool.title}</Text>
                    <Text className="text-xs text-muted">{tool.detail}</Text>
                  </View>
                  <Icon name="chevron-forward" size={18} color={colors.muted} />
                </Pressable>
              ))}
            </View>
          </View>
        ))}

        <Pressable onPress={() => router.push('/connect-ai')} accessibilityRole="button" className="flex-row items-center gap-3 rounded-2xl border border-line px-4 py-3 active:bg-surface">
          <Icon name="link-outline" size={20} color={colors.muted} />
          <Text className="flex-1 text-sm text-muted">Use ChatGPT or Claude instead? Connect them to your notes</Text>
          <Icon name="chevron-forward" size={18} color={colors.muted} />
        </Pressable>
      </ScrollView>

      <ActionSheet
        visible={choosing === 'menu'}
        title="What should be summarized?"
        onClose={() => setChoosing(null)}
        actions={[
          { icon: 'document-text-outline', label: 'One note…', tint: 'primary', onPress: () => setChoosing('note') },
          { icon: 'folder-outline', label: 'A folder (a whole chapter)…', tint: 'calm', onPress: () => setChoosing('folder') },
        ]}
      />
      <NotePicker
        visible={choosing === 'note'}
        title="Summarize a note"
        onClose={() => setChoosing(null)}
        onPick={(note) => {
          setChoosing(null);
          router.push({ pathname: '/summarize', params: { noteId: note.id } });
        }}
      />
      <NotePicker
        visible={choosing === 'handwriting'}
        title="Type a handwritten note"
        only={(note) => note.style === 'handwritten'}
        empty="No handwritten notes yet. To make one, choose Handwritten when you write a new note."
        onClose={() => setChoosing(null)}
        onPick={(note) => {
          setChoosing(null);
          router.push({ pathname: '/handwriting-ai', params: { noteId: note.id, from: 'ai' } });
        }}
      />
      <FolderPicker
        visible={choosing === 'folder'}
        title="Summarize a folder"
        currentFolderId={null}
        movingFolderIds={[]}
        onClose={() => setChoosing(null)}
        onPick={(folderId) => {
          setChoosing(null);
          if (folderId) router.push({ pathname: '/summarize', params: { folderId } });
        }}
      />
    </View>
  );
}

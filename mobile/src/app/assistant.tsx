import { router, Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiGate } from '@/components/ai/ai-parts';
import { Button, EmptyState, Icon, IconButton, useColors } from '@/components/ui';
import { deleteChat, listChats, type Chat } from '@/data/assistant';
import { scopeLabel } from '@/lib/assistant';
import { confirm } from '@/lib/confirm';
import { syncedAgo } from '@/lib/dates';

/** The study assistant's chats, newest first, and a way to start one. URL: /assistant */
export default function AssistantChatsScreen() {
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Study assistant' }} />
      <AiGate>
        <Chats />
      </AiGate>
    </View>
  );
}

function Chats() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const [chats, setChats] = useState<Chat[] | null>(null);

  const load = useCallback(() => {
    void listChats(db).then(setChats);
  }, [db]);
  useFocusEffect(load);

  async function remove(chat: Chat) {
    if (!(await confirm('Delete this chat?', `“${chat.title || 'Chat'}” will be deleted from all your devices.`))) return;
    await deleteChat(db, chat.id);
    load();
  }

  const start = () => router.push({ pathname: '/assistant/[id]', params: { id: 'new' } });

  if (chats === null) return null;
  if (chats.length === 0) {
    return (
      <EmptyState
        icon="chatbubbles-outline"
        title="Ask about what you're studying"
        text="The assistant explains your notes in simple words, with examples, and tells you which note each answer comes from."
        action={<Button label="New chat" icon="add" onPress={start} />}
      />
    );
  }
  return (
    <ScrollView contentContainerClassName="w-full max-w-3xl gap-3 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
      <Button label="New chat" icon="add" onPress={start} />
      <View className="overflow-hidden rounded-2xl bg-card">
        {chats.map((chat, i) => (
          <View key={chat.id} className={`flex-row items-center gap-3 pl-4 pr-2 ${i > 0 ? 'border-t border-line' : ''}`}>
            <Pressable
              onPress={() => router.push({ pathname: '/assistant/[id]', params: { id: chat.id } })}
              accessibilityRole="button"
              className="flex-1 flex-row items-center gap-3 py-3"
            >
              <Icon name="chatbubble-ellipses-outline" size={20} color={colors.primary} />
              <View className="flex-1">
                <Text className="text-base font-semibold text-ink" numberOfLines={1}>
                  {chat.title || 'New chat'}
                </Text>
                <Text className="text-xs text-muted" numberOfLines={1}>
                  {scopeLabel(chat.scope)} · {syncedAgo(chat.updatedAt)}
                </Text>
              </View>
            </Pressable>
            <IconButton icon="trash-outline" label={`Delete ${chat.title || 'chat'}`} onPress={() => void remove(chat)} />
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

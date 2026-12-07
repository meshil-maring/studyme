import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Linking, Pressable, ScrollView, Text, View } from 'react-native';

import { AiField } from '@/components/ai/ai-parts';
import { Button, Icon, useColors } from '@/components/ui';
import { getFolderPath } from '@/data/folders';
import { useAccount } from '@/providers/account';
import { useConnections } from '@/services/connections-api';

const EXAMPLE_TOPICS = ['Photosynthesis', 'French Revolution', "Ohm's law"];

/** What to ask ChatGPT or Claude, so the note lands in the right folder of the student's account. */
export function notePrompt(topic: string, level: string, folderPath: string | null): string {
  const what = topic.trim() || '[your topic]';
  const forWho = level.trim() ? ` for ${level.trim()}` : '';
  const where = folderPath ? `in my "${folderPath}" folder` : 'in my notes';
  return `Using StudyMeAI, write a clear study note on ${what}${forWho}, with headings, key terms and a short summary, and save it ${where}.`;
}

/** Which AI apps are connected to the account, or a way to connect one. */
export function ConnectionStatus() {
  const colors = useColors();
  const { user } = useAccount();
  if (!user) {
    return (
      <View className="flex-row items-center gap-3 rounded-2xl bg-primary-soft p-4">
        <Icon name="person-circle-outline" size={22} color={colors.primary} />
        <Text className="flex-1 text-sm leading-5 text-ink">Sign in, then connect ChatGPT or Claude to your account.</Text>
        <Pressable onPress={() => router.push('/account')} accessibilityRole="button" hitSlop={6}>
          <Text className="text-sm font-semibold text-primary">Sign in</Text>
        </Pressable>
      </View>
    );
  }
  return <ConnectedApps userId={user.id} />;
}

function ConnectedApps({ userId }: { userId: string }) {
  const colors = useColors();
  const { data } = useConnections(userId);
  const names = data?.connections.map((c) => c.name) ?? [];
  const connected = names.length > 0;
  return (
    <View className={`flex-row items-center gap-3 rounded-2xl p-4 ${connected ? 'bg-surface' : 'bg-primary-soft'}`}>
      <Icon name={connected ? 'checkmark-circle' : 'link-outline'} size={22} color={connected ? colors.calm : colors.primary} />
      <Text className="flex-1 text-sm leading-5 text-ink">
        {data === undefined
          ? 'Checking your connected apps…'
          : connected
            ? `Connected: ${names.join(', ')}`
            : 'Connect ChatGPT or Claude once, so it can save to your account.'}
      </Text>
      <Pressable onPress={() => router.push('/connect-ai')} accessibilityRole="button" hitSlop={6}>
        <Text className="text-sm font-semibold text-primary">{connected ? 'Manage' : 'Connect'}</Text>
      </Pressable>
    </View>
  );
}

/** The "ChatGPT or Claude" tab: build a prompt, then copy it or open it in the app. */
export function ExternalAiNote({ folderId }: { folderId: string | null }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const [topic, setTopic] = useState('');
  const [level, setLevel] = useState('');
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    getFolderPath(db, folderId).then((path) => {
      if (live) setFolderPath(path.length ? path.map((f) => f.name).join(' / ') : null);
    });
    return () => {
      live = false;
    };
  }, [db, folderId]);

  const prompt = notePrompt(topic, level, folderPath);
  const ready = topic.trim().length > 0;

  async function copy() {
    await Clipboard.setStringAsync(prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <ScrollView
      className="flex-1"
      contentContainerClassName="w-full max-w-2xl self-center gap-4 px-4 pb-8 pt-2"
      keyboardShouldPersistTaps="handled"
    >
      <ConnectionStatus />

      <AiField label="Topic" value={topic} onChange={setTopic} placeholder="e.g. Photosynthesis" maxLength={300} />
      {!topic.trim() ? (
        <View className="-mt-1 flex-row flex-wrap items-center gap-2 px-1">
          <Text className="text-sm text-muted">Try:</Text>
          {EXAMPLE_TOPICS.map((t) => (
            <Pressable
              key={t}
              onPress={() => setTopic(t)}
              accessibilityRole="button"
              accessibilityLabel={`Use example: ${t}`}
              className="flex-row items-center gap-1 rounded-full bg-surface px-3 py-1.5 active:bg-line"
            >
              <Icon name="bulb-outline" size={14} color={colors.primary} />
              <Text className="text-sm font-semibold text-ink">{t}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <AiField label="Level (optional)" value={level} onChange={setLevel} placeholder="e.g. Class 10, A-level" maxLength={100} />

      <View className="gap-1.5">
        <Text className="px-1 text-sm font-bold text-ink">Your prompt</Text>
        <Text
          selectable
          accessibilityLabel="Your prompt"
          className={`rounded-2xl border border-line bg-card p-4 text-base leading-6 ${ready ? 'text-ink' : 'text-muted'}`}
        >
          {prompt}
        </Text>
      </View>

      <Button label={copied ? 'Copied' : 'Copy prompt'} icon={copied ? 'checkmark' : 'copy-outline'} variant="cta" disabled={!ready} onPress={() => void copy()} />
      <View className="flex-row gap-2">
        <Button
          label="Open ChatGPT"
          icon="chatbubble-ellipses-outline"
          variant="secondary"
          disabled={!ready}
          onPress={() => void Linking.openURL(`https://chatgpt.com/?q=${encodeURIComponent(prompt)}`)}
          className="flex-1"
        />
        <Button
          label="Open Claude"
          icon="sparkles-outline"
          variant="secondary"
          disabled={!ready}
          onPress={() => void Linking.openURL(`https://claude.ai/new?q=${encodeURIComponent(prompt)}`)}
          className="flex-1"
        />
      </View>
      <Text className="px-1 text-center text-sm leading-5 text-muted">
        Turn on StudyMeAI in the chat first. The note shows up here on your next sync. This doesn’t use your StudyMe AI tokens.
      </Text>
    </ScrollView>
  );
}

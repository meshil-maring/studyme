import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { Button, Icon, type IconName, useColors } from '@/components/ui';
import { confirm } from '@/lib/confirm';
import { useAccount } from '@/providers/account';
import { isReachableFromInternet, MCP_URL } from '@/services/api';
import { TOOL_LABELS, useConnections, useDisconnect, type Connection } from '@/services/connections-api';

type App = { name: string; icon: IconName; steps: string[] };

// Where each app keeps custom connectors. Menu names change now and then; these match late 2026.
const APPS: App[] = [
  {
    name: 'ChatGPT',
    icon: 'chatbubble-ellipses-outline',
    steps: [
      'On chatgpt.com, open Settings → Apps & Connectors → Advanced settings and turn on Developer mode.',
      'Go back to Apps & Connectors and choose Create.',
      'Name it StudyMeAI, paste the link below as the server URL, choose OAuth, and create it.',
      'Sign in with your StudyMeAI account and tap Allow.',
      'In a chat, pick StudyMeAI from the + menu, then ask away.',
    ],
  },
  {
    name: 'Claude',
    icon: 'sparkles-outline',
    steps: [
      'On claude.ai, open Settings → Connectors and choose Add custom connector.',
      'Name it StudyMeAI, paste the link below, and add it.',
      'Choose Connect, sign in with your StudyMeAI account and tap Allow.',
      'In a chat, turn StudyMeAI on from the tools menu, then ask away.',
    ],
  },
];

const EXAMPLES = [
  'Create a 90-day Python learning path in my StudyMe account. I am a beginner and can study two hours a day, 6–8 pm. Include exercises, quizzes, projects and revision.',
  'How am I doing on my Python path? What should I revise this week?',
  'Add a module on databases to my Python path, and move tomorrow’s session to 7 am.',
  'Make a 20-card deck on the causes of World War I.',
  'Write Cornell notes on photosynthesis in Class 10 / Biology, tagged Exam.',
  'Read my note on cell structure and make flashcards from it.',
  'Which decks do I have for chemistry?',
  'My chemistry exam is on 15 January at 9:00. Put it on my StudyMe calendar and plan revision 7, 3 and 1 days before it.',
  'Remind me to study my Biology deck every weekday at 17:00.',
  'What’s on my StudyMe calendar this week?',
];

const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** The AI apps connected to the account: since when, what they may do, and Disconnect. */
function ConnectedApps({ userId }: { userId: string }) {
  const colors = useColors();
  const { data, isLoading, error, refetch } = useConnections(userId);
  const disconnect = useDisconnect(userId);
  const [failed, setFailed] = useState<string | null>(null);

  async function remove(app: Connection) {
    const ok = await confirm(
      `Disconnect ${app.name}?`,
      `${app.name} will stop being able to use your StudyMeAI account straight away. What it already made stays. You can connect it again at any time.`,
    );
    if (!ok) return;
    setFailed(null);
    disconnect.mutate(app.clientId, { onError: (e) => setFailed(e instanceof Error ? e.message : 'Could not disconnect. Please try again.') });
  }

  return (
    <View className="gap-3 rounded-3xl bg-surface p-5">
      <Text className="text-base font-bold text-ink">Connected apps</Text>
      {isLoading ? <Text className="text-sm text-muted">Checking…</Text> : null}
      {error ? (
        <View className="gap-2">
          <Text className="text-sm text-alert">Couldn’t check your connections. {error instanceof Error ? error.message : ''}</Text>
          <Button label="Try again" icon="refresh" variant="secondary" onPress={() => void refetch()} />
        </View>
      ) : null}
      {data ? (
        <Text className="text-sm text-muted">
          Account: <Text className="font-semibold text-ink">{data.account.email}</Text>
        </Text>
      ) : null}
      {data && data.connections.length === 0 ? (
        <View className="flex-row items-center gap-2">
          <Icon name="ellipse-outline" size={16} color={colors.muted} />
          <Text className="flex-1 text-sm text-muted">Not connected yet. Follow the steps below to add StudyMeAI to ChatGPT or Claude.</Text>
        </View>
      ) : null}
      {data?.connections.map((app) => (
        <View key={app.clientId} className="gap-2 rounded-2xl bg-card p-4" accessibilityLabel={`${app.name}, connected`}>
          <View className="flex-row items-center gap-2">
            <Icon name="checkmark-circle" size={20} color={colors.calm} />
            <Text className="flex-1 text-base font-bold text-ink">{app.name}</Text>
            <Text className="text-xs font-semibold text-calm">Connected</Text>
          </View>
          <Text className="text-sm text-muted">
            Connected {when(app.connectedAt)}
            {app.lastUsedAt ? ` · last used ${when(app.lastUsedAt)}` : ' · not used yet'}
          </Text>
          <Text className="text-sm font-semibold text-ink">It can:</Text>
          {app.permissions.map((p) => (
            <Text key={p} className="text-sm text-ink">
              • {p}
            </Text>
          ))}
          <Button
            label={disconnect.isPending && disconnect.variables === app.clientId ? 'Disconnecting…' : 'Disconnect'}
            icon="close-circle-outline"
            variant="secondary"
            disabled={disconnect.isPending}
            onPress={() => void remove(app)}
          />
        </View>
      ))}
      {failed ? <Text className="text-sm text-alert">{failed}</Text> : null}
      {data && data.activity.length > 0 ? (
        <View className="gap-1">
          <Text className="text-sm font-semibold text-ink">Recent activity</Text>
          {data.activity.slice(0, 8).map((a, i) => (
            <Text key={`${a.at}-${i}`} className="text-sm text-muted">
              {when(a.at)} · {a.app}: {TOOL_LABELS[a.tool] ?? a.tool.replace(/_/g, ' ')}
              {a.status === 'ok' ? '' : a.status === 'refused' ? ' (too many requests)' : ' (didn’t work)'}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** URL: /connect-ai — connect ChatGPT or Claude to make notes, flashcards and learning paths in your account. */
export default function ConnectAiScreen() {
  const colors = useColors();
  const { user } = useAccount();
  const [copied, setCopied] = useState(false);
  const reachable = isReachableFromInternet(MCP_URL);

  async function copy() {
    await Clipboard.setStringAsync(MCP_URL);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <ScrollView className="flex-1 bg-page" contentContainerClassName="w-full max-w-xl self-center p-5 gap-5">
      <View className="gap-1">
        <Text className="text-2xl font-extrabold text-ink">Connect ChatGPT or Claude</Text>
        <Text className="text-base text-muted">
          Add StudyMeAI to your AI app once. Then ask it to make flashcards, notes or a whole learning path, and they
          appear here on your next sync. It shows you a learning path before saving it, changes or deletes things only
          when you ask, and never removes your progress.
        </Text>
      </View>

      {!user ? (
        <View className="gap-3 rounded-3xl bg-primary-soft p-5">
          <Text className="text-base font-bold text-ink">Sign in first</Text>
          <Text className="text-sm text-muted">
            The AI app adds things to your StudyMeAI account, so you need one. Your guest decks and notes move into it.
          </Text>
          <Button label="Sign in or create account" icon="person-outline" onPress={() => router.push('/account')} />
        </View>
      ) : (
        <ConnectedApps userId={user.id} />
      )}

      <View className="gap-3 rounded-3xl bg-surface p-5">
        <Text className="text-base font-bold text-ink">Connector link</Text>
        <Text selectable className="rounded-xl bg-card px-4 py-3 text-base text-ink" accessibilityLabel="Connector link">
          {MCP_URL}
        </Text>
        <Button
          label={copied ? 'Copied' : 'Copy link'}
          icon={copied ? 'checkmark' : 'copy-outline'}
          variant="secondary"
          onPress={() => void copy()}
        />
        {!reachable ? (
          <View className="flex-row gap-2">
            <Icon name="warning-outline" size={20} color={colors.alert} />
            <Text className="flex-1 text-sm text-alert">
              This is a local address. ChatGPT and Claude can only reach a server on the internet with https. Put the
              server online, or open a tunnel to it (see backend/README.md, &quot;Connect an AI app&quot;).
            </Text>
          </View>
        ) : null}
      </View>

      {APPS.map((app) => (
        <View key={app.name} className="gap-3 rounded-3xl bg-surface p-5">
          <View className="flex-row items-center gap-3">
            <View className="h-10 w-10 items-center justify-center rounded-xl bg-primary">
              <Icon name={app.icon} size={20} color={colors.white} />
            </View>
            <Text className="text-lg font-bold text-ink">{app.name}</Text>
          </View>
          {app.steps.map((step, i) => (
            <View key={step} className="flex-row gap-3">
              <Text className="w-5 text-base font-bold text-primary">{i + 1}.</Text>
              <Text className="flex-1 text-base text-ink">{step}</Text>
            </View>
          ))}
        </View>
      ))}

      <View className="gap-2 rounded-3xl bg-surface p-5">
        <Text className="text-base font-bold text-ink">Things to ask</Text>
        {EXAMPLES.map((example) => (
          <Text key={example} className="text-base text-ink">
            • “{example}”
          </Text>
        ))}
        <Text className="mt-1 text-sm text-muted">
          Notes an AI writes show its name, so you can tell them apart. Learning paths it saves appear under Learning
          paths, with their sessions on your calendar, and reminders it adds on the Calendar.
        </Text>
      </View>

      <Pressable onPress={() => router.push('/help/ai-apps')} accessibilityRole="link" className="items-center py-2">
        <Text className="text-base font-semibold text-primary">More about AI apps</Text>
      </Pressable>
    </ScrollView>
  );
}

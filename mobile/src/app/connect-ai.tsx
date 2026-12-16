import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { Button, Icon, type IconName, useColors } from '@/components/ui';
import { confirm } from '@/lib/confirm';
import { useAccount } from '@/providers/account';
import { isReachableFromInternet, MCP_URL } from '@/services/api';
import { TOOL_LABELS, useConnections, useDisconnect, type Connection } from '@/services/connections-api';
import { isAddedUserEmail } from '@/lib/added-user';

type App = { name: string; icon: IconName; steps: string[]; note?: string };

// Where each app keeps custom connectors. Menu names change now and then; these match December 2026.
// **Words** in a step show in bold: the names of the buttons and menus to click.
const APPS: App[] = [
  {
    name: 'ChatGPT',
    icon: 'chatbubble-ellipses-outline',
    steps: [
      'Open a web browser, go to **https://chatgpt.com** and sign in.',
      'In the sidebar on the left, click **Plugins**. (Don’t see it? Look under **More**.)',
      'At the top right, click **Add**, then **Add custom MCP server**.',
      'Fill in the form. **Name**: StudyMe AI. **Connection**: keep **Server URL** selected and paste the connector link above. **Authentication**: OAuth. Leave the advanced OAuth settings as they are.',
      'Tick **I understand and want to continue**, then click **Create as a plugin**.',
      'Click **Continue to StudyMe AI**. A StudyMeAI page opens: sign in with the **same account (e.g. the same Gmail address)** you use in the StudyMeAI app, check it shows that email, and click **Allow**.',
      'Back in ChatGPT, start a new chat, choose **StudyMe AI** from the **+** menu, and send the test prompt below.',
    ],
    note: 'Custom MCP servers need a paid ChatGPT plan; the Free plan can’t add them.',
  },
  {
    name: 'Claude',
    icon: 'sparkles-outline',
    steps: [
      'On **https://claude.ai**, open **Settings → Connectors** and choose **Add custom connector**.',
      'Name it StudyMeAI, paste the connector link above, and add it.',
      'Choose **Connect**, sign in with the **same account (e.g. the same Gmail address)** you use in the StudyMeAI app, and tap **Allow**.',
      'In a chat, turn StudyMeAI on from the tools menu, then send the test prompt below.',
    ],
  },
];

/** A first request that tries the main note features at once: a note, its two revision tabs and a picture. */
const TEST_PROMPT =
  'Using StudyMe AI, write a note on photosynthesis in my folder "StudyMe Test". Add a Key points tab and a ' +
  'Questions & answers tab with 5 questions. Put a labelled diagram of photosynthesis in the note: a clear image ' +
  'from a public link such as Wikimedia Commons, with its source.';

const TEST_CHECKS = [
  'Notes → StudyMe Test has a note on photosynthesis, marked with the AI app’s name.',
  'The diagram shows in the note, with its caption and source. Tap it to see it full screen.',
  'Next to the note’s text are two tabs: **Key points** and **Questions & answers** (tap a question to see its answer).',
  'The folder also has a **Good to know** page with the note’s key points.',
];

/** A line of text where **words** are bold. */
function Rich({ text, className }: { text: string; className: string }) {
  return (
    <Text className={className}>
      {text.split('**').map((part, i) =>
        i % 2 === 1 ? (
          <Text key={i} className="font-bold">
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  );
}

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
      'Disconnect',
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
      {data && isAddedUserEmail(data.account.email) ? (
        <Text className="text-sm text-muted">
          <Text className="font-semibold text-ink">{data.account.name}</Text> was added to a plan and has no email or password, so
          ChatGPT and Claude can’t sign in as them. What they make goes to the account they sign in with: the main account’s.
        </Text>
      ) : data ? (
        <Text className="text-sm text-muted">
          Account: <Text className="font-semibold text-ink">{data.account.email}</Text>. When ChatGPT or Claude asks
          you to sign in, use this same account, or what it makes won’t show up here.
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
  const [copied, setCopied] = useState<'link' | 'prompt' | null>(null);
  const reachable = isReachableFromInternet(MCP_URL);

  async function copy(what: 'link' | 'prompt') {
    await Clipboard.setStringAsync(what === 'link' ? MCP_URL : TEST_PROMPT);
    setCopied(what);
    setTimeout(() => setCopied(null), 2000);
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
          label={copied === 'link' ? 'Copied' : 'Copy link'}
          icon={copied === 'link' ? 'checkmark' : 'copy-outline'}
          variant="secondary"
          onPress={() => void copy('link')}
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
              <Rich text={step} className="flex-1 text-base text-ink" />
            </View>
          ))}
          {app.note ? <Text className="text-sm text-muted">{app.note}</Text> : null}
        </View>
      ))}

      <View className="gap-3 rounded-3xl bg-surface p-5">
        <View className="flex-row items-center gap-3">
          <View className="h-10 w-10 items-center justify-center rounded-xl bg-primary">
            <Icon name="flask-outline" size={20} color={colors.white} />
          </View>
          <Text className="text-lg font-bold text-ink">Test it</Text>
        </View>
        <Text className="text-base text-ink">Once it’s connected, send this in a new chat:</Text>
        <Text selectable className="rounded-xl bg-card px-4 py-3 text-base text-ink" accessibilityLabel="Test prompt">
          {TEST_PROMPT}
        </Text>
        <Button
          label={copied === 'prompt' ? 'Copied' : 'Copy prompt'}
          icon={copied === 'prompt' ? 'checkmark' : 'copy-outline'}
          variant="secondary"
          onPress={() => void copy('prompt')}
        />
        <Text className="text-base font-bold text-ink">Then open StudyMeAI and check</Text>
        {TEST_CHECKS.map((check) => (
          <View key={check} className="flex-row gap-2">
            <Icon name="checkmark-circle-outline" size={20} color={colors.calm} />
            <Rich text={check} className="flex-1 text-base text-ink" />
          </View>
        ))}
        <Text className="text-sm text-muted">
          It arrives within about 20 seconds while the app is open. Not there yet? Tap Sync now in More → Account.
        </Text>
      </View>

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

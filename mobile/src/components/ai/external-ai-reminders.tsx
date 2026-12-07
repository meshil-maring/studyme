import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Linking, Pressable, ScrollView, Text, View } from 'react-native';

import { AiField } from '@/components/ai/ai-parts';
import { ConnectionStatus } from '@/components/ai/external-ai-note';
import { Button, Icon, useColors } from '@/components/ui';
import { calendarPrompt, phoneTimeZone, REMINDER_PROMPT_EXAMPLES } from '@/lib/calendar-plan';

/** "Try:" and example requests to tap, which fill in the request. */
export function ReminderExamples({ onPick }: { onPick: (request: string) => void }) {
  const colors = useColors();
  return (
    <View className="-mt-1 flex-row flex-wrap items-center gap-2 px-1">
      <Text className="text-sm text-muted">Try:</Text>
      {REMINDER_PROMPT_EXAMPLES.map((ex) => (
        <Pressable
          key={ex.chip}
          onPress={() => onPick(ex.request)}
          accessibilityRole="button"
          accessibilityLabel={`Use example: ${ex.chip}`}
          className="flex-row items-center gap-1 rounded-full bg-surface px-3 py-1.5 active:bg-line"
        >
          <Icon name="bulb-outline" size={14} color={colors.primary} />
          <Text className="text-sm font-semibold text-ink">{ex.chip}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * The "ChatGPT or Claude" tab of planning the Calendar: say what to be reminded of, then copy the
 * prompt or open it in the AI app, which adds the reminders through the StudyMeAI connector.
 */
export function ExternalAiReminders() {
  const [request, setRequest] = useState('');
  const [copied, setCopied] = useState(false);
  const [timeZone] = useState(phoneTimeZone);

  const prompt = calendarPrompt(request, timeZone);
  const ready = request.trim().length > 0;

  async function copy() {
    await Clipboard.setStringAsync(prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-4 px-4 pb-8 pt-2" keyboardShouldPersistTaps="handled">
      <ConnectionStatus />

      <AiField
        label="What should go on your calendar?"
        value={request}
        onChange={setRequest}
        placeholder="e.g. My history exam is on 12 March at 10:00. Plan revision before it."
        multiline
        maxLength={1000}
      />
      {!request.trim() ? <ReminderExamples onPick={setRequest} /> : null}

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

      <Button
        label={copied ? 'Copied' : 'Copy prompt'}
        icon={copied ? 'checkmark' : 'copy-outline'}
        variant="cta"
        disabled={!ready}
        onPress={() => void copy()}
      />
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
        Turn on StudyMeAI in the chat first. The reminders show up on your Calendar on the next sync, and your phone
        reminds you at their times. ChatGPT and Claude can also move, tick off or delete them when you ask. This
        doesn’t use your StudyMe AI tokens.
      </Text>
    </ScrollView>
  );
}

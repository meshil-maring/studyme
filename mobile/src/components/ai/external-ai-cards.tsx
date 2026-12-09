import * as Clipboard from "expo-clipboard";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import { useState } from "react";

import { AiField, Chips } from "@/components/ai/ai-parts";
import { ConnectionStatus } from "@/components/ai/external-ai-note";
import { Button, Icon, useColors } from "@/components/ui";
import { CARD_COUNTS } from "@/lib/ai";

/** Example prompts a student can tap, so they see what a good request for cards looks like. */
export const CARD_PROMPT_EXAMPLES: {
  chip: string;
  topic: string;
  level: string;
  instructions: string;
}[] = [
  {
    chip: "Photosynthesis",
    topic: "Photosynthesis",
    level: "Class 10",
    instructions:
      "Cover the inputs and outputs, the word equation, and where each stage happens.",
  },
  {
    chip: "French Revolution",
    topic: "The French Revolution",
    level: "A-level",
    instructions:
      "Ask about key dates, people and causes, one fact per card.",
  },
  {
    chip: "Ohm's law",
    topic: "Ohm's law",
    level: "Class 9",
    instructions:
      "Include the formula with units and a few short calculation questions.",
  },
];

const DEFAULT_ASK =
  "Keep each card short: one question on the front, the answer on the back.";

/** What to ask ChatGPT or Claude, so the cards land in this deck of the student's account. */
export function cardsPrompt(
  topic: string,
  level: string,
  count: number,
  deckName: string | null,
  instructions = "",
): string {
  const what = topic.trim() || "[your topic]";
  const forWho = level.trim() ? ` for ${level.trim()}` : "";
  const where = deckName
    ? `Add them to my "${deckName}" deck, leaving out any cards it already has.`
    : "Put them in a new deck named after the topic.";
  const extra = instructions.trim() ? ` ${instructions.trim()}` : "";
  return (
    `Using StudyMeAI, make ${count} flashcards on ${what}${forWho}. ` +
    `${DEFAULT_ASK}${extra} ${where}`
  );
}

/** The "ChatGPT or Claude" tab for cards: build a prompt, then copy it or open it in the app. */
export function ExternalAiCards({ deckName }: { deckName: string | null }) {
  const colors = useColors();
  const [topic, setTopic] = useState("");
  const [level, setLevel] = useState("");
  const [instructions, setInstructions] = useState("");
  const [count, setCount] = useState(10);
  const [copied, setCopied] = useState(false);

  const prompt = cardsPrompt(topic, level, count, deckName, instructions);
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

      <AiField
        label="Topic"
        value={topic}
        onChange={setTopic}
        placeholder="e.g. Photosynthesis"
        maxLength={300}
      />
      {!topic.trim() ? (
        <View className="-mt-1 flex-row flex-wrap items-center gap-2 px-1">
          <Text className="text-sm text-muted">Try:</Text>
          {CARD_PROMPT_EXAMPLES.map((ex) => (
            <Pressable
              key={ex.chip}
              onPress={() => {
                setTopic(ex.topic);
                setLevel(ex.level);
                setInstructions(ex.instructions);
              }}
              accessibilityRole="button"
              accessibilityLabel={`Use example: ${ex.topic}`}
              className="flex-row items-center gap-1 rounded-full bg-surface px-3 py-1.5 active:bg-line"
            >
              <Icon name="bulb-outline" size={14} color={colors.primary} />
              <Text className="text-sm font-semibold text-ink">{ex.chip}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <AiField
        label="Level (optional)"
        value={level}
        onChange={setLevel}
        placeholder="e.g. Class 10, A-level"
        maxLength={100}
      />
      <AiField
        label="Anything else? (optional)"
        value={instructions}
        onChange={setInstructions}
        placeholder="e.g. Include formulas"
        multiline
        maxLength={1000}
      />
      <View className="gap-1.5">
        <Text className="px-1 text-sm font-bold text-ink">How many cards?</Text>
        <Chips
          label="How many cards"
          options={CARD_COUNTS.map((n) => ({ value: n, label: String(n) }))}
          value={count}
          onChange={setCount}
        />
      </View>

      <View className="gap-1.5">
        <Text className="px-1 text-sm font-bold text-ink">Your prompt</Text>
        <Text
          selectable
          accessibilityLabel="Your prompt"
          className={`rounded-2xl border border-line bg-card p-4 text-base leading-6 ${ready ? "text-ink" : "text-muted"}`}
        >
          {prompt}
        </Text>
      </View>

      <Button
        label={copied ? "Copied" : "Copy prompt"}
        icon={copied ? "checkmark" : "copy-outline"}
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
          onPress={() =>
            void Linking.openURL(
              `https://chatgpt.com/?q=${encodeURIComponent(prompt)}`,
            )
          }
          className="flex-1"
        />
        <Button
          label="Open Claude"
          icon="sparkles-outline"
          variant="secondary"
          disabled={!ready}
          onPress={() =>
            void Linking.openURL(
              `https://claude.ai/new?q=${encodeURIComponent(prompt)}`,
            )
          }
          className="flex-1"
        />
      </View>
      <Text className="px-1 text-center text-sm leading-5 text-muted">
        Turn on StudyMeAI in the chat first. The cards show up here on your next
        sync. This doesn’t use your StudyMeAI credits.
      </Text>
    </ScrollView>
  );
}

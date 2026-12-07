import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, Text, View } from 'react-native';

import { AiField, Chips } from '@/components/ai/ai-parts';
import { ConnectionStatus } from '@/components/ai/external-ai-note';
import { NotePicker } from '@/components/notes/note-picker';
import { Card, CardTitle, ChoiceCards, TimeWindowsEditor, WeekdayPicker } from '@/components/paths/parts';
import { Button, Icon, IconButton, type IconName, useColors } from '@/components/ui';
import type { Note } from '@/data/types';
import { phoneTimeZone } from '@/lib/calendar-plan';
import { DURATION_CHOICES, LEARNING_STYLES, LEVEL_CHOICES, minutesPerWeek, PRACTICE_CHOICES, TARGET_CHOICES } from '@/lib/path-plan';
import { PATH_FOLLOW_UPS, PATH_PROMPT_EXAMPLES, pathPrompt } from '@/lib/path-prompt';
import { duration } from '@/lib/path-view';
import { DEFAULT_AVAILABILITY, windowsTotal, type Availability, type Level, type TargetLevel } from '@/lib/paths';

/** How planning in ChatGPT or Claude goes, so the student knows nothing is saved until they say yes. */
const HOW_IT_WORKS = [
  'Describe your goal and your study time below. The prompt changes as you go.',
  'Copy the prompt, or open ChatGPT or Claude with it. Turn on StudyMeAI in the chat first: in ChatGPT from the + menu, in Claude from the tools menu.',
  'It plans your roadmap and shows it to you. Ask for changes until it’s right, then say “Save it”. Nothing is saved before that.',
  'It saves the path and puts your study sessions on your calendar.',
];

/** A goal of at least a few words, as on the StudyMe AI tab. */
const MIN_GOAL = 5;

/**
 * The "ChatGPT or Claude" tab of a new learning path: the goal, where the student starts and their
 * time become a prompt to copy or open in the AI app, which plans the path through the StudyMeAI
 * connector. Says how it goes, and what to ask next once the path is saved.
 */
export function ExternalAiPath() {
  const colors = useColors();
  const [goal, setGoal] = useState('');
  const [level, setLevel] = useState<Level>('beginner');
  const [target, setTarget] = useState<TargetLevel>('intermediate');
  const [availability, setAvailability] = useState<Availability>(DEFAULT_AVAILABILITY);
  const [weeks, setWeeks] = useState(0);
  const [showMore, setShowMore] = useState(false);
  const [styleTags, setStyleTags] = useState<string[]>([]);
  const [practiceShare, setPracticeShare] = useState(0.5);
  const [language, setLanguage] = useState('English');
  const [sources, setSources] = useState<Note[]>([]);
  const [picking, setPicking] = useState(false);
  const [extra, setExtra] = useState('');
  // The text copied last (the prompt or a follow-up), to show it was copied.
  const [copied, setCopied] = useState<string | null>(null);
  const [timeZone] = useState(phoneTimeZone);

  const prompt = pathPrompt({
    goal,
    level,
    target,
    days: availability.days,
    windows: availability.windows,
    weeks,
    styles: styleTags,
    practiceShare,
    language,
    notes: sources.map((n) => n.title),
    extra,
    timeZone,
  });
  const missing = goal.trim().length < MIN_GOAL ? 'Describe your goal in a few words first.' : availability.days.length === 0 ? 'Pick at least one study day.' : null;
  const ready = missing === null;
  const weekly = minutesPerWeek(availability);
  const change = (patch: Partial<Availability>) => setAvailability((a) => ({ ...a, ...patch }));

  async function copy(text: string) {
    await Clipboard.setStringAsync(text);
    setCopied(text);
    setTimeout(() => setCopied((c) => (c === text ? null : c)), 2000);
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-4 px-4 pb-8 pt-2" keyboardShouldPersistTaps="handled">
        <ConnectionStatus />

        <Card>
          <CardTitle>How it works</CardTitle>
          {HOW_IT_WORKS.map((step, i) => (
            <View key={step} className="flex-row gap-3">
              <Text className="w-5 text-sm font-bold text-primary">{i + 1}.</Text>
              <Text className="flex-1 text-sm leading-5 text-ink">{step}</Text>
            </View>
          ))}
        </Card>

        <AiField
          label="What do you want to learn?"
          hint="Say it in your own words: the goal, and why if it helps."
          value={goal}
          onChange={setGoal}
          placeholder="e.g. Learn Python so I can analyse data for my research"
          multiline
          maxLength={2000}
        />
        {!goal.trim() ? (
          <View className="-mt-1 flex-row flex-wrap items-center gap-2 px-1">
            <Text className="text-sm text-muted">Try:</Text>
            {PATH_PROMPT_EXAMPLES.map((ex) => (
              <Pressable
                key={ex.chip}
                onPress={() => {
                  setGoal(ex.goal);
                  setLevel(ex.level);
                  setTarget(ex.target);
                  setWeeks(ex.weeks);
                }}
                accessibilityRole="button"
                accessibilityLabel={`Use example: ${ex.chip}`}
                className="flex-row items-center gap-1 rounded-full bg-surface px-3 py-1.5 active:bg-line"
              >
                <Icon name="bulb-outline" size={14} color={colors.primary} />
                <Text className="text-sm font-semibold text-ink">{ex.chip}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        <View className="gap-2">
          <Text className="px-1 text-sm font-bold text-ink">Where are you starting?</Text>
          <ChoiceCards label="Where you are starting" options={LEVEL_CHOICES} value={level} onChange={setLevel} />
        </View>
        <View className="gap-2">
          <Text className="px-1 text-sm font-bold text-ink">Where do you want to get?</Text>
          <ChoiceCards label="Where you want to get" options={TARGET_CHOICES} value={target} onChange={setTarget} />
        </View>

        <Card>
          <CardTitle>Study days</CardTitle>
          <WeekdayPicker days={availability.days} onChange={(days) => change({ days })} />
          <CardTitle>Study times</CardTitle>
          <Text className="-mt-1 text-xs text-muted">When you study on those days. Add more than one if you study in parts.</Text>
          <TimeWindowsEditor windows={availability.windows} onChange={(windows) => change({ windows, minutesPerDay: windowsTotal(windows) })} />
        </Card>
        <View className="flex-row items-center gap-2 rounded-2xl bg-primary-soft px-4 py-3">
          <Icon name="time-outline" size={18} color={colors.primary} />
          <Text className="flex-1 text-sm font-semibold text-ink">
            {availability.days.length} {availability.days.length === 1 ? 'day' : 'days'} × {duration(windowsTotal(availability.windows))} = {duration(weekly)} a week
          </Text>
        </View>
        <View className="gap-1.5">
          <Text className="px-1 text-sm font-bold text-ink">How long should it take?</Text>
          <Chips
            label="Duration"
            options={DURATION_CHOICES.map((d) => ({ value: d.value, label: d.value > 0 && weekly > 0 ? `${d.label} · ~${Math.round((d.value * weekly) / 60)} h` : d.label }))}
            value={weeks}
            onChange={setWeeks}
          />
        </View>

        {/* Optional extras stay out of the way until asked for. */}
        <Pressable
          onPress={() => setShowMore(!showMore)}
          accessibilityRole="button"
          accessibilityState={{ expanded: showMore }}
          className="flex-row items-center gap-2 self-start px-1 py-1"
          hitSlop={8}
        >
          <Icon name={showMore ? 'chevron-up' : 'chevron-down'} size={16} color={colors.primary} />
          <Text className="text-sm font-semibold text-primary">{showMore ? 'Hide extra details' : 'Add more details (optional)'}</Text>
        </Pressable>
        {showMore ? (
          <View className="gap-4">
            <View className="gap-2">
              <Text className="px-1 text-sm font-bold text-ink">How do you like to learn?</Text>
              <View className="flex-row flex-wrap gap-2" accessibilityLabel="How you like to learn">
                {LEARNING_STYLES.map((tag) => {
                  const on = styleTags.includes(tag);
                  return (
                    <Pressable
                      key={tag}
                      onPress={() => setStyleTags(on ? styleTags.filter((t) => t !== tag) : [...styleTags, tag])}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      className={`flex-row items-center gap-1 rounded-full px-3 py-1.5 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
                    >
                      {on ? <Icon name="checkmark" size={14} color={colors.white} /> : null}
                      <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>{tag}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <View className="gap-2">
              <Text className="px-1 text-sm font-bold text-ink">How much practice?</Text>
              <ChoiceCards label="How much practice" options={PRACTICE_CHOICES} value={practiceShare} onChange={setPracticeShare} />
            </View>
            <AiField label="Language for lessons" value={language} onChange={setLanguage} placeholder="e.g. English, Hindi" maxLength={60} />
            <View className="gap-1.5">
              <Text className="px-1 text-sm font-bold text-ink">Syllabus or notes</Text>
              <Text className="px-1 text-xs text-muted">The AI app reads them and follows them where they fit, e.g. your course outline.</Text>
              {sources.map((note) => (
                <View key={note.id} className="flex-row items-center gap-2 rounded-xl bg-surface pl-3">
                  <Icon name="document-text-outline" size={18} color={colors.primary} />
                  <Text className="flex-1 text-sm text-ink" numberOfLines={1}>
                    {note.title || 'Untitled'}
                  </Text>
                  <IconButton icon="close" label={`Remove ${note.title}`} onPress={() => setSources(sources.filter((n) => n.id !== note.id))} />
                </View>
              ))}
              <Pressable
                onPress={() => setPicking(true)}
                accessibilityRole="button"
                className="flex-row items-center gap-2 self-start rounded-full border border-line px-3 py-1.5 active:bg-surface"
              >
                <Icon name="add" size={16} color={colors.primary} />
                <Text className="text-sm font-semibold text-primary">{sources.length ? 'Add another note' : 'Add a note'}</Text>
              </Pressable>
            </View>
            <AiField
              label="Anything else?"
              value={extra}
              onChange={setExtra}
              placeholder="e.g. My exam is on 15 March. I learn best with analogies."
              multiline
              maxLength={1000}
            />
          </View>
        ) : null}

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
          label={copied === prompt ? 'Copied' : 'Copy prompt'}
          icon={copied === prompt ? 'checkmark' : 'copy-outline'}
          variant="cta"
          disabled={!ready}
          onPress={() => void copy(prompt)}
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
        {missing ? <Text className="px-1 text-center text-xs text-muted">{missing}</Text> : null}
        <Text className="px-1 text-center text-sm leading-5 text-muted">
          Turn on StudyMeAI in the chat first. Nothing is saved until you say yes. This doesn’t use your StudyMe AI tokens.
        </Text>

        <Card>
          <CardTitle>After it’s saved</CardTitle>
          <Step icon="map-outline">
            The path shows up in <Text className="font-bold">Learning paths</Text> within about 20 seconds while the app is open, with its study sessions on your calendar. Not
            there yet? Tap <Text className="font-bold">Sync now</Text> in More → Account.
          </Step>
          <Step icon="play-circle-outline">
            If it says <Text className="font-bold">Draft</Text>, open it and tap <Text className="font-bold">Start this path</Text> to plan your sessions.
          </Step>
          <Text className="pt-1 text-sm font-bold text-ink">Then ask in the same chat (tap one to copy it):</Text>
          {PATH_FOLLOW_UPS.map((ask) => {
            const done = copied === ask;
            return (
              <Pressable
                key={ask}
                onPress={() => void copy(ask)}
                accessibilityRole="button"
                accessibilityLabel={`Copy: ${ask}`}
                className="flex-row items-center gap-3 rounded-xl bg-surface px-3 py-2.5 active:bg-line"
              >
                <Text className="flex-1 text-sm leading-5 text-ink">“{ask}”</Text>
                <Icon name={done ? 'checkmark' : 'copy-outline'} size={18} color={done ? colors.calm : colors.muted} />
              </Pressable>
            );
          })}
        </Card>

        <Pressable onPress={() => router.push('/help/ai-learning-paths')} accessibilityRole="link" className="items-center py-2">
          <Text className="text-sm font-semibold text-primary">More about learning paths with ChatGPT or Claude</Text>
        </Pressable>
      </ScrollView>
      <NotePicker
        visible={picking}
        title="Use a note as the syllabus"
        onClose={() => setPicking(false)}
        onPick={(note) => {
          setPicking(false);
          if (!sources.some((n) => n.id === note.id)) setSources([...sources, note]);
        }}
      />
    </KeyboardAvoidingView>
  );
}

/** A line of the "After it's saved" card, with its icon. */
function Step({ icon, children }: { icon: IconName; children: ReactNode }) {
  const colors = useColors();
  return (
    <View className="flex-row items-start gap-3">
      <Icon name={icon} size={18} color={colors.primary} />
      <Text className="flex-1 text-sm leading-5 text-ink">{children}</Text>
    </View>
  );
}

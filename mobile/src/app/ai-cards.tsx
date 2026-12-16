import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiField, AiGate, AiUsageLine, AiWorking, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { CARD_PROMPT_EXAMPLES, ExternalAiCards } from '@/components/ai/external-ai-cards';
import { MathText } from '@/components/ui/math-text';
import { Button, EmptyState, Icon, plural, useColors } from '@/components/ui';
import { createCard, listCards } from '@/data/cards';
import { createDeck, getDeck } from '@/data/decks';
import type { Card, Deck } from '@/data/types';
import { AI_AUTHOR, CARD_COUNTS } from '@/lib/ai';
import { AiRequestError, runAi } from '@/services/ai-api';

const NO_WEB_FOCUS_RING = { outlineStyle: 'none' } as unknown as TextStyle;

type Draft = { key: string; front: string; back: string; include: boolean };

/**
 * New flashcards from AI, checked before they go in a deck:
 * - mode=related: cards that strengthen the weak cards given (from the flashcard coach)
 *   /ai-cards?mode=related&deckId=…&cardIds=a,b
 * - mode=topic: cards on a topic the student names, for a deck (or a new deck named after it)
 *   /ai-cards?mode=topic[&deckId=…][&via=external]
 *   with a tab to make them in ChatGPT or Claude instead (via=external opens on that tab)
 * Cards the deck already has are never made again; existing cards and their progress are untouched.
 */
export default function AiCardsScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const { mode, deckId, via } = useLocalSearchParams<{ mode?: string; deckId?: string; via?: string }>();
  const related = mode === 'related';
  const [tab, setTab] = useState<'studyme' | 'external'>(via === 'external' ? 'external' : 'studyme');
  const [deckName, setDeckName] = useState<string | null>(null);

  useEffect(() => {
    if (related || !deckId) return;
    let live = true;
    void getDeck(db, deckId).then((d) => {
      if (live) setDeckName(d?.name ?? null);
    });
    return () => {
      live = false;
    };
  }, [db, deckId, related]);

  const tabs = [
    { id: 'studyme', label: 'StudyMe AI', icon: 'sparkles' },
    { id: 'external', label: 'ChatGPT or Claude', icon: 'chatbubble-ellipses-outline' },
  ] as const;
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: related ? 'Related cards' : 'Make cards with AI' }} />
      {related ? null : (
        <View className="w-full max-w-2xl self-center px-4 pb-2 pt-2">
          <View className="flex-row rounded-full bg-surface p-1" accessibilityRole="tablist">
            {tabs.map((t) => {
              const on = tab === t.id;
              return (
                <Pressable
                  key={t.id}
                  onPress={() => setTab(t.id)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  className={`h-10 flex-1 flex-row items-center justify-center gap-1.5 rounded-full ${on ? 'bg-primary' : 'active:bg-line'}`}
                >
                  <Icon name={t.icon} size={16} color={on ? colors.white : colors.muted} />
                  <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-muted'}`} numberOfLines={1}>
                    {t.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
      {!related && tab === 'external' ? (
        <ExternalAiCards deckName={deckName} />
      ) : (
        <AiGate>
          <AiCards />
        </AiGate>
      )}
    </View>
  );
}

let counter = 0;
const newKey = () => `ai-card-${(counter += 1)}`;

function AiCards() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const updateUsage = useUpdateAiUsage();
  const params = useLocalSearchParams<{ mode?: string; deckId?: string; cardIds?: string }>();
  const related = params.mode === 'related';

  const [deck, setDeck] = useState<Deck | null | undefined>(params.deckId ? undefined : null);
  const [deckCards, setDeckCards] = useState<Card[]>([]);
  const [topic, setTopic] = useState('');
  const [level, setLevel] = useState('');
  const [instructions, setInstructions] = useState('');
  const [count, setCount] = useState(related ? 5 : 10);
  const [newDeckName, setNewDeckName] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!params.deckId) return;
    let live = true;
    void Promise.all([getDeck(db, params.deckId), listCards(db, params.deckId)]).then(([d, cards]) => {
      if (!live) return;
      setDeck(d);
      setDeckCards(cards);
    });
    return () => {
      live = false;
    };
  }, [db, params.deckId]);

  const weak = related ? deckCards.filter((c) => (params.cardIds ?? '').split(',').includes(c.id)) : [];

  if (deck === undefined) return null;
  if (related && (!deck || weak.length === 0)) {
    return <EmptyState icon="copy-outline" title="Those cards are gone" text="They may have been deleted or moved." />;
  }

  async function generate() {
    if (working) return;
    setWorking(true);
    setError(null);
    const existing = deckCards.map((c) => c.front.slice(0, 500));
    try {
      const result = related
        ? await runAi('related_cards', { deck: deck?.name ?? '', weak: weak.map((c) => ({ front: c.front, back: c.back })), existing, count })
        : await runAi('topic_cards', { topic: topic.trim(), level: level.trim() || undefined, count, existing, instructions: instructions.trim() || undefined });
      updateUsage(result.usage);
      setDrafts(result.cards.map((c) => ({ ...c, key: newKey(), include: true })));
      if (!deck && !newDeckName) setNewDeckName(topic.trim());
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  const ready = (drafts ?? []).filter((d) => d.include && d.front.trim() && d.back.trim());
  const canSave = ready.length > 0 && (deck !== null || newDeckName.trim().length > 0) && !saving;

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      const target = deck ? deck.id : await createDeck(db, { name: newDeckName.trim() });
      for (const card of ready) await createCard(db, target, { front: card.front, back: card.back, createdBy: AI_AUTHOR });
      router.replace({ pathname: '/deck/[id]', params: { id: target } });
    } catch {
      setSaving(false);
      setError('Could not add the cards. Please try again.');
    }
  }

  function update(key: string, change: Partial<Draft>) {
    setDrafts((list) => (list ?? []).map((d) => (d.key === key ? { ...d, ...change } : d)));
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView className="flex-1" contentContainerClassName="w-full max-w-2xl self-center gap-3 px-4 pb-8 pt-2" keyboardShouldPersistTaps="handled">
        <View className="flex-row items-center gap-2 rounded-2xl bg-primary-soft px-3 py-2.5">
          <Icon name="albums-outline" size={20} color={colors.primary} />
          <Text className="flex-1 text-sm text-ink" numberOfLines={2}>
            {deck ? (
              <>
                For <Text className="font-semibold">{deck.name}</Text>
                {related ? ` · building on ${plural(weak.length, 'card')} you find hard` : ''}
              </>
            ) : (
              'The cards go in a new deck'
            )}
          </Text>
        </View>

        {working ? (
          <AiWorking label="Writing cards…" action={related ? 'related_cards' : 'topic_cards'} />
        ) : drafts ? (
          <>
            <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
              <Icon name="eye-outline" size={22} color={colors.calm} />
              <Text className="flex-1 text-sm leading-5 text-ink">
                Check each card, change it if needed, and untick any you don’t want. Cards already in the deck were left out. AI can make mistakes.
              </Text>
            </View>
            {drafts.map((draft, i) => (
              <View key={draft.key} className={`gap-2 rounded-2xl border p-3 ${draft.include ? 'border-line bg-card' : 'border-line bg-surface opacity-60'}`}>
                <Pressable
                  onPress={() => update(draft.key, { include: !draft.include })}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: draft.include }}
                  accessibilityLabel={`Include card ${i + 1}`}
                  className="flex-row items-center gap-2 self-start"
                >
                  <Icon name={draft.include ? 'checkbox' : 'square-outline'} size={22} color={draft.include ? colors.primary : colors.faint} />
                  <Text className="text-sm font-semibold text-ink">Card {i + 1}</Text>
                </Pressable>
                <TextInput
                  value={draft.front}
                  onChangeText={(front) => update(draft.key, { front })}
                  accessibilityLabel={`Card ${i + 1} front`}
                  multiline
                  style={NO_WEB_FOCUS_RING}
                  className="rounded-xl border border-line bg-page px-3 py-2 text-base font-semibold text-ink"
                />
                <TextInput
                  value={draft.back}
                  onChangeText={(back) => update(draft.key, { back })}
                  accessibilityLabel={`Card ${i + 1} back`}
                  multiline
                  style={NO_WEB_FOCUS_RING}
                  className="rounded-xl border border-line bg-page px-3 py-2 text-base text-ink"
                />
              </View>
            ))}
            {!deck ? <AiField label="New deck name" value={newDeckName} onChange={setNewDeckName} maxLength={100} /> : null}
          </>
        ) : (
          <>
            {related ? (
              <View className="gap-2">
                <Text className="px-1 text-sm font-bold text-ink">The cards you find hard</Text>
                {weak.map((card) => (
                  <View key={card.id} className="rounded-xl bg-card px-3 py-2">
                    <MathText className="text-sm text-ink" numberOfLines={2}>
                      {card.front}
                    </MathText>
                  </View>
                ))}
                <Text className="px-1 text-xs text-muted">
                  AI writes new cards that come at these ideas from other angles: the steps, the reasons, what they’re confused with.
                </Text>
              </View>
            ) : (
              <>
                <AiField label="Topic" value={topic} onChange={setTopic} placeholder="e.g. Amdahl's law, the French Revolution" maxLength={300} />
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
                <AiField label="Level (optional)" value={level} onChange={setLevel} placeholder="e.g. Class 10, first-year university" maxLength={100} />
                <AiField label="Anything else? (optional)" value={instructions} onChange={setInstructions} placeholder="e.g. Include formulas" multiline maxLength={1000} />
              </>
            )}
            <View className="gap-1.5">
              <Text className="px-1 text-sm font-bold text-ink">How many cards?</Text>
              <Chips
                label="How many cards"
                options={CARD_COUNTS.filter((n) => !related || n <= 20).map((n) => ({ value: n, label: String(n) }))}
                value={count}
                onChange={setCount}
              />
            </View>
          </>
        )}
        {error ? <AiErrorBox message={error} /> : null}
      </ScrollView>

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl gap-2 self-center">
          {drafts && !working ? (
            <>
              <Button label={`Add ${plural(ready.length, 'card')}`} icon="add" variant="cta" disabled={!canSave} onPress={() => void save()} />
              <Button label="Make different cards" icon="refresh" variant="secondary" disabled={saving} onPress={() => void generate()} />
            </>
          ) : (
            <Button
              label={working ? 'Working…' : 'Make cards'}
              icon="sparkles"
              variant="cta"
              disabled={working || (!related && !topic.trim())}
              onPress={() => void generate()}
            />
          )}
          <AiUsageLine />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

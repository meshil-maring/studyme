import * as Clipboard from 'expo-clipboard';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiErrorBox, AiInlineGate, AiUsageLine, Chips, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { MathText } from '@/components/ui/math-text';
import { Button, EmptyState, Icon, IconButton, useColors } from '@/components/ui';
import { RichText } from '@/components/ui/rich-text';
import type { StudyData } from '@/data/analytics';
import { getCard, listCardsForDecks, updateCard } from '@/data/cards';
import type { Card } from '@/data/types';
import { useStudyData } from '@/hooks/use-study-data';
import { backWithExplanation, byDeck, coachFacts, EXPLAIN_STYLES, weakReason } from '@/lib/card-coach';
import type { DifficultCard } from '@/lib/card-stats';
import { AiRequestError, runAi, type ExplainStyle } from '@/services/ai-api';

/**
 * The flashcard coach: the cards a student keeps getting wrong (from their reviews, by a fixed
 * rule), what spaced repetition says is due, and AI help with them: another explanation of a card,
 * related cards to strengthen the idea, or new cards on a topic. AI never changes a card's reviews
 * or schedule; new cards are checked before they are added. URL: /card-coach[?deckId=…]
 */
export default function CardCoachScreen() {
  const { deckId } = useLocalSearchParams<{ deckId?: string }>();
  const { data, failed, reload } = useStudyData();
  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Flashcard coach' }} />
      {failed ? (
        <EmptyState
          icon="alert-circle-outline"
          title="Couldn't load your reviews"
          text="Please try again."
          action={<Button label="Try again" icon="refresh" variant="secondary" onPress={reload} />}
        />
      ) : data ? (
        <Coach data={data} deckId={deckId ?? null} />
      ) : null}
    </View>
  );
}

function Coach({ data, deckId }: { data: StudyData; deckId: string | null }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const facts = coachFacts(data, new Date(), deckId);
  const groups = byDeck(facts.weak);
  const deckName = deckId ? data.decks.find((d) => d.id === deckId)?.name ?? '' : '';
  const [backs, setBacks] = useState<Map<string, Card>>(new Map());
  const [explaining, setExplaining] = useState<DifficultCard | null>(null);
  const weakKey = facts.weak.map((c) => c.id).join(',');

  // The weak cards' backs (the review history only has fronts).
  useEffect(() => {
    let live = true;
    const decks = [...new Set(facts.weak.map((c) => c.deckId))];
    void listCardsForDecks(db, decks).then((cards) => {
      if (live) setBacks(new Map(cards.map((c) => [c.id, c])));
    });
    return () => {
      live = false;
    };
    // Only when the list of weak cards changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, weakKey]);

  return (
    <ScrollView contentContainerClassName="w-full max-w-2xl self-center gap-4 p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
      {deckName ? <Text className="text-xl font-extrabold text-ink">{deckName}</Text> : null}

      {/* What spaced repetition says. */}
      <View className="flex-row items-center gap-3 rounded-2xl border border-line bg-card p-4">
        <Icon name="calendar-outline" size={24} color={colors.primary} />
        <View className="flex-1">
          <Text className="text-base font-semibold text-ink">
            {facts.due === 0 ? 'Nothing due today' : `${facts.due} ${facts.due === 1 ? 'card is' : 'cards are'} due today`}
          </Text>
          <Text className="text-xs text-muted">From your spaced-repetition schedule. Revising due cards first keeps them from slipping.</Text>
        </View>
        {facts.due > 0 && deckId ? (
          <Button label="Study" icon="play" variant="cta" onPress={() => router.push({ pathname: '/study/[id]', params: { id: deckId } })} />
        ) : null}
      </View>

      {/* Weak cards. */}
      <View className="gap-1">
        <Text className="text-lg font-extrabold text-ink">Cards you find hard</Text>
        <Text className="text-xs leading-4 text-muted">
          Cards you rated Hard last time, or Hard twice or more, and haven’t mastered since. Worked out from your reviews, not by AI.
        </Text>
      </View>
      {facts.weak.length === 0 ? (
        <View className="items-center gap-2 rounded-2xl bg-calm-soft p-5">
          <Icon name="checkmark-done-outline" size={28} color={colors.calm} />
          <Text className="text-center text-sm leading-5 text-ink">
            {facts.reviewed === 0 ? 'Study some cards first: hard ones show up here once you have rated them.' : 'No hard cards right now. Nice work.'}
          </Text>
        </View>
      ) : (
        groups.map((group) => (
          <View key={group.deckId} className="gap-2">
            {deckId ? null : <Text className="px-1 text-sm font-bold uppercase text-muted">{group.deckName}</Text>}
            {group.cards.map((card) => {
              const full = backs.get(card.id);
              return (
                <View key={card.id} className="gap-2 rounded-2xl border border-line bg-card p-4" testID="weak-card">
                  <MathText className="text-base font-semibold text-ink">{card.front}</MathText>
                  {full ? <RichText text={full.back} size="sm" plainMath /> : null}
                  <View className="flex-row items-center gap-2">
                    <Text className="flex-1 text-xs font-semibold text-alert">{weakReason(card)}</Text>
                    <Pressable
                      onPress={() => setExplaining(card)}
                      accessibilityRole="button"
                      accessibilityLabel={`Explain differently: ${card.front}`}
                      className="flex-row items-center gap-1.5 rounded-full bg-primary-soft px-3 py-1.5 active:opacity-80"
                    >
                      <Icon name="sparkles-outline" size={16} color={colors.primary} />
                      <Text className="text-sm font-semibold text-primary">Explain differently</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
            <View className="flex-row gap-2">
              <Button
                label="Study these"
                icon="play"
                variant="secondary"
                className="flex-1"
                onPress={() => router.push({ pathname: '/study/[id]', params: { id: group.deckId, cards: group.cards.map((c) => c.id).join(',') } })}
              />
              <Button
                label="Make related cards"
                icon="sparkles"
                variant="secondary"
                className="flex-1"
                onPress={() =>
                  router.push({ pathname: '/ai-cards', params: { mode: 'related', deckId: group.deckId, cardIds: group.cards.map((c) => c.id).join(',') } })
                }
              />
            </View>
          </View>
        ))
      )}

      {deckId ? (
        <View className="gap-2 rounded-2xl border border-line bg-card p-4">
          <Text className="text-base font-semibold text-ink">Add cards on a topic</Text>
          <Text className="text-sm text-muted">Name a topic and AI writes cards for it. You check them before they go in this deck.</Text>
          <Button label="Make cards with AI" icon="sparkles" variant="secondary" onPress={() => router.push({ pathname: '/ai-cards', params: { mode: 'topic', deckId } })} />
        </View>
      ) : null}

      <ExplainSheet card={explaining} back={explaining ? backs.get(explaining.id)?.back ?? '' : ''} onClose={() => setExplaining(null)} />
    </ScrollView>
  );
}

/** Another explanation of one card, in a style the student picks; it can be added to the card's back. */
function ExplainSheet({ card, back, onClose }: { card: DifficultCard | null; back: string; onClose: () => void }) {
  return (
    <Modal visible={card !== null} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 items-center justify-center bg-black/50 px-4 py-8">
        <Pressable className="absolute inset-0" onPress={onClose} accessibilityLabel="Close" />
        {card ? <Explain card={card} back={back} onClose={onClose} /> : null}
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Explain({ card, back, onClose }: { card: DifficultCard; back: string; onClose: () => void }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const updateUsage = useUpdateAiUsage();
  const [style, setStyle] = useState<ExplainStyle>('simpler');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [done, setDone] = useState<'copied' | 'added' | null>(null);

  async function explain() {
    setWorking(true);
    setError(null);
    setDone(null);
    try {
      const result = await runAi('explain_card', { front: card.front, back, deck: card.deckName || undefined, style });
      updateUsage(result.usage);
      setText(result.text);
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  async function addToCard() {
    if (!text) return;
    const current = await getCard(db, card.id);
    if (!current) {
      setError('This card was deleted.');
      return;
    }
    // Only the back changes; the card keeps its reviews and schedule.
    await updateCard(db, card.id, { front: current.front, back: backWithExplanation(current.back, text) });
    setDone('added');
  }

  return (
    <View className="max-h-full w-full max-w-lg gap-3 rounded-3xl bg-card p-4 shadow-xl" testID="explain-card">
      <View className="flex-row items-center gap-3">
        <View className="h-9 w-9 items-center justify-center rounded-full bg-primary-soft">
          <Icon name="sparkles" size={18} color={colors.primary} />
        </View>
        <Text className="flex-1 text-lg font-extrabold text-ink">Explain differently</Text>
        <IconButton icon="close" label="Close" onPress={onClose} />
      </View>
      <View className="rounded-xl border-l-4 border-primary bg-surface px-3 py-2">
        <MathText className="text-sm font-semibold text-ink" numberOfLines={3}>
          {card.front}
        </MathText>
      </View>
      <AiInlineGate onLeave={onClose}>
        <Chips label="How to explain" options={EXPLAIN_STYLES.map((s) => ({ value: s.style, label: s.label }))} value={style} onChange={setStyle} />
        {working ? (
          <ActivityIndicator className="py-6" color={colors.primary} />
        ) : text ? (
          <ScrollView className="shrink rounded-2xl border border-line bg-page" contentContainerClassName="p-3">
            <RichText text={text} plainMath />
          </ScrollView>
        ) : null}
        {text && !working ? (
          <>
            <Text className="text-xs text-muted">AI can make mistakes. Your card’s answer is still the one to learn.</Text>
            <View className="flex-row gap-2">
              <Button
                label={done === 'added' ? 'Added to card' : 'Add to card'}
                icon={done === 'added' ? 'checkmark' : 'add'}
                variant="secondary"
                className="flex-1"
                disabled={done === 'added'}
                onPress={() => void addToCard()}
              />
              <Button
                label={done === 'copied' ? 'Copied' : 'Copy'}
                icon={done === 'copied' ? 'checkmark' : 'copy-outline'}
                variant="secondary"
                className="flex-1"
                onPress={() => {
                  void Clipboard.setStringAsync(text);
                  setDone('copied');
                }}
              />
            </View>
          </>
        ) : null}
        <Button label={text ? 'Explain again' : 'Explain'} icon="sparkles" variant="cta" disabled={working} onPress={() => void explain()} />
        {error ? <AiErrorBox message={error} /> : null}
        <AiUsageLine />
      </AiInlineGate>
    </View>
  );
}

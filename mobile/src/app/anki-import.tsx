import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, SectionList, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Icon, plural, useColors } from '@/components/ui';
import { ActionSheet } from '@/components/ui/action-sheet';
import { MathText } from '@/components/ui/math-text';
import { Tick } from '@/components/ui/select-mode';
import { importAnkiCards, type AnkiImportResult, type IncomingCard } from '@/data/anki-import';
import { listDecks } from '@/data/decks';
import type { DeckWithCount } from '@/data/types';
import { AnkiFileError } from '@/lib/anki-package';
import { tell } from '@/lib/dialogs';
import { snippet } from '@/lib/notes';
import { spokenMath } from '@/lib/plain-math';
import { mediaKeeper, pickAnkiFile, type PickableDeck, type PickedAnkiFile } from '@/services/anki-import';

const leave = () => (router.canGoBack() ? router.back() : router.replace('/flashcards'));

/**
 * Bringing cards from AnkiDroid: choose the file it exported (.apkg or .colpkg), tick decks or
 * single cards, and add them as new decks or to a deck there is.
 * URL: /anki-import[?deckId=…] (deckId: the deck to add them to, unless another is picked)
 */
export default function AnkiImportScreen() {
  const [file, setFile] = useState<PickedAnkiFile | null>(null);
  const [reading, setReading] = useState(false);

  async function choose() {
    try {
      const picked = await pickAnkiFile(() => setReading(true));
      if (!picked) return;
      if (picked.decks.length === 0) {
        tell('No cards to import', picked.skipped > 0 ? "The cards in this file are of a kind that can't be used here." : 'There are no cards in this file.');
        return;
      }
      setFile(picked);
    } catch (error) {
      tell("Can't import this file", error instanceof AnkiFileError ? error.message : "The file couldn't be opened. Try again.");
    } finally {
      setReading(false);
    }
  }

  return (
    <View className="flex-1 bg-page">
      {file ? <PickCards key={file.name} file={file} onChooseAnother={() => setFile(null)} /> : <ChooseFile reading={reading} onChoose={choose} />}
    </View>
  );
}

const STEPS = [
  'In AnkiDroid, press and hold a deck and tap Export. For single cards, select them in the card browser and export those.',
  'Keep “Include media” on to bring pictures and sounds, then save the file.',
  'Come back here and choose that file (.apkg or .colpkg).',
];

function ChooseFile({ reading, onChoose }: { reading: boolean; onChoose: () => void }) {
  const colors = useColors();
  return (
    <ScrollView contentContainerClassName="w-full max-w-2xl self-center gap-4 px-5 pb-8 pt-4">
      <View className="gap-4 rounded-3xl border border-line bg-card p-5">
        <Text className="text-lg font-extrabold text-ink">Get the file from AnkiDroid</Text>
        {STEPS.map((step, i) => (
          <View key={step} className="flex-row gap-3">
            <View className="h-7 w-7 items-center justify-center rounded-full bg-primary-soft">
              <Text className="text-sm font-extrabold text-primary">{i + 1}</Text>
            </View>
            <Text className="flex-1 text-base leading-6 text-ink">{step}</Text>
          </View>
        ))}
      </View>
      {reading ? (
        <View className="flex-row items-center justify-center gap-3 py-4" accessibilityLiveRegion="polite">
          <ActivityIndicator color={colors.primary} />
          <Text className="text-base font-semibold text-muted">Reading the cards…</Text>
        </View>
      ) : (
        <Button label="Choose file" icon="folder-open-outline" variant="cta" onPress={onChoose} />
      )}
      <Text className="px-1 text-sm leading-5 text-muted">
        Files from Anki on a computer work too. Review history stays in AnkiDroid, so the cards start as new here.
      </Text>
    </ScrollView>
  );
}

const deckLabel = (deck: PickableDeck) => (deck.group ? `${deck.deck} › ${deck.group}` : deck.deck);

function PickCards({ file, onChooseAnother }: { file: PickedAnkiFile; onChooseAnother: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const db = useSQLiteContext();
  const params = useLocalSearchParams<{ deckId?: string }>();
  const everyId = () => new Set(file.decks.flatMap((deck) => deck.cards.map((card) => card.id)));
  const [picked, setPicked] = useState<ReadonlySet<string>>(everyId);
  // Decks unfolded to show their cards. One deck is shown at once.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(file.decks.length === 1 ? [file.decks[0].id] : []));
  const [decks, setDecks] = useState<DeckWithCount[]>([]);
  const [deckId, setDeckId] = useState<string | null>(params.deckId ?? null); // null = new decks
  const [choosingDeck, setChoosingDeck] = useState(false);
  const [done, setDone] = useState<number | null>(null); // cards saved so far; null = not importing

  useEffect(() => {
    void listDecks(db).then(setDecks);
  }, [db]);
  // Leaving during a long import lets it finish, without moving the screen the student is on then.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const total = file.decks.reduce((sum, deck) => sum + deck.cards.length, 0);
  const newDecks = [...new Set(file.decks.filter((deck) => deck.cards.some((card) => picked.has(card.id))).map((deck) => deck.deck))];
  const target = decks.find((deck) => deck.id === deckId);
  const busy = done !== null;

  function toggle(ids: string[], on: boolean) {
    setPicked((before) => {
      const next = new Set(before);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function toggleOpen(id: string) {
    setOpen((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async function save() {
    const cards: IncomingCard[] = file.decks.flatMap(({ deck, group, cards: all }) =>
      all.filter((card) => picked.has(card.id)).map((card) => ({ ...card, deck, group })),
    );
    let saved = 0;
    setDone(0);
    try {
      const result = await importAnkiCards(db, cards, {
        deckId,
        keepMedia: mediaKeeper(file),
        onProgress: (count) => {
          saved = count;
          if (here.current) setDone(count);
        },
      });
      tell(result.added > 0 ? 'Cards imported' : 'Nothing new to import', importedMessage(result), 'done');
      if (!here.current) return;
      if (result.deckIds.length === 1 && result.deckIds[0] !== params.deckId) {
        router.replace({ pathname: '/deck/[id]', params: { id: result.deckIds[0] } });
      } else leave();
    } catch {
      const kept = saved > 0 ? `The first ${plural(saved, 'card')} came in, and the rest didn't. ` : '';
      tell("Couldn't import the cards", `${kept}Check that your device has free space, then try again.`);
      if (here.current) setDone(null);
    }
  }

  return (
    <>
      <SectionList
        sections={file.decks.map((deck) => ({ ...deck, data: open.has(deck.id) ? deck.cards : [] }))}
        keyExtractor={(card) => card.id}
        stickySectionHeadersEnabled={false}
        contentContainerClassName="w-full max-w-2xl self-center gap-2 px-5 pb-8 pt-4"
        extraData={picked}
        ListHeaderComponent={
          <View className="mb-2 gap-4">
            <View className="flex-row items-center gap-3 rounded-2xl bg-primary-soft p-3">
              <Icon name="document-outline" size={22} color={colors.primary} />
              <View className="flex-1">
                <Text className="text-base font-bold text-ink" numberOfLines={1}>
                  {file.name}
                </Text>
                <Text className="text-sm text-muted">
                  {plural(total, 'card')}
                  {file.skipped > 0 ? ` · ${file.skipped} can't be used here (empty, or parts of a picture hidden)` : ''}
                </Text>
              </View>
              <Pressable onPress={onChooseAnother} disabled={busy} hitSlop={8} accessibilityRole="button" accessibilityLabel="Choose another file">
                <Text className="text-sm font-semibold text-primary">Change</Text>
              </Pressable>
            </View>

            <View className="gap-2">
              <Text className="px-1 text-lg font-extrabold text-ink">Add to</Text>
              <Pressable
                onPress={() => setChoosingDeck(true)}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={`Add to: ${target ? target.name : 'new decks, named as in the file'}`}
                className="flex-row items-center gap-3 rounded-2xl border border-line bg-card p-3.5 active:bg-surface"
              >
                <Icon name={target ? 'layers-outline' : 'add-circle-outline'} size={24} color={colors.primary} />
                <View className="flex-1">
                  <Text className="text-base font-semibold text-ink" numberOfLines={1}>
                    {target ? target.name : newDecks.length > 1 ? `${newDecks.length} new decks` : 'New deck'}
                  </Text>
                  <Text className="text-sm text-muted" numberOfLines={2}>
                    {target ? 'Cards it already has are left out' : newDecks.join(', ')}
                  </Text>
                </View>
                <Icon name="chevron-down" size={20} color={colors.muted} />
              </Pressable>
            </View>

            <View className="flex-row items-center justify-between px-1">
              <Text className="text-lg font-extrabold text-ink">Cards</Text>
              <Pressable
                onPress={() => setPicked(picked.size === total ? new Set() : everyId())}
                disabled={busy}
                hitSlop={8}
                accessibilityRole="button"
              >
                <Text className="text-sm font-semibold text-primary">{picked.size === total ? 'Select none' : 'Select all'}</Text>
              </Pressable>
            </View>
          </View>
        }
        renderSectionHeader={({ section }) => {
          const count = section.cards.filter((card) => picked.has(card.id)).length;
          const all = count === section.cards.length;
          const label = deckLabel(section);
          return (
            <View className="flex-row items-center rounded-2xl bg-surface">
              <Pressable
                onPress={() => toggle(section.cards.map((card) => card.id), !all)}
                disabled={busy}
                accessibilityRole="checkbox"
                accessibilityLabel={`${label}, ${plural(section.cards.length, 'card')}`}
                accessibilityState={{ checked: all ? true : count > 0 ? 'mixed' : false }}
                className="flex-1 flex-row items-center gap-2 py-2 pl-2"
              >
                <Tick picked={all} some={count > 0} />
                <View className="flex-1">
                  <Text className="text-base font-bold text-ink" numberOfLines={2}>
                    {label}
                  </Text>
                  <Text className="text-sm text-muted">
                    {all || count === 0 ? plural(section.cards.length, 'card') : `${count} of ${plural(section.cards.length, 'card')}`}
                  </Text>
                </View>
              </Pressable>
              <Pressable
                onPress={() => toggleOpen(section.id)}
                accessibilityRole="button"
                accessibilityLabel={`${open.has(section.id) ? 'Hide' : 'Show'} the cards of ${label}`}
                accessibilityState={{ expanded: open.has(section.id) }}
                className="h-14 w-14 items-center justify-center"
              >
                <Icon name={open.has(section.id) ? 'chevron-up' : 'chevron-down'} size={22} color={colors.muted} />
              </Pressable>
            </View>
          );
        }}
        renderItem={({ item: card }) => {
          const on = picked.has(card.id);
          const files = card.frontMedia.length + card.backMedia.length;
          return (
            <Pressable
              onPress={() => toggle([card.id], !on)}
              disabled={busy}
              accessibilityRole="checkbox"
              accessibilityLabel={spokenMath(card.front)}
              accessibilityState={{ checked: on }}
              className={`flex-row items-center gap-2 rounded-2xl border bg-card p-2 pr-3 ${on ? 'border-primary' : 'border-line'}`}
            >
              <Tick picked={on} />
              <View className="flex-1 gap-1">
                <MathText className="text-base font-semibold text-ink" numberOfLines={3}>
                  {card.front}
                </MathText>
                <Text className="text-sm text-muted" numberOfLines={2}>
                  {snippet(spokenMath(card.back), '')}
                </Text>
              </View>
              {files > 0 ? (
                <View className="flex-row items-center gap-1" accessibilityLabel={plural(files, 'file')}>
                  <Icon name="attach-outline" size={16} color={colors.muted} />
                  <Text className="text-xs font-bold text-muted">{files}</Text>
                </View>
              ) : null}
            </Pressable>
          );
        }}
      />

      <View className="border-t border-line bg-card px-4 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        <View className="w-full max-w-2xl self-center" accessibilityLiveRegion="polite">
          <Button
            label={busy ? `Importing… ${done} of ${picked.size}` : picked.size > 0 ? `Import ${plural(picked.size, 'card')}` : 'Tick the cards you want'}
            icon={busy ? 'hourglass-outline' : 'download-outline'}
            variant="cta"
            disabled={busy || picked.size === 0}
            onPress={save}
          />
        </View>
      </View>

      <ActionSheet
        visible={choosingDeck}
        title="Add the cards to"
        onClose={() => setChoosingDeck(false)}
        actions={[
          { icon: 'add-circle-outline', label: 'New decks, named as in the file', tint: 'cta', selected: !target, onPress: () => setDeckId(null) },
          ...decks.map((deck, i) => ({
            icon: 'layers-outline' as const,
            label: deck.name,
            tint: 'primary' as const,
            selected: deck.id === deckId,
            heading: i === 0 ? 'Your decks' : undefined,
            onPress: () => setDeckId(deck.id),
          })),
        ]}
      />
    </>
  );
}

/** What came in, in words, and anything that didn't. */
function importedMessage({ added, already, missingMedia, deckIds }: AnkiImportResult): string {
  return [
    added > 0 ? `${plural(added, 'card')} added${deckIds.length > 1 ? ` in ${plural(deckIds.length, 'deck')}` : ''}.` : '',
    already > 0 ? `${plural(already, 'card')} ${already === 1 ? 'was' : 'were'} in the deck already.` : '',
    missingMedia > 0 ? `${missingMedia === 1 ? 'One picture or sound' : `${missingMedia} pictures or sounds`} couldn't be brought in.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

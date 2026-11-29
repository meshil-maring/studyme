import { router } from 'expo-router';
import { Text } from 'react-native';

import { BarChart, Row, Section, StatsScreen, Tile, Tiles } from '@/components/stats/parts';
import { Button, plural } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useStudyData } from '@/hooks/use-study-data';
import { cardStats, MIN_RETENTION_REVIEWS } from '@/lib/card-stats';
import { fromDayKey, shortDate } from '@/lib/dates';

/** The flashcard learning lifecycle: reviews, accuracy, retention, mastered and due. */
export default function FlashcardStatsScreen() {
  const { data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload}>
      {(loaded) => <FlashcardStats data={loaded} />}
    </StatsScreen>
  );
}

function FlashcardStats({ data }: { data: StudyData }) {
  const stats = cardStats(data, new Date());
  const weekLabel = (start: Date) => `Week of ${shortDate(start)}`;
  return (
    <>
      <Tiles>
        <Tile icon="plus-circle-outline" label="Cards created" value={String(stats.created)} />
        <Tile icon="repeat" label="Total reviews" value={String(stats.totalReviews)} />
        <Tile icon="layers-outline" label="Unique cards reviewed" value={String(stats.uniqueReviewed)} />
        <Tile icon="medal-outline" label="Mastered" value={String(stats.mastered)} />
        <Tile icon="alarm" label="Due now" value={String(stats.due)} />
        <Tile icon="target" label="Accuracy" value={stats.accuracy === null ? '—' : `${stats.accuracy}%`} />
      </Tiles>
      {stats.due > 0 ? (
        <Button label={`Revise ${plural(stats.due, 'due card')}`} onPress={() => router.push({ pathname: '/revise', params: { due: '1' } })} className="mt-3" />
      ) : null}

      <Section
        title="Memory"
        note={
          stats.trackedSince
            ? `From ${plural(stats.trackedReviews, 'review')} recorded since ${shortDate(fromDayKey(stats.trackedSince))}. Total reviews also counts earlier ones.`
            : 'Accuracy, mastery and due dates start with your next rated card.'
        }
      >
        <Row label="Accuracy" detail="Reviews rated OK or Easy" value={stats.accuracy === null ? 'No data yet' : `${stats.accuracy}%`} />
        <Row
          label="Retention"
          detail="Still remembered on a later day"
          value={stats.retention.percent === null ? `Needs ${MIN_RETENTION_REVIEWS - stats.retention.reviews} more` : `${stats.retention.percent}%`}
        />
        <Row label="Learning" detail="Reviewed, not mastered yet" value={String(stats.learning)} />
        <Row label="New" detail="Not reviewed yet" value={String(stats.unseen)} />
        <Text className="text-xs text-muted">
          Hard cards come back the next day; OK and Easy space them 3, 7, 14, 30, then 60 days apart. A card is mastered once it reaches 30 days after at least 3 on-time successes.
        </Text>
      </Section>

      {stats.trackedReviews > 0 ? (
        <>
          <Section title="Reviews by week">
            <BarChart
              bars={stats.weeks.map((w) => ({
                key: String(w.start.getTime()),
                label: weekLabel(w.start),
                value: w.reviews,
                text: `${plural(w.reviews, 'review')}${w.accuracy === null ? '' : ` · ${w.accuracy}%`}`,
              }))}
            />
          </Section>
          <Section title="Cards mastered over time">
            <BarChart
              bars={stats.weeks.map((w) => ({ key: String(w.start.getTime()), label: weekLabel(w.start), value: w.mastered, text: plural(w.mastered, 'card') }))}
            />
          </Section>
        </>
      ) : null}

      {stats.difficult.length > 0 ? (
        <Section title="Difficult cards">
          {stats.difficult.map((card) => (
            <Row
              key={card.id}
              label={card.front}
              detail={`${card.deckName} · Hard ${card.hard} of ${plural(card.reviews, 'review')}`}
              onPress={() => router.push({ pathname: '/deck/[id]', params: { id: card.deckId } })}
            />
          ))}
        </Section>
      ) : null}

      <Section title="By deck">
        {stats.decks.length === 0 ? <Text className="text-sm text-muted">No decks yet.</Text> : null}
        {stats.decks.map((deck) => (
          <Row
            key={deck.deckId}
            label={deck.name}
            detail={`${plural(deck.cards, 'card')} · ${deck.mastered} mastered · ${deck.due} due`}
            value={deck.accuracy === null ? '—' : `${deck.accuracy}%`}
            onPress={() => router.push({ pathname: '/progress/deck/[id]', params: { id: deck.deckId } })}
          />
        ))}
      </Section>
    </>
  );
}

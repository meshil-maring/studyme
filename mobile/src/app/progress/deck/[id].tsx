import { router, Stack, useLocalSearchParams } from 'expo-router';
import { Text } from 'react-native';

import { BarChart, Meter, Row, Section, StatsScreen, Tile, Tiles } from '@/components/stats/parts';
import { dayTitle } from '@/components/study/activity-heatmap';
import { Button, plural } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useStudyData } from '@/hooks/use-study-data';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { cardWeeks, deckStats } from '@/lib/card-stats';
import { fromDayKey, shortDate } from '@/lib/dates';
import { schedules } from '@/lib/srs';
import { sessions } from '@/lib/time-stats';

/** One subject (deck): progress, accuracy, time and recent activity. */
export default function DeckStatsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload}>
      {(loaded) => <Subject data={loaded} deckId={id} />}
    </StatsScreen>
  );
}

function Subject({ data, deckId }: { data: StudyData; deckId: string }) {
  const today = new Date();
  const only: StudyData = {
    ...data,
    decks: data.decks.filter((d) => d.id === deckId),
    reviews: data.reviews.filter((r) => r.deckId === deckId),
  };
  const deck = deckStats(only, today)[0];
  if (!deck) return <Text className="mt-6 text-center text-base text-muted">This deck has been deleted.</Text>;

  const weeks = cardWeeks(only, today, schedules(only.reviews));
  const history = sessions(data.time.filter((t) => t.deckId === deckId)).reverse().slice(0, 10);

  return (
    <>
      <Stack.Screen options={{ title: deck.name }} />
      <Tiles>
        <Tile icon="clock-outline" label="Study time" value={formatStudyTotal(deck.studySeconds)} />
        <Tile icon="target" label="Accuracy" value={deck.accuracy === null ? '—' : `${deck.accuracy}%`} />
        <Tile icon="repeat" label="Reviews" value={String(deck.reviews)} />
        <Tile icon="alarm" label="Due now" value={String(deck.due)} />
      </Tiles>
      <Button label="Open deck" onPress={() => router.push({ pathname: '/deck/[id]', params: { id: deckId } })} className="mt-3" />

      <Section title="Learning progress">
        <Meter label="Reviewed" value={`${deck.reviewed} of ${plural(deck.cards, 'card')}`} percent={deck.cards ? (deck.reviewed / deck.cards) * 100 : 0} />
        <Meter label="Mastered" value={`${deck.mastered} of ${plural(deck.cards, 'card')}`} percent={deck.cards ? (deck.mastered / deck.cards) * 100 : 0} />
      </Section>

      {deck.reviews > 0 ? (
        <Section title="Reviews by week">
          <BarChart
            bars={weeks.map((w) => ({
              key: String(w.start.getTime()),
              label: `Week of ${shortDate(w.start)}`,
              value: w.reviews,
              text: `${plural(w.reviews, 'review')}${w.accuracy === null ? '' : ` · ${w.accuracy}%`}`,
            }))}
          />
        </Section>
      ) : null}

      <Section title="Recent activity">
        {history.length === 0 ? <Text className="text-sm text-muted">No sessions recorded yet.</Text> : null}
        {history.map((s) => (
          <Row key={s.id} label={dayTitle(fromDayKey(s.day), today)} value={formatStudyTotal(s.seconds)} />
        ))}
      </Section>
    </>
  );
}

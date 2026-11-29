import { router } from 'expo-router';
import { Text } from 'react-native';

import { Meter, Row, Section, StatsScreen } from '@/components/stats/parts';
import { plural } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useStudyData } from '@/hooks/use-study-data';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { deckStats, MIN_STANDING_REVIEWS, STRONG_ACCURACY, WEAK_ACCURACY, type DeckStats } from '@/lib/card-stats';

const open = (deckId: string) => router.push({ pathname: '/progress/deck/[id]', params: { id: deckId } });

/** Each deck is a subject: which are strong, which need work, and how they compare. */
export default function SubjectsScreen() {
  const { data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload}>
      {(loaded) => <Subjects data={loaded} />}
    </StatsScreen>
  );
}

function Subjects({ data }: { data: StudyData }) {
  const decks = deckStats(data, new Date());
  if (decks.length === 0) {
    return <Text className="mt-6 text-center text-base text-muted">Create a deck to see your subjects here.</Text>;
  }
  const rated = decks.filter((d) => d.accuracy !== null).sort((a, b) => b.accuracy! - a.accuracy!);
  const byTime = [...decks].sort((a, b) => b.studySeconds - a.studySeconds);
  const most = byTime[0].studySeconds;
  const list = (title: string, standing: DeckStats['standing'], empty: string) => {
    const found = decks.filter((d) => d.standing === standing);
    return (
      <Section title={title}>
        {found.length === 0 ? <Text className="text-sm text-muted">{empty}</Text> : null}
        {found.map((d) => (
          <Row key={d.deckId} label={d.name} detail={plural(d.reviews, 'review')} value={`${d.accuracy}%`} onPress={() => open(d.deckId)} />
        ))}
      </Section>
    );
  };

  return (
    <>
      <Text className="text-xs text-muted">
        A subject is a deck. It is strong at {STRONG_ACCURACY}% accuracy or more, and needs work under {WEAK_ACCURACY}%, once it has {MIN_STANDING_REVIEWS} reviews.
      </Text>
      {list('Strong subjects', 'strong', 'None yet.')}
      {list('Needs improvement', 'needs-work', 'None right now.')}

      {rated.length > 0 ? (
        <Section title="Accuracy compared">
          {rated.map((d) => (
            <Meter key={d.deckId} label={d.name} value={`${d.accuracy}%`} percent={d.accuracy!} />
          ))}
        </Section>
      ) : null}

      {most > 0 ? (
        <Section title="Study time compared">
          {byTime.map((d) => (
            <Meter key={d.deckId} label={d.name} value={formatStudyTotal(d.studySeconds)} percent={(d.studySeconds / most) * 100} />
          ))}
        </Section>
      ) : null}

      <Section title="All subjects">
        {decks.map((d) => (
          <Row
            key={d.deckId}
            label={d.name}
            detail={`${d.reviewed} of ${plural(d.cards, 'card')} reviewed · ${d.mastered} mastered`}
            value={formatStudyTotal(d.studySeconds)}
            onPress={() => open(d.deckId)}
          />
        ))}
      </Section>
    </>
  );
}

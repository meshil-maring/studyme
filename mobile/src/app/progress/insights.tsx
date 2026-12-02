import { router } from 'expo-router';
import { Text } from 'react-native';

import { Row, Section, StatsScreen } from '@/components/stats/parts';
import { TipList } from '@/components/stats/tip-list';
import { Button, plural } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useStudyData } from '@/hooks/use-study-data';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { deckStats, difficultCards } from '@/lib/card-stats';
import { habits, MIN_PREDICTION_DAYS, prediction, todayPlan, weekPlan } from '@/lib/insights';
import { schedules } from '@/lib/srs';

/**
 * Tips and plans worked out on the device from measured numbers. AI advice comes from the
 * student's own AI app, which reads the same numbers through MCP (get_study_stats).
 */
export default function InsightsScreen() {
  const { data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload} emptyText="Insights appear once you have studied.">
      {(loaded) => <Insights data={loaded} />}
    </StatsScreen>
  );
}

function Insights({ data }: { data: StudyData }) {
  const today = new Date();
  const plan = todayPlan(data, today);
  const week = weekPlan(data, today);
  const found = habits(data, today);
  const weak = deckStats(data, today).filter((d) => d.standing === 'needs-work');
  const difficult = difficultCards(data, schedules(data.reviews), 3);
  const ahead = prediction(data, today);

  return (
    <>
      <Text className="text-xs text-muted">
        Worked out on this device by fixed rules from your recorded study. No AI is used on this screen.
      </Text>

      <Section title="Today's plan">
        {plan.length === 0 ? <Text className="text-sm text-muted">All done for today.</Text> : <TipList tips={plan} />}
      </Section>

      {week.length > 0 ? (
        <Section title="Rest of this week" note="Shares out what is left of your weekly time goal, never less than your daily goal.">
          {week.map((d) => (
            <Row key={d.day} label={d.label} value={`${d.minutes} min`} />
          ))}
        </Section>
      ) : null}

      <Section title="Where you struggle">
        {weak.length + difficult.length === 0 ? (
          <Text className="text-sm text-muted">Nothing stands out from your reviews so far.</Text>
        ) : null}
        {weak.map((d) => (
          <Row key={d.deckId} label={d.name} detail="Subject" value={`${d.accuracy}%`} />
        ))}
        {difficult.map((c) => (
          <Row key={c.id} label={c.front} detail={`Card in ${c.deckName}`} value={`Hard ×${c.hard}`} />
        ))}
        {difficult.length > 0 ? (
          <Button label="Get help with hard cards" icon="sparkles-outline" variant="secondary" onPress={() => router.push('/card-coach')} />
        ) : null}
      </Section>

      {found.length > 0 ? (
        <Section title="Your habits">
          <TipList tips={found} />
        </Section>
      ) : null}

      <Section title="Looking ahead">
        {ahead ? (
          <>
            <Row label="Study days" value={`about ${ahead.studyDays}`} />
            <Row label="Study time" value={`about ${formatStudyTotal(ahead.seconds)}`} />
            <Row label="Cards reviewed" value={`about ${ahead.cards}`} />
            <Text className="text-xs text-muted">
              An estimate for the next 30 days if you carry on as in the last {plural(ahead.basedOnDays, 'day')}. It is not a prediction of marks or results.
            </Text>
          </>
        ) : (
          <Text className="text-sm text-muted">An estimate appears after {MIN_PREDICTION_DAYS} days of history.</Text>
        )}
      </Section>

      <Section title="Ask your AI app">
        <Text className="text-sm text-ink">
          Connect Claude or ChatGPT, then ask: “Look at my StudyMeAI study stats and make me a study plan for this week.”
        </Text>
        <Text className="text-xs text-muted">
          A connected AI app can read your study numbers and difficult cards. Its advice is its own suggestion, not a measurement.
        </Text>
        <Button label="Connect AI" onPress={() => router.push('/connect-ai')} />
      </Section>
    </>
  );
}

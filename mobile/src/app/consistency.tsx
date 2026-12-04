import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

import { ActivityViews } from '@/components/stats/activity-views';
import { GoalsSection } from '@/components/stats/goals-section';
import { Meter, Row, Section, StatsScreen, Tile, Tiles } from '@/components/stats/parts';
import { StudyCalendar } from '@/components/stats/study-calendar';
import { plural } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useStudyData } from '@/hooks/use-study-data';
import { challengeProgress, consistencyScore, SCORE_WEIGHTS } from '@/lib/consistency';
import { addDays, dayKey, fromDayKey, shortDate } from '@/lib/dates';
import { DAYS_PER_FREEZE, MAX_FREEZES, goalStreaks } from '@/lib/streaks';

/**
 * The study habit: streaks and freezes, score, goals, calendar and challenges. The goals and the
 * study reminder are changed in Study settings (app/progress/settings.tsx).
 */
export default function ConsistencyScreen() {
  const { data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload} emptyText="Reach your daily study goal to start a streak. Your stats will build up here.">
      {(loaded) => <Consistency data={loaded} />}
    </StatsScreen>
  );
}

const dateText = (key: string, today: Date) => {
  const date = fromDayKey(key);
  return date.getFullYear() === today.getFullYear() ? shortDate(date) : `${shortDate(date)}, ${date.getFullYear()}`;
};

function Consistency({ data }: { data: StudyData }) {
  const today = new Date();
  const { activity, goals } = data;
  const streak = goalStreaks(activity, goals, today);
  const frozen = new Set(streak.frozen);
  const score = consistencyScore(activity, goals, today);
  const studied = (length: number) =>
    Array.from({ length }, (_, i) => dayKey(addDays(today, -i))).filter((day) => activity.has(day)).length;
  const week = studied(7);
  const month = studied(30);
  const challenges = challengeProgress(activity, today);

  return (
    <>
      <Tiles>
        <Tile highlight icon="fire" label="Current streak" value={plural(streak.current, 'day')} />
        <Tile icon="trophy-outline" label="Best streak" value={plural(streak.longest, 'day')} />
      </Tiles>

      <Section
        title="Streak freezes"
        note={`A day counts for your streak once your study time reaches your daily goal. Every ${DAYS_PER_FREEZE} streak days in a streak earn a freeze (you can hold ${MAX_FREEZES}). A missed day uses one by itself, if you hold enough to cover every day missed.`}
      >
        <Row label="Freezes ready" value={`${streak.freezes} of ${MAX_FREEZES}`} />
        <Row
          label="Freezes used"
          detail={streak.frozen.length > 0 ? `Last on ${dateText(streak.frozen[streak.frozen.length - 1], today)}` : undefined}
          value={String(streak.frozen.length)}
        />
      </Section>

      {score ? (
        <Section
          title="Consistency score"
          note={`${SCORE_WEIGHTS.regular} points for how many of the last ${score.days} days you studied, ${SCORE_WEIGHTS.goal} for how many met your daily goal. Studying longer than your goal adds nothing.`}
        >
          <Meter label="Score" value={`${score.score} of 100`} percent={score.score} />
          <Row label="Days studied" value={`${score.studied} of ${score.days}`} />
          <Row label="Daily goal met" value={`${score.goalMet} of ${score.days}`} />
        </Section>
      ) : null}

      <GoalsSection data={data} today={today} />

      <Section title="How regular you are">
        <Meter label="Last 7 days" value={`${week} of 7 days`} percent={(week / 7) * 100} accessibilityLabel={`Last 7 days: studied ${week} of 7 days`} />
        <Meter label="Last 30 days" value={`${month} of 30 days`} percent={(month / 30) * 100} accessibilityLabel={`Last 30 days: studied ${month} of 30 days`} />
      </Section>

      <Section
        title="Calendar"
        note="A filled day reached your daily goal and counts for your streak; the darker, the longer you studied. A yellow outline marks a day with some study, but under the goal. A dashed ring marks a day covered by a streak freeze."
      >
        <StudyCalendar activity={activity} goals={goals} today={today} frozen={frozen} />
      </Section>

      <Section title="Activity">
        <ActivityViews activity={activity} goals={goals} frozen={frozen} today={today} />
      </Section>

      {(['week', 'month'] as const).map((period) => (
        <Section key={period} title={period === 'week' ? "This week's challenges" : "This month's challenges"}>
          {challenges
            .filter((c) => c.period === period)
            .map((c) => (
              <Meter
                key={c.id}
                label={c.title}
                value={c.done ? 'Done ✓' : `${c.value} of ${c.target}${c.measure === 'minutes' ? ' min' : ''}`}
                percent={(c.value / c.target) * 100}
              />
            ))}
        </Section>
      ))}

      <Section title="Streak history">
        {streak.runs
          .slice(-5)
          .reverse()
          .map((run) => (
            <Row
              key={run.start}
              label={plural(run.studied.length, 'study day')}
              detail={run.start === run.end ? dateText(run.start, today) : `${dateText(run.start, today)} – ${dateText(run.end, today)}`}
            />
          ))}
      </Section>

      <View className="mt-6 items-center">
        <Pressable onPress={() => router.push({ pathname: '/help/[topic]', params: { topic: 'streak' } })} accessibilityRole="link" hitSlop={8}>
          <Text className="text-sm font-semibold text-muted underline">How streaks are counted</Text>
        </Pressable>
      </View>
    </>
  );
}

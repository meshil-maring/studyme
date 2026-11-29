import { Text, View } from 'react-native';

import { Glyph, type DashboardIcon } from '@/components/stats/dashboard-parts';
import { Meter, Row, Section, StatsScreen } from '@/components/stats/parts';
import { plural, useColors } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useStudyData } from '@/hooks/use-study-data';
import { achievements, CATEGORY_NAMES, POINTS, type Category } from '@/lib/achievements';
import { fromDayKey, shortDate } from '@/lib/dates';

const ICONS: Record<Category, DashboardIcon> = {
  streak: 'fire',
  time: 'clock-outline',
  cards: 'layers-outline',
  consistency: 'calendar-month-outline',
  challenge: 'flag-outline',
};

const dateText = (day: string) => `${shortDate(fromDayKey(day))}, ${day.slice(0, 4)}`;

/** Level, points, badges and the history of what was earned. */
export default function AchievementsScreen() {
  const { data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload}>
      {(loaded) => <Achievements data={loaded} />}
    </StatsScreen>
  );
}

function Achievements({ data }: { data: StudyData }) {
  const colors = useColors();
  const { list, earned, challenges, level } = achievements(data, new Date());
  return (
    <>
      <View className="gap-3 rounded-2xl border border-line bg-surface p-3">
        <Text className="text-2xl font-extrabold text-ink">Level {level.level}</Text>
        <Meter label={plural(level.points, 'study point')} value={`${level.next - level.points} to level ${level.level + 1}`} percent={((level.points - level.from) / (level.next - level.from)) * 100} />
        <Text className="text-xs text-muted">
          Points: {POINTS.card} per card reviewed, {POINTS.minute} per minute studied (up to {POINTS.minutesPerDay} a day), {POINTS.goalDay} per daily goal met, {POINTS.challenge} per challenge and {POINTS.achievement} per badge.
        </Text>
      </View>

      {(Object.keys(CATEGORY_NAMES) as Category[]).map((category) => (
        <Section key={category} title={CATEGORY_NAMES[category]}>
          {list
            .filter((a) => a.category === category)
            .map((a) => (
              <View
                key={a.id}
                accessible
                accessibilityLabel={`${a.title}: ${a.earnedOn ? `earned ${dateText(a.earnedOn)}` : `${a.value} of ${a.target}`}`}
                className="flex-row items-center gap-3"
              >
                <View className={`h-12 w-12 items-center justify-center rounded-full ${a.earnedOn ? 'bg-calm-soft' : 'bg-card'}`}>
                  <Glyph name={a.earnedOn ? ICONS[category] : 'lock-outline'} size={34} color={a.earnedOn ? colors.primary : colors.faint} />
                </View>
                <View className="flex-1">
                  <Text className={`text-base font-bold ${a.earnedOn ? 'text-ink' : 'text-muted'}`}>{a.title}</Text>
                  <Text className="text-xs text-muted">{a.earnedOn ? `Earned ${dateText(a.earnedOn)}` : `${a.value} of ${a.target}`}</Text>
                </View>
              </View>
            ))}
        </Section>
      ))}

      <Section title="History">
        {earned.length + challenges.length === 0 ? <Text className="text-sm text-muted">Nothing earned yet.</Text> : null}
        {[
          ...earned.map((a) => ({ key: a.id, title: a.title, day: a.earnedOn! })),
          ...challenges.map((c) => ({ key: `${c.challenge.id}-${c.day}`, title: `Challenge: ${c.challenge.title}`, day: c.day })),
        ]
          .sort((a, b) => b.day.localeCompare(a.day))
          .slice(0, 30)
          .map((item) => (
            <Row key={item.key} label={item.title} value={dateText(item.day)} />
          ))}
      </Section>
    </>
  );
}

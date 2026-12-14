import { Text, View } from 'react-native';

import { Glyph, type DashboardIcon } from '@/components/stats/dashboard-parts';
import { Meter, Row, Section, StatsScreen } from '@/components/stats/parts';
import { useColors } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useStudyData } from '@/hooks/use-study-data';
import { achievements, todayNudge, CATEGORY_NAMES, type Achievement, XP, XP_LOSSES, XP_SOURCES, type Category, type XpSource } from '@/lib/achievements';
import { fromDayKey, shortDate } from '@/lib/dates';

const ICONS: Record<Category, DashboardIcon> = {
  streak: 'fire',
  time: 'clock-outline',
  cards: 'layers-outline',
  paths: 'map-marker-path',
  practice: 'code-braces',
  quiz: 'help-circle-outline',
  consistency: 'calendar-month-outline',
  challenge: 'flag-outline',
};

const signed = (n: number) => `${n < 0 ? '−' : '+'}${Math.abs(n).toLocaleString()}`;

const EARN: [string, string][] = [
  ['Each streak day (daily goal reached)', `+${XP.streakDay} × streak day (up to +${XP.streakDay * XP.streakDays})`],
  ['Daily goal met', `+${XP.goalDay}`],
  ['Flashcard reviewed', `+${XP.card} (up to ${XP.cardsPerDay} a day)`],
  ['Minute studied', `+${XP.minute} (up to ${XP.minutesPerDay} a day)`],
  ['Quiz finished', `+${XP.quiz} to +${XP.quiz + XP.quizScore} by score`],
  ['Exercise solved on your own', `+${XP.exercise.easy} to +${XP.exercise.hard}`],
  ['Planned path session done', `+${XP.session}`],
  ['Path topic finished on a study day', `+${XP.topic} (project +${XP.project})`],
  [`Learning path finished (${XP.pathDoneShare * 100}%+ of topics done)`, `+${XP.path}`],
  ['Challenge completed', `+${XP.challenge}`],
  ['Badge earned', `+${XP.achievement}`],
  ['Unbreakable badge earned', `+${XP.unbreakable}`],
];

/** What it is, how to avoid it, and the XP. */
const LOSE: [string, string, string][] = [
  ['Missing a planned path session', `Not if you studied the path ${XP.missedExcuseMinutes}+ min that day, and back when you make it up`, signed(XP.missedSession)],
  ['Skipping a step of a path topic', 'Back when you undo the skip or do the step', `${signed(XP.skippedStep.learn)} to ${signed(XP.skippedStep.quiz)}`],
  [`Losing a streak of ${XP.lostStreakDays}+ days`, 'A streak freeze saves it', signed(XP.lostStreak)],
];

const dateText = (day: string) => `${shortDate(fromDayKey(day))}, ${day.slice(0, 4)}`;

/** Level, XP and where it came from, badges and the history of what was earned. */
export default function AchievementsScreen() {
  const { data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload}>
      {(loaded) => <Achievements data={loaded} />}
    </StatsScreen>
  );
}

function Achievements({ data }: { data: StudyData }) {
  const { list, earned, challenges, level } = achievements(data, new Date());
  return (
    <>
      <View className="gap-3 rounded-2xl border border-line bg-surface p-3">
        <View className="flex-row items-end justify-between">
          <Text className="text-2xl font-extrabold text-ink">Level {level.level}</Text>
          <Text className="text-sm text-muted">
            {signed(level.today)} XP today · {signed(level.week)} this week
          </Text>
        </View>
        <Meter label={`${level.points.toLocaleString()} XP`} value={`${(level.next - level.points).toLocaleString()} to level ${level.level + 1}`} percent={((level.points - level.from) / (level.next - level.from)) * 100} />
        <Text className={`text-sm font-bold ${todayNudge(level).warn ? 'text-alert' : 'text-primary'}`}>{todayNudge(level).text}</Text>
      </View>

      <UnbreakableShelf list={list} />

      <Section title="Where your XP comes from">
        {(Object.keys(XP_SOURCES) as XpSource[])
          .filter((source) => level.bySource[source] > 0 && !XP_LOSSES.includes(source))
          .sort((a, b) => level.bySource[b] - level.bySource[a])
          .map((source) => (
            <Meter
              key={source}
              label={XP_SOURCES[source]}
              value={`${level.bySource[source].toLocaleString()} XP`}
              percent={level.points ? (level.bySource[source] / level.points) * 100 : 0}
            />
          ))}
        {level.points === 0 ? <Text className="text-sm text-muted">Study anything to earn your first XP.</Text> : null}
      </Section>

      {XP_LOSSES.some((source) => level.bySource[source] < 0) ? (
        <Section title="XP lost" note="Do the catch-up session your path plans for a missed one, or a step you skipped, and its XP comes back.">
          {XP_LOSSES.filter((source) => level.bySource[source] < 0).map((source) => (
            <View key={source} className="flex-row items-center justify-between">
              <Text className="text-base font-bold text-ink">{XP_SOURCES[source]}</Text>
              <Text className="text-sm font-bold text-alert">{level.bySource[source].toLocaleString()} XP</Text>
            </View>
          ))}
        </Section>
      ) : null}

      <Section title="How to earn XP" note="Studying a little every day earns the most: the streak bonus grows each day of your streak, while cards and minutes stop counting after a day's limit. A glance under 30 seconds isn't study.">
        {EARN.map(([label, value]) => (
          <Row key={label} label={label} value={value} />
        ))}
        <Text className="pt-1 text-sm font-bold text-ink">You lose XP for</Text>
        {LOSE.map(([label, detail, value]) => (
          <Row key={label} label={label} detail={detail} value={value} />
        ))}
      </Section>

      {(Object.keys(CATEGORY_NAMES) as Category[]).map((category) => (
        <Section key={category} title={CATEGORY_NAMES[category]}>
          {list
            .filter((a) => a.category === category && !a.unbreakable) // those are in their own section above
            .map((a) => (
              <Badge key={a.id} achievement={a} icon={ICONS[category]} />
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

/** One badge: earned in colour, locked with its progress. Unbreakable ones stand out in orange. */
function Badge({ achievement: a, icon }: { achievement: Achievement; icon: DashboardIcon }) {
  const colors = useColors();
  const top = a.unbreakable;
  const circle = a.earnedOn ? (top ? 'bg-cta' : 'bg-calm-soft') : top ? 'border-2 border-cta bg-card' : 'bg-card';
  const glyph: DashboardIcon = top ? (a.earnedOn ? 'shield-star' : 'shield-lock-outline') : a.earnedOn ? icon : 'lock-outline';
  const color = a.earnedOn ? (top ? colors.white : colors.primary) : top ? colors.cta : colors.faint;
  return (
    <View
      accessible
      accessibilityLabel={`${a.title}: ${a.earnedOn ? `earned ${dateText(a.earnedOn)}` : `${a.value.toLocaleString()} of ${a.target.toLocaleString()}`}`}
      className={`flex-row items-center gap-3 ${top ? 'rounded-2xl border border-cta p-2' : ''}`}
    >
      <View className={`h-12 w-12 items-center justify-center rounded-full ${circle}`}>
        <Glyph name={glyph} size={top ? 30 : 34} color={color} />
      </View>
      <View className="flex-1 gap-1">
        {top ? <Text className="text-xs font-extrabold tracking-widest text-cta">UNBREAKABLE · +{XP.unbreakable} XP</Text> : null}
        <Text className={`text-base font-bold ${a.earnedOn ? 'text-ink' : 'text-muted'}`}>{top ? a.title.replace(/^Unbreakable: /, '') : a.title}</Text>
        {a.earnedOn ? (
          <Text className="text-xs text-muted">Earned {dateText(a.earnedOn)}</Text>
        ) : (
          <>
            <View className="h-1.5 overflow-hidden rounded-full bg-line">
              <View className={`h-1.5 rounded-full ${top ? 'bg-cta' : 'bg-primary'}`} style={{ width: `${Math.min(100, (a.value / a.target) * 100)}%` }} />
            </View>
            <Text className="text-xs text-muted">
              {a.value.toLocaleString()} of {a.target.toLocaleString()}
            </Text>
          </>
        )}
      </View>
    </View>
  );
}

/** The top badge of every category, together: the long goals to aim for. */
function UnbreakableShelf({ list }: { list: Achievement[] }) {
  const top = list.filter((a) => a.unbreakable);
  const done = top.filter((a) => a.earnedOn).length;
  return (
    <Section title={`Unbreakable · ${done} of ${top.length}`} note="The hardest badge in every category. Each one is worth a lot of XP.">
      {top.map((a) => (
        <Badge key={a.id} achievement={a} icon={ICONS[a.category]} />
      ))}
    </Section>
  );
}

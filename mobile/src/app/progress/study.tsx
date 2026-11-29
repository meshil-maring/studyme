import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { BarChart, Choices, Meter, Pager, Row, Section, StatsScreen, Tile, Tiles } from '@/components/stats/parts';
import { dayTitle } from '@/components/study/activity-heatmap';
import { WeeklyChart } from '@/components/study/weekly-chart';
import { plural } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useStudyData } from '@/hooks/use-study-data';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { fromDayKey, MONTHS, WEEKDAY_NAMES } from '@/lib/dates';
import { oldestOffset } from '@/lib/reports';
import { bestDay, monthlyTotals, sumDays, weekdayCounts, weeklyTotals } from '@/lib/study-stats';
import { periodRange, sessions, timeStats, type Period, type Share } from '@/lib/time-stats';

const PERIOD_CHOICES = [
  { key: 'day', label: 'Day' },
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'year', label: 'Year' },
] as const;

const PREVIOUS = { day: 'the day before', week: 'the week before', month: 'the month before', year: 'the year before' };
const HISTORY_PAGE = 10;

/** Study time: by period, against the period before, records and history. */
export default function StudyStatsScreen() {
  const { data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload} emptyText="Study a card or read a note. Your study time will show here.">
      {(loaded) => <StudyStats data={loaded} />}
    </StatsScreen>
  );
}

/** "12 min more than the week before." */
function compare(period: Period, now: number, before: number): string {
  if (Math.abs(now - before) < 60) return `About the same as ${PREVIOUS[period]}.`;
  return `${formatStudyTotal(Math.abs(now - before))} ${now > before ? 'more' : 'less'} than ${PREVIOUS[period]}.`;
}

/** The furthest back there is anything to see. */
function canGoBack(data: StudyData, period: Period, today: Date, offset: number): boolean {
  const first = [...data.activity.keys()].sort()[0];
  if (!first) return false;
  if (period === 'week' || period === 'month') return offset > oldestOffset(data, period, today);
  return periodRange(period, today, offset).start > fromDayKey(first) && periodRange(period, today, offset - 1).end >= fromDayKey(first);
}

function StudyStats({ data }: { data: StudyData }) {
  const today = new Date();
  const [period, setPeriod] = useState<Period>('week');
  const [offset, setOffset] = useState(0);
  const [shown, setShown] = useState(HISTORY_PAGE);
  const stats = timeStats(data, period, today, offset);

  const total = sumDays(data.activity.values());
  const mostTime = bestDay(data.activity, 'seconds');
  const mostCards = bestDay(data.activity, 'cards');
  const weekdays = weekdayCounts(data.activity);
  const usualWeekday = weekdays.indexOf(Math.max(...weekdays));
  const history = sessions(data.time).reverse();
  const deckName = new Map(data.decks.map((d) => [d.id, d.name]));
  const dateOf = (day: string) => {
    const date = fromDayKey(day);
    const title = dayTitle(date, today);
    return date.getFullYear() === today.getFullYear() ? title : `${title}, ${date.getFullYear()}`;
  };

  return (
    <>
      <View className="gap-3">
        <Choices
          options={PERIOD_CHOICES}
          value={period}
          onChange={(next) => {
            setPeriod(next);
            setOffset(0);
          }}
        />
        <Pager
          label={stats.range.label}
          onPrevious={canGoBack(data, period, today, offset) ? () => setOffset(offset - 1) : undefined}
          onNext={offset < 0 ? () => setOffset(offset + 1) : undefined}
        />
        <Tiles>
          <Tile icon="clock-outline" label="Study time" value={formatStudyTotal(stats.seconds)} />
          {period === 'day' ? (
            <Tile icon="layers-outline" label="Cards reviewed" value={String(stats.cards)} />
          ) : (
            <Tile icon="speedometer" label="Daily average" value={formatStudyTotal(stats.dailyAverageSeconds)} />
          )}
          <Tile icon="play-circle-outline" label="Sessions" value={String(stats.sessionCount)} />
          <Tile icon="timer-sand" label="Average session" value={stats.sessionCount > 0 ? formatStudyTotal(stats.averageSessionSeconds) : '—'} />
        </Tiles>
        <Text className="text-sm text-muted">{compare(period, stats.seconds, stats.previousSeconds)}</Text>
      </View>

      <Section
        title={period === 'day' ? 'By hour' : period === 'year' ? 'By month' : 'By day'}
        note={period === 'day' ? 'Hours are known for sessions recorded from this version of the app on.' : undefined}
      >
        <BarChart
          key={`${period}-${offset}`}
          bars={stats.buckets.map((b) => ({ key: b.key, label: b.label, value: b.seconds, text: formatStudyTotal(b.seconds) }))}
        />
        {period !== 'day' && stats.bestDay ? (
          <Row label="Most productive day" detail={dateOf(stats.bestDay.day)} value={formatStudyTotal(stats.bestDay.seconds)} />
        ) : null}
      </Section>

      {stats.bestTimeOfDay && stats.bestTimeOfDay.seconds > 0 ? (
        <Section title="Time of day">
          {stats.timeOfDay.map((part) => (
            <Meter
              key={part.label}
              label={`${part.label} (${part.hours})`}
              value={formatStudyTotal(part.seconds)}
              percent={(part.seconds / stats.bestTimeOfDay!.seconds) * 100}
            />
          ))}
        </Section>
      ) : null}

      <Shares title="Time by subject" shares={stats.deckTime} />
      <Shares title="Note reading by folder" shares={stats.readingTime} />

      <Section title="All time">
        <Row label="Days studied" value={plural(total.days, 'day')} />
        <Row label="Study time" value={formatStudyTotal(total.seconds)} />
        <Row label="Cards reviewed" value={plural(total.cards, 'card')} />
        <Row label="Time per study day" value={formatStudyTotal(total.seconds / total.days)} />
        <Row label="Cards per study day" value={plural(Math.round(total.cards / total.days), 'card')} />
      </Section>

      <Section title="Last 8 weeks">
        <WeeklyChart weeks={weeklyTotals(data.activity, today, 8)} />
      </Section>

      <Section title="Your records">
        {mostTime ? <Row label="Longest study day" detail={dateOf(mostTime.day)} value={formatStudyTotal(mostTime.seconds)} /> : null}
        {mostCards ? <Row label="Most cards in a day" detail={dateOf(mostCards.day)} value={plural(mostCards.cards, 'card')} /> : null}
        <Row label="Your usual day" detail={`Studied on ${plural(weekdays[usualWeekday], WEEKDAY_NAMES[usualWeekday])}`} value={WEEKDAY_NAMES[usualWeekday]} />
      </Section>

      <Section title="Months">
        {monthlyTotals(data.activity).map((m) => (
          <Row
            key={`${m.year}-${m.month}`}
            label={`${MONTHS[m.month]} ${m.year}`}
            detail={`${plural(m.days, 'day')} studied`}
            value={[m.seconds > 0 ? formatStudyTotal(m.seconds) : '', m.cards > 0 ? plural(m.cards, 'card') : ''].filter(Boolean).join(' · ')}
          />
        ))}
      </Section>

      <Section title="Study history">
        {history.length === 0 ? <Text className="text-sm text-muted">Sessions are listed from your next study on.</Text> : null}
        {history.slice(0, shown).map((s) => (
          <Row
            key={s.id}
            label={
              s.type === 'reading'
                ? `Read a note${data.noteFolders.get(s.noteId ?? '') ? ` in ${data.noteFolders.get(s.noteId ?? '')}` : ''}`
                : s.deckIds.map((id) => deckName.get(id) ?? 'Deleted deck').join(', ')
            }
            detail={dateOf(s.day)}
            value={formatStudyTotal(s.seconds)}
          />
        ))}
        {history.length > shown ? (
          <Pressable onPress={() => setShown(shown + HISTORY_PAGE)} accessibilityRole="button" hitSlop={8} className="self-center">
            <Text className="text-sm font-semibold text-ink underline">Show more</Text>
          </Pressable>
        ) : null}
      </Section>
    </>
  );
}

function Shares({ title, shares }: { title: string; shares: Share[] }) {
  if (shares.length === 0) return null;
  return (
    <Section title={title}>
      {shares.map((share) => (
        <Meter key={share.key} label={share.name} value={formatStudyTotal(share.seconds)} percent={(share.seconds / shares[0].seconds) * 100} />
      ))}
    </Section>
  );
}

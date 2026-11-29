import { useState } from 'react';
import { Text, View } from 'react-native';

import { Choices, Pager, Row, Section, StatsScreen } from '@/components/stats/parts';
import { plural } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useStudyData } from '@/hooks/use-study-data';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { oldestOffset, report, type ReportKind } from '@/lib/reports';

const KINDS = [
  { key: 'week', label: 'Weekly' },
  { key: 'month', label: 'Monthly' },
] as const;

/** Weekly and monthly reports, back to the first study. */
export default function ReportsScreen() {
  const { data, failed, reload } = useStudyData();
  return (
    <StatsScreen data={data} failed={failed} reload={reload} emptyText="Reports start once you have studied.">
      {(loaded) => <Reports data={loaded} />}
    </StatsScreen>
  );
}

/** " (+3)" against the period before; nothing when unchanged. */
const change = (now: number, before: number, text: (n: number) => string = String) =>
  now === before ? 'Same as before' : `${now > before ? '+' : '−'}${text(Math.abs(now - before))} on before`;

function Reports({ data }: { data: StudyData }) {
  const today = new Date();
  const [kind, setKind] = useState<ReportKind>('week');
  const [offset, setOffset] = useState(0);
  const r = report(data, kind, today, offset);

  return (
    <>
      <View className="gap-3">
        <Choices
          options={KINDS}
          value={kind}
          onChange={(next) => {
            setKind(next);
            setOffset(0);
          }}
        />
        <Pager
          label={r.range.label}
          onPrevious={offset > oldestOffset(data, kind, today) ? () => setOffset(offset - 1) : undefined}
          onNext={offset < 0 ? () => setOffset(offset + 1) : undefined}
        />
        {offset === 0 ? (
          <Text className="text-xs text-muted">Still in progress: compared with the same number of days before.</Text>
        ) : null}
      </View>

      <Section title="Summary">
        <Row label="Study time" detail={change(r.seconds, r.previous.seconds, formatStudyTotal)} value={formatStudyTotal(r.seconds)} />
        <Row label="Active days" detail={change(r.activeDays, r.previous.activeDays)} value={`${r.activeDays} of ${r.days}`} />
        <Row label="Daily goal met" value={plural(r.goalMet, 'day')} />
        {r.weeklyGoal ? <Row label="Weekly goal" value={r.weeklyGoal.met ? 'Met ✓' : 'Not met'} /> : null}
        <Row label="Flashcards reviewed" detail={change(r.cards, r.previous.cards)} value={String(r.cards)} />
        <Row
          label="Accuracy"
          detail={r.previous.accuracy === null ? undefined : `${r.previous.accuracy}% before`}
          value={r.accuracy === null ? 'No reviews' : `${r.accuracy}%`}
        />
        <Row label="Cards newly mastered" value={String(r.newlyMastered)} />
      </Section>

      {r.decks.length > 0 ? (
        <Section title="Subjects">
          {r.decks.map((d) => (
            <Row
              key={d.deckId}
              label={d.name}
              detail={`${plural(d.reviews, 'review')}${d.accuracy === null ? '' : ` · ${d.accuracy}%`}`}
              value={formatStudyTotal(d.seconds)}
            />
          ))}
        </Section>
      ) : null}

      <Section title="Achievements earned">
        {r.achievements.length === 0 ? <Text className="text-sm text-muted">None this time.</Text> : null}
        {r.achievements.map((a) => (
          <Row key={a.id} label={a.title} />
        ))}
      </Section>

      <Section title="To improve">
        {r.toImprove.length === 0 ? <Text className="text-sm text-muted">Nothing stands out. Keep going.</Text> : null}
        {r.toImprove.map((line) => (
          <Text key={line} className="text-sm text-ink">
            • {line}
          </Text>
        ))}
      </Section>
    </>
  );
}

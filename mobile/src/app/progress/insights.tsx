import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import { AiErrorBox, AiInlineGate, useUpdateAiUsage } from '@/components/ai/ai-parts';
import { Row, Section, StatsScreen } from '@/components/stats/parts';
import { TipList } from '@/components/stats/tip-list';
import { Button, plural, useColors } from '@/components/ui';
import type { StudyData } from '@/data/analytics';
import { useQuizData } from '@/hooks/use-quiz-data';
import { useStudyData } from '@/hooks/use-study-data';
import { formatStudyTotal } from '@/hooks/use-study-timer';
import { difficultCards } from '@/lib/card-stats';
import { habits, MIN_PREDICTION_DAYS, prediction, weekPlan } from '@/lib/insights';
import { change, learningSnapshot, nextActions, type LearningSnapshot, type TopicResult } from '@/lib/learning';
import type { QuizData } from '@/lib/quiz-stats';
import { schedules } from '@/lib/srs';
import { AiRequestError, runAi } from '@/services/ai-api';

/**
 * The learning dashboard: overview, strong and weak topics, what to revise, consistency, this week
 * against last, and next steps, all measured on the device by fixed rules from the student's
 * reviews, study time and quizzes (lib/learning.ts). The AI can then explain those numbers in
 * words; the server removes anything it says that they don't back up.
 */
export default function InsightsScreen() {
  const { data, failed, reload } = useStudyData();
  const quizzes = useQuizData();
  return (
    <StatsScreen data={quizzes ? data : null} failed={failed} reload={reload} emptyText="Insights appear once you have studied.">
      {(loaded) => <Insights data={loaded} quizzes={quizzes!} />}
    </StatsScreen>
  );
}

const pct = (value: number | null) => (value === null ? '—' : `${value}%`);

function Topics({ topics, empty }: { topics: TopicResult[]; empty: string }) {
  if (topics.length === 0) return <Text className="text-sm text-muted">{empty}</Text>;
  return (
    <>
      {topics.map((t) => (
        <Row
          key={`${t.kind}-${t.id}`}
          label={t.name}
          detail={`${t.kind === 'subject' ? 'Flashcards' : 'Quizzes'} · ${t.basis}`}
          value={`${t.percent}%`}
          onPress={() =>
            t.kind === 'subject' ? router.push({ pathname: '/deck/[id]', params: { id: t.id } }) : router.push({ pathname: '/quiz/[id]', params: { id: t.id } })
          }
        />
      ))}
    </>
  );
}

function Insights({ data, quizzes }: { data: StudyData; quizzes: QuizData }) {
  const today = new Date();
  const snapshot = learningSnapshot(data, quizzes, today);
  const actions = nextActions(data, snapshot, today);
  const week = weekPlan(data, today);
  const found = habits(data, today);
  const difficult = difficultCards(data, schedules(data.reviews), 3);
  const ahead = prediction(data, today);
  const { thisWeek, lastWeek, overview, consistency } = snapshot;

  return (
    <>
      <Text className="text-xs text-muted">
        Worked out on this device by fixed rules from your recorded study and quizzes. Only the “Explain with AI” part uses AI.
      </Text>

      <Section title="Learning overview">
        <Row label="Current streak" value={plural(overview.currentStreak, 'day')} />
        <Row label="Cards reviewed" detail="At least once" value={String(overview.cardsReviewed)} />
        <Row label="Cards mastered" value={String(overview.cardsMastered)} />
        <Row label="Cards due now" value={String(overview.cardsDue)} />
        <Row label="Quizzes taken" value={String(overview.quizzesTaken)} onPress={() => router.push('/progress/quizzes')} />
      </Section>

      <Section title="Suggested next actions">
        {actions.length === 0 ? <Text className="text-sm text-muted">All done for today.</Text> : <TipList tips={actions} />}
      </Section>

      <Section title="Strong topics" note="Subjects and quiz topics with 80% or more right, once there are at least 10 answers.">
        <Topics topics={snapshot.strong} empty="None yet: keep reviewing and taking quizzes." />
      </Section>

      <Section title="Weak topics" note="Under 60% right, once there are at least 10 answers.">
        <Topics topics={snapshot.weak} empty="Nothing stands out from your reviews and quizzes so far." />
        {difficult.map((c) => (
          <Row key={c.id} label={c.front} detail={`Card in ${c.deckName}`} value={`Hard ×${c.hard}`} />
        ))}
        {difficult.length > 0 ? (
          <Button label="Get help with hard cards" icon="sparkles-outline" variant="secondary" onPress={() => router.push('/card-coach')} />
        ) : null}
      </Section>

      <Section title="Revision recommendations" note="Due cards come from spaced repetition; quiz questions stay until you answer them right.">
        {snapshot.revision.length === 0 && snapshot.quizRetries.length === 0 ? <Text className="text-sm text-muted">Nothing to revise right now.</Text> : null}
        {snapshot.revision.map((r) => (
          <Row key={r.deckId} label={r.deck} detail="Cards due" value={String(r.due)} onPress={() => router.push({ pathname: '/deck/[id]', params: { id: r.deckId } })} />
        ))}
        {snapshot.quizRetries.map((q) => (
          <Row
            key={q.quizId}
            label={q.title}
            detail="Quiz questions to get right"
            value={String(q.questions)}
            onPress={() => router.push({ pathname: '/quiz-play', params: { quizId: q.quizId, mode: 'wrong' } })}
          />
        ))}
        {week.length > 0 ? (
          <>
            <Text className="pt-1 text-sm font-bold text-ink">Rest of this week</Text>
            {week.map((d) => (
              <Row key={d.day} label={d.label} value={`${d.minutes} min`} />
            ))}
          </>
        ) : null}
      </Section>

      <Section title="Learning consistency">
        <Row label="Consistency score" detail="Days studied and daily goals met, last 28 days" value={consistency.score === null ? '—' : `${consistency.score}/100`} />
        <Row label="Days studied" detail="Last 14 days" value={`${consistency.daysStudiedLast14} of 14`} />
        <Row label="Longest streak" value={plural(consistency.longestStreak, 'day')} />
        {found.length > 0 ? <TipList tips={found} /> : null}
      </Section>

      <Section title="Weekly insights" note="The last 7 days compared with the 7 before.">
        <Row label="Days studied" detail={change(thisWeek.daysStudied, lastWeek.daysStudied) ?? undefined} value={String(thisWeek.daysStudied)} />
        <Row label="Study time" detail={change(thisWeek.minutes, lastWeek.minutes, ' min') ?? undefined} value={`${thisWeek.minutes} min`} />
        <Row label="Card reviews" detail={change(thisWeek.cardReviews, lastWeek.cardReviews) ?? undefined} value={String(thisWeek.cardReviews)} />
        <Row label="Cards remembered" detail={change(thisWeek.cardAccuracy, lastWeek.cardAccuracy, '%') ?? undefined} value={pct(thisWeek.cardAccuracy)} />
        <Row label="Quiz score" detail={change(thisWeek.quizPercent, lastWeek.quizPercent, '%') ?? undefined} value={pct(thisWeek.quizPercent)} />
        {snapshot.quizProgress.length > 0 ? (
          <>
            <Text className="pt-1 text-sm font-bold text-ink">Quiz improvement</Text>
            {snapshot.quizProgress.map((q) => (
              <Row key={q.name} label={q.name} detail="First attempt → latest" value={`${q.first}% → ${q.latest}%`} />
            ))}
          </>
        ) : null}
      </Section>

      <AiExplain snapshot={snapshot} />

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

/** The measured numbers explained in words by the in-app AI, with next steps that follow from them. */
function AiExplain({ snapshot }: { snapshot: LearningSnapshot }) {
  const colors = useColors();
  const updateUsage = useUpdateAiUsage();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ summary: string; suggestions: string[] } | null>(null);

  async function explain() {
    setWorking(true);
    setError(null);
    try {
      const { usage, ...answer } = await runAi('learning_insights', { stats: snapshot as unknown as Record<string, unknown> });
      updateUsage(usage);
      setResult(answer);
    } catch (e) {
      if (e instanceof AiRequestError) updateUsage(e.usage);
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  return (
    <Section
      title="Explain with AI"
      note="The AI only sees the numbers on this screen. Anything it says that they don't back up is removed, and it never predicts exam results."
    >
      <AiInlineGate>
        {working ? <ActivityIndicator color={colors.primary} /> : null}
        {result && !working ? (
          <View className="gap-2" testID="ai-insights">
            {result.summary ? <Text className="text-sm leading-5 text-ink">{result.summary}</Text> : null}
            {result.suggestions.map((s, i) => (
              <Text key={i} className="text-sm leading-5 text-ink">
                • {s}
              </Text>
            ))}
          </View>
        ) : null}
        {error ? <AiErrorBox message={error} /> : null}
        <Button label={result ? 'Explain again' : 'Explain my progress'} icon="sparkles-outline" variant="secondary" disabled={working} onPress={() => void explain()} />
      </AiInlineGate>
    </Section>
  );
}

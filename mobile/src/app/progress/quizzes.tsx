import { router } from 'expo-router';
import { Text } from 'react-native';

import { BarChart, Row, Section, StatsScreen, Tile, Tiles } from '@/components/stats/parts';
import { Button, plural } from '@/components/ui';
import { useQuizData } from '@/hooks/use-quiz-data';
import { useStudyData } from '@/hooks/use-study-data';
import { shortDate } from '@/lib/dates';
import { MIN_TOPIC_ANSWERS, quizOverview, quizTopics, quizWeeks, type QuizData } from '@/lib/quiz-stats';

const STANDING_WORDS = { strong: 'Strong', steady: 'Steady', 'needs-work': 'Needs work', 'not-enough': 'Not enough answers yet' } as const;

/** Quiz scores, accuracy by topic, improvement and attempts by week. URL: /progress/quizzes */
export default function QuizStatsScreen() {
  // The study data only drives the screen's loading and error states; the numbers are the quizzes'.
  const { data, failed, reload } = useStudyData();
  const quizzes = useQuizData();
  return (
    <StatsScreen data={quizzes ? data : null} failed={failed} reload={reload}>
      {() => <QuizStats data={quizzes!} />}
    </StatsScreen>
  );
}

function QuizStats({ data }: { data: QuizData }) {
  const overview = quizOverview(data);
  const topics = quizTopics(data);
  const weeks = quizWeeks(data, new Date());

  if (overview.attempts === 0) {
    return (
      <Section title="No quiz scores yet">
        <Text className="text-sm text-ink">Make a quiz from your notes and take it: your scores and progress show up here.</Text>
        <Button label={overview.quizzes > 0 ? 'Open your quizzes' : 'Make a quiz'} onPress={() => router.push(overview.quizzes > 0 ? '/quizzes' : '/quiz-new')} />
      </Section>
    );
  }

  return (
    <>
      <Tiles>
        <Tile icon="clipboard-text-outline" label="Quizzes taken" value={String(overview.attempts)} />
        <Tile icon="help-circle-outline" label="Questions answered" value={String(overview.questionsAnswered)} />
        <Tile icon="target" label="Average score" value={overview.percent === null ? '—' : `${overview.percent}%`} />
        <Tile icon="trophy-outline" label="Best score" value={overview.best === null ? '—' : `${overview.best}%`} />
      </Tiles>

      <Section
        title="By topic"
        note={`A topic is what the quiz was made from. Strong is 80% or more, needs work is under 60%, once there are ${MIN_TOPIC_ANSWERS} answers. Retries of missed questions aren't counted.`}
      >
        {topics.map((t) => (
          <Row
            key={t.name}
            label={t.name}
            detail={`${STANDING_WORDS[t.standing]} · ${plural(t.questionsAnswered, 'question')}`}
            value={t.percent === null ? '—' : `${t.percent}%`}
            onPress={() => router.push({ pathname: '/quiz/[id]', params: { id: t.quizIds[0] } })}
          />
        ))}
      </Section>

      {topics.some((t) => t.first !== null) ? (
        <Section title="Improvement" note="Your first full attempt compared with your latest, for topics taken twice or more.">
          {topics
            .filter((t) => t.first !== null && t.latest !== null)
            .map((t) => (
              <Row key={t.name} label={t.name} value={`${t.first}% → ${t.latest}%`} />
            ))}
        </Section>
      ) : null}

      <Section title="Quizzes by week">
        <BarChart
          bars={weeks.map((w) => ({
            key: String(w.start.getTime()),
            label: `Week of ${shortDate(w.start)}`,
            value: w.attempts,
            text: `${w.attempts} ${w.attempts === 1 ? 'quiz' : 'quizzes'}${w.percent === null ? '' : ` · ${w.percent}%`}`,
          }))}
        />
      </Section>
    </>
  );
}

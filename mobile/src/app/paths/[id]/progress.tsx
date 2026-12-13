import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Card, CardTitle, CompletionAndMastery, hasProjects, ListRow, MasteryBadge, PathTabs, ProgressBar, SessionRow, StatTile } from '@/components/paths/parts';
import { AiErrorBox, AiInlineGate, AiUsageLine, AiWorking } from '@/components/ai/ai-parts';
import { Button, EmptyState, Icon, useColors } from '@/components/ui';
import { useAiTask, usePath } from '@/hooks/use-path';
import { useStudyData } from '@/hooks/use-study-data';
import { PATH_XP_PARTS, pathXp, type PathXpPart } from '@/lib/achievements';
import { pathSnapshot } from '@/lib/path-assistant';
import { runAi } from '@/services/ai-api';
import { dayKey } from '@/lib/dates';
import { duration, pathStats } from '@/lib/path-view';
import { studyItems } from '@/lib/paths';

/** A learning path's numbers, all measured; completion and mastery kept apart. URL: /paths/[id]/progress */
export default function PathProgressScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data } = usePath(id);
  const study = useStudyData().data;
  const { run, working, error } = useAiTask();
  const [explained, setExplained] = useState<{ summary: string; suggestions: string[] } | null>(null);

  if (data === undefined) return <View className="flex-1 bg-page" />;
  if (data === null) return <EmptyState icon="stats-chart-outline" title="This path isn't here" text="It may have been deleted." />;

  const { path, nodes, sessions, attempts, progress } = data;
  const today = dayKey(new Date());
  const stats = pathStats({ nodes, sessions, mastery: progress.mastery, attempts, today, outside: data.outside });
  const title = (nodeId: string | null) => nodes.find((n) => n.id === nodeId)?.title ?? null;
  const items = studyItems(nodes).filter((n) => n.state !== 'skipped');

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Progress' }} />
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <PathTabs pathId={path.id} active="progress" projects={hasProjects(data.nodes, data.exercises)} />
        <Card>
          <CardTitle>{path.title}</CardTitle>
          <CompletionAndMastery completion={{ ...stats.completion, total: stats.completion.total - stats.completion.skipped }} mastery={stats.mastery} />
          <Text className="text-xs text-muted">
            Completed counts the work you did. Mastered counts topics where your quiz, exercises and a later revision check all show you know it.
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <StatTile value={String(stats.mastery.mastered)} label="mastered" />
            <StatTile value={String(stats.mastery.passed)} label="passed, revision to come" />
            <StatTile value={String(stats.mastery.struggling)} label="need more work" />
          </View>
          {stats.currentStage ? <Text className="text-sm text-ink">Now in: {stats.currentStage}</Text> : null}
          {stats.modules.total > 0 ? <ProgressBar label="Modules finished" percent={(stats.modules.done / stats.modules.total) * 100} detail={`${stats.modules.done} of ${stats.modules.total}`} /> : null}
        </Card>

        {study ? <PathXpCard xp={pathXp(study, path.id, new Date())} /> : null}

        <Card>
          <CardTitle>In words</CardTitle>
          {working ? (
            <AiWorking label={working} action="path_insights" />
          ) : explained ? (
            <>
              <Text className="text-sm leading-5 text-ink">{explained.summary}</Text>
              {explained.suggestions.map((s) => (
                <Text key={s} className="text-sm text-ink">
                  • {s}
                </Text>
              ))}
              <Text className="text-xs text-muted">Only your measured numbers are used; anything else the AI said was left out.</Text>
            </>
          ) : (
            <AiInlineGate>
              <Button
                label="Explain my progress"
                icon="sparkles"
                variant="secondary"
                onPress={() =>
                  void run('Reading your results…', () => runAi('path_insights', { snapshot: pathSnapshot({ path, nodes, stats, mastery: progress.mastery }) })).then(
                    (r) => r && setExplained({ summary: r.summary, suggestions: r.suggestions }),
                  )
                }
              />
            </AiInlineGate>
          )}
          {error ? <AiErrorBox message={error} /> : null}
          <AiUsageLine />
        </Card>

        <Card>
          <CardTitle>Today and this week</CardTitle>
          <ProgressBar
            label="Today"
            percent={stats.today.minutesPlanned ? (stats.today.minutesStudied / stats.today.minutesPlanned) * 100 : 0}
            detail={`${duration(stats.today.minutesStudied)} of ${duration(stats.today.minutesPlanned)} planned`}
          />
          <View className="flex-row flex-wrap gap-2">
            <StatTile value={`${stats.week.daysStudied}/${stats.week.daysPlanned}`} label="study days kept (7 days)" />
            <StatTile value={duration(stats.week.minutes)} label="studied (7 days)" />
            <StatTile value={String(stats.week.missed)} label="sessions missed (7 days)" />
          </View>
        </Card>

        <Card>
          <CardTitle>Practice and quizzes</CardTitle>
          <View className="flex-row flex-wrap gap-2">
            <StatTile value={`${stats.exercises.solved}/${stats.exercises.attempted}`} label="exercises solved on your own / tried" />
            <StatTile value={stats.exercises.passRate === null ? '–' : `${stats.exercises.passRate}%`} label={`of ${stats.exercises.attempts} attempts passed`} />
            <StatTile value={stats.quizzes.averageBest === null ? '–' : `${stats.quizzes.averageBest}%`} label={`average best quiz (${stats.quizzes.topics} topics)`} />
          </View>
        </Card>

        <Card className="p-0 py-1">
          <View className="px-4 pt-3">
            <CardTitle>Topics</CardTitle>
          </View>
          {items.map((n, i) => {
            const m = progress.mastery.topics.get(n.id);
            const detail = m
              ? [m.quiz.best !== null ? `best quiz ${m.quiz.best}%` : null, m.exercises.required ? `${m.exercises.solved}/${m.exercises.required} exercises` : null, m.minutes ? `${m.minutes} min` : null]
                  .filter(Boolean)
                  .join(' · ')
              : '';
            return (
              <ListRow
                key={n.id}
                first={i === 0}
                title={n.title}
                detail={detail || undefined}
                right={m ? <MasteryBadge level={m.level} /> : null}
                onPress={() => router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { id: path.id, nodeId: n.id } })}
              />
            );
          })}
        </Card>

        {stats.upcoming.length > 0 ? (
          <Card className="p-0 py-3">
            <View className="px-4">
              <CardTitle>Coming up</CardTitle>
            </View>
            {stats.upcoming.map((s, i) => (
              <SessionRow key={s.id} session={s} topic={title(s.nodeId)} today={today} showDay first={i === 0} />
            ))}
          </Card>
        ) : null}

        {stats.milestones.length > 0 ? (
          <Card>
            <CardTitle>Next milestones</CardTitle>
            {stats.milestones.map((m) => (
              <View key={m.id} className="flex-row items-start gap-2">
                <Icon name="flag-outline" size={16} color={colors.calm} />
                <Text className="flex-1 text-sm text-ink">{m.title}</Text>
              </View>
            ))}
          </Card>
        ) : null}
      </ScrollView>
    </View>
  );
}

/** The XP this path has earned, and from what. */
function PathXpCard({ xp }: { xp: ReturnType<typeof pathXp> }) {
  const parts = (Object.keys(PATH_XP_PARTS) as PathXpPart[]).filter((p) => xp.parts[p] !== 0);
  const gained = parts.filter((p) => xp.parts[p] > 0).reduce((sum, p) => sum + xp.parts[p], 0);
  return (
    <Card>
      <CardTitle right={<Text className="text-lg font-extrabold text-primary">{xp.total.toLocaleString()} XP</Text>}>XP from this path</CardTitle>
      <Text className="text-sm text-muted">
        {xp.week > 0 ? `+${xp.week.toLocaleString()}` : xp.week < 0 ? `−${Math.abs(xp.week).toLocaleString()}` : 'No'} XP this week
      </Text>
      {parts.length === 0 ? (
        <Text className="text-sm text-muted">Finish a topic, a session, an exercise or a quiz to earn XP here.</Text>
      ) : (
        parts.map((p) => (
          <View key={p} accessible accessibilityLabel={`${PATH_XP_PARTS[p]}: ${xp.parts[p]} XP`} className="gap-1">
            <View className="flex-row justify-between gap-3">
              <Text className="flex-1 text-sm font-bold text-ink">{PATH_XP_PARTS[p]}</Text>
              <Text className={`text-sm font-bold ${xp.parts[p] < 0 ? 'text-alert' : 'text-ink'}`}>
                {xp.parts[p] > 0 ? '+' : '−'}
                {Math.abs(xp.parts[p]).toLocaleString()} XP
              </Text>
            </View>
            {xp.parts[p] > 0 ? (
              <View className="h-1.5 overflow-hidden rounded-full bg-line">
                <View className="h-1.5 rounded-full bg-primary" style={{ width: `${(xp.parts[p] / gained) * 100}%` }} />
              </View>
            ) : null}
          </View>
        ))
      )}
      <Text className="text-xs text-muted">Streak, daily goal and badge XP count for your studying as a whole, so they are not shown here.</Text>
    </Card>
  );
}

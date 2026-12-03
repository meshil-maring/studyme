import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Card, CardTitle, CompletionAndMastery, MasteryBadge, RecommendationCard, SessionRow, StateIcon } from '@/components/paths/parts';
import { Button, EmptyState, Icon, Pill, useColors } from '@/components/ui';
import { applyRecommendation, dismissRecommendation, type PathProgress } from '@/data/path-adapt';
import { resumePath } from '@/data/path-calendar';
import { usePath } from '@/hooks/use-path';
import { dayKey } from '@/lib/dates';
import type { Recommendation } from '@/lib/path-adapt';
import { currentStage, duration, itemsUnder, NODE_STATES, pathStats } from '@/lib/path-view';
import { buildTree, type NodeTree } from '@/lib/paths';
import { refreshSessionAlerts } from '@/services/path-alerts';

/** A learning path's roadmap: progress, what to change, and every stage, module and topic. URL: /paths/[id] */
export default function PathScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, reload } = usePath(id);
  const [busy, setBusy] = useState<string | null>(null);

  if (data === undefined) return <View className="flex-1 bg-page" />;
  if (data === null) {
    return (
      <View className="flex-1 bg-page">
        <EmptyState icon="map-outline" title="This path isn't here" text="It may have been deleted on another device." action={<Button label="All paths" onPress={() => router.replace('/paths')} />} />
      </View>
    );
  }

  const { path, nodes, sessions, attempts, progress } = data;
  const today = dayKey(new Date());
  const stats = pathStats({ nodes, sessions, mastery: progress.mastery, attempts, today });
  const tree = buildTree(nodes);
  const stage = currentStage(tree);
  const title = (nodeId: string | null) => nodes.find((n) => n.id === nodeId)?.title ?? null;
  const next = sessions.find((s) => s.status === 'planned' && s.day >= today);

  async function accept(rec: Recommendation) {
    setBusy(rec.key);
    try {
      const result = await applyRecommendation(db, path.id, rec);
      if (result.done) {
        await reload();
        void refreshSessionAlerts(db).catch(() => undefined);
        return;
      }
      // AI steps happen on the topic's screens, which then mark the recommendation done.
      const nodeId = rec.nodeId!;
      const params = { id: path.id, nodeId, rec: rec.key };
      switch (rec.type) {
        case 'explain_simpler':
          router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { ...params, run: 'simpler' } });
          break;
        case 'ease_next':
          router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { ...params, run: 'recap', recap: rec.focus ?? '' } });
          break;
        case 'extra_practice':
        case 'try_exercises':
          router.push({ pathname: '/paths/[id]/practice/[nodeId]', params: { ...params, run: 'more', focus: rec.focus ?? '' } });
          break;
        case 'go_deeper':
          router.push({ pathname: '/paths/[id]/practice/[nodeId]', params: { ...params, run: 'harder' } });
          break;
        case 'reassess':
        case 'take_quiz':
          router.push({ pathname: '/quiz-new', params: { pathNodeId: nodeId, rec: rec.key } });
          break;
      }
    } finally {
      setBusy(null);
    }
  }

  async function dismiss(rec: Recommendation) {
    setBusy(rec.key);
    await dismissRecommendation(db, path.id, rec.key);
    await reload();
    setBusy(null);
  }

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: path.title }} />
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <Card>
          <Text className="text-xl font-extrabold text-ink">{path.title}</Text>
          {path.goal && path.goal !== path.title ? <Text className="text-sm text-muted">{path.goal}</Text> : null}
          <CompletionAndMastery completion={{ ...stats.completion, total: stats.completion.total - stats.completion.skipped }} mastery={stats.mastery} />
          {stage ? <Text className="text-sm text-ink">Now in: {stage.title}</Text> : null}
        </Card>

        {path.status === 'paused' ? (
          <Card className="bg-surface">
            <Text className="text-sm text-ink">This path is paused. Nothing counts as missed until you resume; the calendar is planned again from that day.</Text>
            <Button
              label="Resume"
              icon="play"
              onPress={() =>
                void resumePath(db, path.id).then(async () => {
                  await reload();
                  void refreshSessionAlerts(db).catch(() => undefined);
                })
              }
            />
          </Card>
        ) : next ? (
          <Card className="p-0 py-3">
            <View className="px-4">
              <CardTitle>Next session</CardTitle>
            </View>
            <SessionRow
              session={next}
              topic={title(next.nodeId)}
              today={today}
              showDay
              first
              onPress={next.nodeId ? () => router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { id: path.id, nodeId: next.nodeId!, sessionId: next.id } }) : undefined}
            />
          </Card>
        ) : null}

        {progress.recommendations.length > 0 ? (
          <View className="gap-2">
            <Text className="px-1 text-sm font-bold uppercase text-muted">Suggestions from your results</Text>
            {progress.recommendations.map((rec) => (
              <RecommendationCard key={rec.key} rec={rec} busy={busy === rec.key} onAccept={() => void accept(rec)} onDismiss={() => void dismiss(rec)} />
            ))}
          </View>
        ) : null}

        <View className="flex-row gap-2">
          <Button label="Schedule" icon="calendar-outline" variant="secondary" className="flex-1 px-2" onPress={() => router.push({ pathname: '/paths/[id]/schedule', params: { id: path.id } })} />
          <Button label="Progress" icon="stats-chart-outline" variant="secondary" className="flex-1 px-2" onPress={() => router.push({ pathname: '/paths/[id]/progress', params: { id: path.id } })} />
          <Button label="Settings" icon="settings-outline" variant="secondary" className="flex-1 px-2" onPress={() => router.push({ pathname: '/paths/[id]/settings', params: { id: path.id } })} />
        </View>

        {tree.map((node, i) => (
          <StageCard key={node.id} node={node} index={i} pathId={path.id} mastery={progress.mastery} />
        ))}
      </ScrollView>
    </View>
  );
}

type Mastery = PathProgress['mastery'];

function StageCard({ node, index, pathId, mastery }: { node: NodeTree; index: number; pathId: string; mastery: Mastery }) {
  const items = itemsUnder(node);
  const done = items.filter((n) => n.state === 'completed' || n.state === 'skipped').length;
  const stageDone = items.length > 0 && done === items.length;
  if (node.kind !== 'stage') {
    return (
      <Card>
        <TreeItem item={node} pathId={pathId} mastery={mastery} stageDone={stageDone} />
      </Card>
    );
  }
  return (
    <Card>
      <CardTitle right={<Pill label={`${done}/${items.length}`} />}>
        Stage {index + 1}: {node.title}
      </CardTitle>
      {node.description ? <Text className="text-sm text-muted">{node.description}</Text> : null}
      {node.children.map((c) => (
        <TreeItem key={c.id} item={c} pathId={pathId} mastery={mastery} stageDone={stageDone} />
      ))}
    </Card>
  );
}

/** A module (with its topics), a topic or project, or a milestone. */
function TreeItem({ item, pathId, mastery, stageDone }: { item: NodeTree; pathId: string; mastery: Mastery; stageDone: boolean }) {
  const colors = useColors();
  if (item.kind === 'milestone') {
    return (
      <View className={`flex-row items-start gap-2 rounded-xl p-2.5 ${stageDone ? 'bg-calm-soft' : 'bg-surface'}`}>
        <Icon name={stageDone ? 'flag' : 'flag-outline'} size={16} color={stageDone ? colors.calm : colors.muted} />
        <Text className="flex-1 text-sm text-ink">
          {stageDone ? 'Milestone reached: ' : 'Milestone: '}
          {item.title}
        </Text>
      </View>
    );
  }
  if (item.kind === 'module' || item.kind === 'stage') {
    return (
      <View className="gap-1">
        <Text className="pt-1 text-sm font-bold text-muted">{item.title}</Text>
        {item.children.map((c) => (
          <TreeItem key={c.id} item={c} pathId={pathId} mastery={mastery} stageDone={stageDone} />
        ))}
      </View>
    );
  }
  const level = mastery.topics.get(item.id)?.level ?? 'not_started';
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { id: pathId, nodeId: item.id } })}
      accessibilityRole="button"
      accessibilityLabel={`${item.title}, ${NODE_STATES[item.state].label}`}
      className="flex-row items-center gap-2.5 rounded-xl px-1 py-2 active:bg-surface"
    >
      {item.kind === 'project' ? <Icon name="construct-outline" size={20} color={item.state === 'completed' ? colors.calm : colors.primary} /> : <StateIcon state={item.state} />}
      <Text className={`flex-1 text-sm ${item.state === 'skipped' ? 'text-muted line-through' : 'text-ink'}`} numberOfLines={2}>
        {item.title}
      </Text>
      {level !== 'not_started' ? <MasteryBadge level={level} /> : <Text className="text-xs text-muted">{duration(item.estMinutes)}</Text>}
    </Pressable>
  );
}

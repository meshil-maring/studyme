import { router, Stack, useLocalSearchParams } from 'expo-router';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Card, hasProjects, ListRow, PathTabs, StatTile, StateIcon } from '@/components/paths/parts';
import { EmptyState, Pill } from '@/components/ui';
import { usePath } from '@/hooks/use-path';
import { nextItem } from '@/lib/path-view';
import { studyItems, type PathNode } from '@/lib/paths';

/**
 * A path's practice in one place: every topic with how many exercises it has and how many are
 * solved. The topic you are on comes first; a topic opens its own practice screen.
 * URL: /paths/[id]/practice
 */
export default function PathPracticeScreen() {
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data } = usePath(id);

  if (data === undefined) return <View className="flex-1 bg-page" />;
  if (data === null) return <EmptyState icon="code-slash-outline" title="This path isn't here" text="It may have been deleted." />;

  const { path, nodes, exercises, attempts } = data;
  const solved = new Set(attempts.filter((a) => a.passed).map((a) => a.exerciseId));
  const topics = studyItems(nodes).filter((n) => n.kind === 'topic' && n.state !== 'skipped');
  const next = nextItem(nodes);
  const current = next && next.kind === 'topic' ? next : null;
  const stats = (node: PathNode) => {
    const own = exercises.filter((e) => e.nodeId === node.id);
    return { total: own.length, solved: own.filter((e) => solved.has(e.id)).length };
  };
  const open = (node: PathNode) => router.push({ pathname: '/paths/[id]/practice/[nodeId]', params: { id: path.id, nodeId: node.id } });
  const detail = (node: PathNode) => {
    const s = stats(node);
    return s.total ? `${s.solved} of ${s.total} exercises solved` : 'No exercises yet · make some with AI';
  };
  const tried = topics.filter((t) => stats(t).total > 0 && t.id !== current?.id);
  const fresh = topics.filter((t) => stats(t).total === 0 && t.id !== current?.id);
  const solvedCount = exercises.filter((e) => solved.has(e.id)).length;

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Practice' }} />
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <PathTabs pathId={path.id} active="practice" projects={hasProjects(nodes, exercises)} />

        <View className="flex-row gap-2">
          <StatTile value={String(exercises.length)} label="exercises" />
          <StatTile value={String(solvedCount)} label="solved" />
          <StatTile value={exercises.length ? `${Math.round((solvedCount / exercises.length) * 100)}%` : '–'} label="done" />
        </View>

        {current ? (
          <View className="overflow-hidden rounded-2xl border border-primary bg-primary-soft py-1">
            <ListRow
              first
              icon={<StateIcon state={current.state} />}
              title={current.title}
              detail={`You're here · ${detail(current)}`}
              right={<Pill label="Practise now" />}
              onPress={() => open(current)}
              label={`Practise ${current.title}`}
            />
          </View>
        ) : null}

        <TopicList title="Your exercises" topics={tried} detail={detail} open={open} />
        <TopicList title="Other topics" topics={fresh} detail={detail} open={open} />

        {topics.length === 0 ? <EmptyState icon="code-slash-outline" title="Nothing to practise yet" text="Topics on the roadmap get exercises here." /> : null}
      </ScrollView>
    </View>
  );
}

function TopicList({ title, topics, detail, open }: { title: string; topics: PathNode[]; detail: (n: PathNode) => string; open: (n: PathNode) => void }) {
  if (topics.length === 0) return null;
  return (
    <View className="gap-2">
      <Text className="px-1 text-sm font-bold uppercase text-muted">{title}</Text>
      <Card className="p-0 py-1">
        {topics.map((t, i) => (
          <ListRow key={t.id} first={i === 0} icon={<StateIcon state={t.state} />} title={t.title} detail={detail(t)} onPress={() => open(t)} label={`Practise ${t.title}`} />
        ))}
      </Card>
    </View>
  );
}

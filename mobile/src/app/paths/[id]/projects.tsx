import { router, Stack, useLocalSearchParams } from 'expo-router';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Card, hasProjects, ListRow, PathTabs, StateIcon } from '@/components/paths/parts';
import { EmptyState, Icon, useColors } from '@/components/ui';
import { usePath } from '@/hooks/use-path';
import { duration, EXERCISE_LABELS, NODE_STATES } from '@/lib/path-view';
import { studyItems } from '@/lib/paths';

/**
 * A path's projects: the roadmap's project items, then the mini-projects and projects set as
 * exercises on its topics. URL: /paths/[id]/projects
 */
export default function PathProjectsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data } = usePath(id);

  if (data === undefined) return <View className="flex-1 bg-page" />;
  if (data === null) return <EmptyState icon="layers-outline" title="This path isn't here" text="It may have been deleted." />;

  const { path, nodes, exercises, attempts } = data;
  const projects = studyItems(nodes).filter((n) => n.kind === 'project');
  const small = exercises.filter((e) => e.kind === 'project' || e.kind === 'mini_project');
  const solved = new Set(attempts.filter((a) => a.passed).map((a) => a.exerciseId));
  const topicTitle = (nodeId: string) => nodes.find((n) => n.id === nodeId)?.title ?? '';
  const done = projects.filter((p) => p.state === 'completed').length;

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Projects' }} />
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <PathTabs pathId={path.id} active="projects" projects={hasProjects(nodes, exercises)} />

        {projects.length > 0 ? (
          <View className="gap-2">
            <View className="flex-row items-baseline justify-between px-1">
              <Text className="text-sm font-bold uppercase text-muted">Roadmap projects</Text>
              <Text className="text-xs font-semibold text-muted">
                {done} of {projects.length} done
              </Text>
            </View>
            <Card className="p-0 py-1">
              {projects.map((p, i) => (
                <ListRow
                  key={p.id}
                  first={i === 0}
                  icon={<StateIcon state={p.state} />}
                  title={p.title}
                  detail={`${NODE_STATES[p.state].label} · ${duration(p.estMinutes)}${p.description ? ` · ${p.description}` : ''}`}
                  onPress={() => router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { id: path.id, nodeId: p.id } })}
                  label={`${p.title}, ${NODE_STATES[p.state].label}`}
                />
              ))}
            </Card>
          </View>
        ) : null}

        {small.length > 0 ? (
          <View className="gap-2">
            <Text className="px-1 text-sm font-bold uppercase text-muted">Mini-projects from topics</Text>
            <Card className="p-0 py-1">
              {small.map((e, i) => (
                <ListRow
                  key={e.id}
                  first={i === 0}
                  icon={<Icon name={solved.has(e.id) ? 'checkmark-circle' : 'construct-outline'} size={20} color={solved.has(e.id) ? colors.calm : colors.primary} />}
                  title={e.title}
                  detail={`${EXERCISE_LABELS[e.kind]} · ${topicTitle(e.nodeId)}`}
                  onPress={() => router.push({ pathname: '/paths/[id]/exercise/[exerciseId]', params: { id: path.id, exerciseId: e.id } })}
                />
              ))}
            </Card>
          </View>
        ) : null}

        {projects.length === 0 && small.length === 0 ? (
          <EmptyState icon="layers-outline" title="No projects in this path" text="Practise each topic's exercises from the Practice tab." />
        ) : null}
      </ScrollView>
    </View>
  );
}

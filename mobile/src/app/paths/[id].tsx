import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Card, CardTitle, hasProjects, MasteryBadge, PathTabs, RecommendationCard, SessionRow, StateIcon } from '@/components/paths/parts';
import { Button, EmptyState, Icon, IconButton, Pill, useColors } from '@/components/ui';
import { applyRecommendation, dismissRecommendation, type PathProgress } from '@/data/path-adapt';
import { resumePath, startPath } from '@/data/path-calendar';
import { usePath } from '@/hooks/use-path';
import { dayKey } from '@/lib/dates';
import type { Recommendation } from '@/lib/path-adapt';
import { currentStage, duration, itemsUnder, NODE_STATES, pathStats } from '@/lib/path-view';
import { minutesPerWeek } from '@/lib/path-plan';
import { buildTree, type NodeTree, type TargetLevel } from '@/lib/paths';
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
  const stats = pathStats({ nodes, sessions, mastery: progress.mastery, attempts, today, outside: data.outside });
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
      <Stack.Screen
        options={{
          title: path.title,
          headerRight: () => (
            <View className="flex-row">
              <IconButton icon="calendar-outline" label="Open the calendar" onPress={() => router.push('/calendar')} />
              <IconButton icon="settings-outline" label="Path settings" onPress={() => router.push({ pathname: '/paths/[id]/settings', params: { id: path.id } })} />
            </View>
          ),
        }}
      />
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        {/* Header: what this path is, and its plan at a glance. */}
        <View className="gap-2 px-1">
          <Text className="text-2xl font-extrabold text-ink">{path.title}</Text>
          {path.goal && path.goal !== path.title ? <Text className="text-sm text-muted">{path.goal}</Text> : null}
          <View className="flex-row flex-wrap gap-2 pt-1">
            <Pill icon="calendar-outline" label={`${path.availability.days.length} ${path.availability.days.length === 1 ? 'day' : 'days'} a week`} />
            <Pill icon="time-outline" label={`${duration(minutesPerWeek(path.availability))} a week`} />
            <Pill icon="bar-chart-outline" label={`${LEVEL_LABELS[path.level]} → ${LEVEL_LABELS[path.target]}`} />
          </View>
        </View>

        <PathTabs pathId={path.id} active="roadmap" projects={hasProjects(nodes, data.exercises)} />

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
        ) : path.status === 'draft' ? (
          // Saved by an AI app (ChatGPT, Claude) before its calendar was planned.
          <Card className="bg-surface">
            <Text className="text-sm text-ink">
              {path.createdBy ? `${path.createdBy} saved this roadmap for you.` : 'This roadmap is saved.'} Start it to plan your study sessions from today.
            </Text>
            <Button
              label="Start this path"
              icon="play"
              onPress={() =>
                void startPath(db, path.id).then(async () => {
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

        {/* The roadmap: overall progress, then every stage on a timeline. */}
        <View className="gap-2 px-1 pt-1">
          <View className="flex-row items-baseline justify-between">
            <Text className="text-lg font-extrabold text-ink">Learning roadmap</Text>
            <Text className="text-sm font-bold text-primary">{stats.completion.percent}% complete</Text>
          </View>
          <View className="h-2 overflow-hidden rounded-full bg-surface" accessible accessibilityRole="progressbar" accessibilityLabel="Roadmap completed" accessibilityValue={{ min: 0, max: 100, now: stats.completion.percent }}>
            <View className="h-2 rounded-full bg-primary" style={{ width: `${stats.completion.percent}%` }} />
          </View>
          <Text className="text-xs text-muted">
            {stats.completion.done} of {stats.completion.total - stats.completion.skipped} done · {stats.mastery.mastered} mastered
          </Text>
        </View>

        <View>
          {tree.map((node, i) => (
            <StageCard key={node.id} node={node} index={i} last={i === tree.length - 1} current={stage?.id === node.id} pathId={path.id} mastery={progress.mastery} />
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

type Mastery = PathProgress['mastery'];

const LEVEL_LABELS: Record<TargetLevel, string> = { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced', expert: 'Expert' };

/**
 * One stage on the roadmap timeline: a dot on the line (done, current or its number), and a card
 * with its title, what it covers and how far along it is. Tap to open its topics; the current
 * stage starts open.
 */
function StageCard({ node, index, last, current, pathId, mastery }: { node: NodeTree; index: number; last: boolean; current: boolean; pathId: string; mastery: Mastery }) {
  const colors = useColors();
  const [open, setOpen] = useState(current);
  const items = itemsUnder(node);
  const done = items.filter((n) => n.state === 'completed' || n.state === 'skipped').length;
  const stageDone = items.length > 0 && done === items.length;
  const percent = items.length ? Math.round((done / items.length) * 100) : 0;
  const started = !stageDone && (current || done > 0 || items.some((n) => n.state === 'in_progress'));

  if (node.kind !== 'stage') {
    return (
      <Timeline last={last} dot={<Dot tone={stageDone ? 'done' : 'todo'} label={String(index + 1)} />} lineDone={stageDone}>
        <View className="rounded-2xl border border-line bg-card px-3 py-2">
          <TreeItem item={node} pathId={pathId} mastery={mastery} stageDone={stageDone} />
        </View>
      </Timeline>
    );
  }

  return (
    <Timeline last={last} dot={<Dot tone={stageDone ? 'done' : current ? 'current' : 'todo'} label={String(index + 1)} />} lineDone={stageDone}>
      <View className={`overflow-hidden rounded-2xl border ${current ? 'border-primary bg-primary-soft' : 'border-line bg-card'}`}>
        <Pressable
          onPress={() => setOpen(!open)}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`Stage ${index + 1}: ${node.title}, ${stageDone ? 'completed' : `${percent}% done`}`}
          className="gap-1.5 p-3 active:opacity-80"
        >
          <View className="flex-row items-center justify-between gap-2">
            <Text className={`text-xs font-semibold ${current ? 'text-primary' : 'text-muted'}`}>Stage {index + 1}</Text>
            {stageDone ? (
              <View className="flex-row items-center gap-1">
                <Icon name="checkmark" size={14} color={colors.calm} />
                <Text className="text-xs font-semibold text-calm">Completed</Text>
              </View>
            ) : started ? (
              <View className="rounded-full bg-primary px-2 py-0.5">
                <Text className="text-xs font-semibold text-white">In progress</Text>
              </View>
            ) : null}
          </View>
          <View className="flex-row items-center gap-2">
            <Text className="flex-1 text-base font-bold text-ink" numberOfLines={2}>
              {node.title}
            </Text>
            <Icon name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.muted} />
          </View>
          {node.description ? (
            <Text className="text-xs leading-4 text-muted" numberOfLines={open ? undefined : 2}>
              {node.description}
            </Text>
          ) : null}
          {!stageDone ? (
            <View className="flex-row items-center gap-2 pt-1">
              <View className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface">
                <View className="h-1.5 rounded-full bg-primary" style={{ width: `${percent}%` }} />
              </View>
              <Text className="w-16 text-right text-xs font-semibold text-muted">
                {done}/{items.length} · {percent}%
              </Text>
            </View>
          ) : null}
        </Pressable>
        {open ? (
          <View className="gap-1 border-t border-line bg-card px-3 py-2">
            {node.children.map((c) => (
              <TreeItem key={c.id} item={c} pathId={pathId} mastery={mastery} stageDone={stageDone} />
            ))}
          </View>
        ) : null}
      </View>
    </Timeline>
  );
}

/** The left rail of the roadmap: a dot, and the line down to the next stage. */
function Timeline({ dot, last, lineDone, children }: { dot: ReactNode; last: boolean; lineDone: boolean; children: ReactNode }) {
  return (
    <View className="flex-row gap-3">
      <View className="w-8 items-center">
        {dot}
        {!last ? <View className={`w-0.5 flex-1 ${lineDone ? 'bg-calm' : 'bg-line'}`} /> : null}
      </View>
      <View className={`flex-1 ${last ? '' : 'pb-3'}`}>{children}</View>
    </View>
  );
}

function Dot({ tone, label }: { tone: 'done' | 'current' | 'todo'; label: string }) {
  const colors = useColors();
  if (tone === 'done')
    return (
      <View className="h-8 w-8 items-center justify-center rounded-full bg-calm">
        <Icon name="checkmark" size={18} color={colors.white} />
      </View>
    );
  if (tone === 'current')
    return (
      <View className="h-8 w-8 items-center justify-center rounded-full bg-primary">
        <Icon name="play" size={14} color={colors.white} />
      </View>
    );
  return (
    <View className="h-8 w-8 items-center justify-center rounded-full border border-line bg-card">
      <Text className="text-xs font-bold text-muted">{label}</Text>
    </View>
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

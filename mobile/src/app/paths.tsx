import { router, Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Card, CardTitle, CompletionAndMastery, SessionRow } from '@/components/paths/parts';
import { Button, EmptyState, Icon, Pill, useColors } from '@/components/ui';
import { pathProgress } from '@/data/path-adapt';
import { catchUp } from '@/data/path-calendar';
import { listActiveSessions, listNodes, listPaths, type PathSummary } from '@/data/paths';
import { dayKey } from '@/lib/dates';
import { nextItem } from '@/lib/path-view';
import type { PathSession } from '@/lib/paths';
import { refreshSessionAlerts } from '@/services/path-alerts';

type Row = PathSummary & { mastered: number; masteredPercent: number; next: string | null };

const STATUS_LABEL: Record<PathSummary['status'], string> = {
  draft: 'Draft',
  active: 'Active',
  paused: 'Paused',
  completed: 'Finished',
  archived: 'Archived',
};

/** Every learning path, and today's sessions across the active ones. URL: /paths */
export default function PathsScreen() {
  const colors = useColors();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [today, setToday] = useState<{ sessions: PathSession[]; topics: Map<string, string>; paths: Map<string, string> } | null>(null);

  useFocusEffect(
    useCallback(() => {
      let live = true;
      void (async () => {
        // Sessions whose time has passed are marked missed and the calendar planned again, before showing it.
        await catchUp(db).catch(() => undefined);
        const paths = await listPaths(db);
        const day = dayKey(new Date());
        const sessions = await listActiveSessions(db, day, day);
        const topics = new Map<string, string>();
        const loaded: Row[] = [];
        for (const path of paths) {
          const nodes = await listNodes(db, path.id);
          for (const n of nodes) topics.set(n.id, n.title);
          const { mastery } = await pathProgress(db, path.id);
          loaded.push({ ...path, mastered: mastery.counts.mastered, masteredPercent: mastery.masteredPercent, next: nextItem(nodes)?.title ?? null });
        }
        if (!live) return;
        setRows(loaded);
        setToday({ sessions, topics, paths: new Map(paths.map((p) => [p.id, p.title])) });
        void refreshSessionAlerts(db).catch(() => undefined);
      })();
      return () => {
        live = false;
      };
    }, [db]),
  );

  const create = () => router.push('/paths/new');
  if (rows === null) return <View className="flex-1 bg-page" />;
  const day = dayKey(new Date());

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Learning paths' }} />
      {rows.length === 0 ? (
        <EmptyState
          icon="map-outline"
          title="Learn anything, step by step"
          text="Say what you want to learn and how much time you have. AI plans a roadmap with lessons, practice, quizzes and projects, puts it on your calendar, and adjusts it to how you do."
          action={<Button label="Plan a learning path" icon="sparkles" onPress={create} />}
        />
      ) : (
        <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
          {today && today.sessions.length > 0 ? (
            <Card className="p-0 py-3">
              <View className="px-4">
                <CardTitle>Today</CardTitle>
              </View>
              <View>
                {today.sessions.map((s, i) => (
                  <SessionRow
                    key={s.id}
                    session={s}
                    topic={s.nodeId ? (today.topics.get(s.nodeId) ?? null) : (today.paths.get(s.pathId) ?? null)}
                    today={day}
                    first={i === 0}
                    onPress={
                      s.nodeId
                        ? () => router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { id: s.pathId, nodeId: s.nodeId!, sessionId: s.id } })
                        : () => router.push({ pathname: '/paths/[id]/schedule', params: { id: s.pathId } })
                    }
                  />
                ))}
              </View>
            </Card>
          ) : null}

          {rows.map((path) => (
            <Pressable
              key={path.id}
              onPress={() => router.push({ pathname: '/paths/[id]', params: { id: path.id } })}
              accessibilityRole="button"
              accessibilityLabel={`${path.title}, ${STATUS_LABEL[path.status]}`}
              className="gap-3 rounded-2xl border border-line bg-card p-4 active:bg-surface"
            >
              <View className="flex-row items-start gap-3">
                <View className="h-10 w-10 items-center justify-center rounded-xl bg-primary-soft">
                  <Icon name="map-outline" size={20} color={colors.primary} />
                </View>
                <View className="flex-1 gap-1">
                  <Text className="text-base font-bold text-ink" numberOfLines={2}>
                    {path.title}
                  </Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    <Pill label={STATUS_LABEL[path.status]} />
                    <Pill icon="layers-outline" label={`${path.topics} topics`} />
                  </View>
                </View>
                <Icon name="chevron-forward" size={18} color={colors.muted} />
              </View>
              {path.topics > 0 ? (
                <CompletionAndMastery completion={{ done: path.done, total: path.topics - path.skipped, percent: path.percent }} mastery={{ mastered: path.mastered, percent: path.masteredPercent }} />
              ) : null}
              {path.next && path.status === 'active' ? <Text className="text-sm text-muted">Next: {path.next}</Text> : null}
            </Pressable>
          ))}
          <Button label="Plan a new learning path" icon="add" variant="secondary" onPress={create} />
        </ScrollView>
      )}
    </View>
  );
}

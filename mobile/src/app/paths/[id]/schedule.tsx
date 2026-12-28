import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Chips } from '@/components/ai/ai-parts';
import { Card, hasProjects, PathTabs, SessionRow } from '@/components/paths/parts';
import { Stepper } from '@/components/stats/parts';
import { ActionSheet } from '@/components/ui/action-sheet';
import { Button, EmptyState } from '@/components/ui';
import { moveSessionChecked, planCalendar } from '@/data/path-calendar';
import { recordPathStudy } from '@/data/path-integration';
import { markSession } from '@/data/paths';
import { usePath } from '@/hooks/use-path';
import { addDays, dayKey } from '@/lib/dates';
import { dayLabel, dayOptions, showTime, timeRange } from '@/lib/path-view';
import type { PathSession } from '@/lib/paths';
import { refreshSessionAlerts } from '@/services/path-alerts';

/**
 * A learning path's study calendar, day by day: start, move, skip or tick off sessions, and plan
 * it again. Missed sessions stay in the history. URL: /paths/[id]/schedule
 */
export default function ScheduleScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, reload } = usePath(id);
  const [showPast, setShowPast] = useState(false);
  const [chosen, setChosen] = useState<PathSession | null>(null);
  const [moving, setMoving] = useState<PathSession | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (data === undefined) return <View className="flex-1 bg-page" />;
  if (data === null) return <EmptyState icon="calendar-outline" title="This path isn't here" text="It may have been deleted." />;

  const { path, nodes, sessions } = data;
  const today = dayKey(new Date());
  const from = showPast ? dayKey(addDays(new Date(), -7)) : today;
  const until = dayKey(addDays(new Date(), 21));
  const shown = sessions.filter((s) => s.day >= from && s.day <= until && !(s.status === 'skipped' && s.day < today));
  const days = [...new Set(shown.map((s) => s.day))].sort();
  const title = (nodeId: string | null) => nodes.find((n) => n.id === nodeId)?.title ?? null;
  const last = sessions.filter((s) => s.status === 'planned').at(-1)?.day ?? null;

  const changed = async (message?: string) => {
    setNotice(message ?? null);
    await reload();
    void refreshSessionAlerts(db).catch(() => undefined);
  };

  async function replan() {
    const result = await planCalendar(db, path.id);
    await changed(
      result.missed > 0
        ? `${result.missed} missed session${result.missed > 1 ? 's were' : ' was'} kept in the history and planned again.`
        : 'The calendar was planned again from now.',
    );
  }

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Schedule' }} />
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        <PathTabs pathId={path.id} active="schedule" projects={hasProjects(data.nodes, data.exercises)} />
        {path.status !== 'active' ? (
          <Card className="bg-surface">
            <Text className="text-sm text-ink">This path is {path.status === 'paused' ? 'paused' : path.status}. Its sessions aren’t on your calendar until it is active.</Text>
          </Card>
        ) : null}
        {path.endDate && last && last > path.endDate ? (
          <Card className="border-alert/40">
            <Text className="text-sm text-ink">
              At this pace you finish on {dayLabel(last, today)}, after your target of {dayLabel(path.endDate, today)}. Add study time or move the target in Settings.
            </Text>
          </Card>
        ) : null}
        {notice ? <Text className="px-1 text-sm text-calm">{notice}</Text> : null}

        <View className="flex-row gap-2">
          <Button label="Plan again" icon="refresh" variant="secondary" className="flex-1" disabled={path.status !== 'active'} onPress={() => void replan()} />
          <Button label={showPast ? 'Hide last week' : 'Show last week'} icon="time-outline" variant="secondary" className="flex-1" onPress={() => setShowPast(!showPast)} />
        </View>

        {days.length === 0 ? (
          <EmptyState icon="calendar-outline" title="Nothing planned" text="When the path is active, its sessions show here." />
        ) : (
          days.map((day) => (
            <Card key={day} className="p-0 py-3">
              <Text className={`px-4 text-sm font-bold ${day === today ? 'text-primary' : 'text-ink'}`}>{dayLabel(day, today)}</Text>
              <View>
                {shown
                  .filter((s) => s.day === day)
                  .map((s, i) => (
                    <SessionRow key={s.id} session={s} topic={title(s.nodeId)} today={today} first={i === 0} onPress={() => setChosen(s)} />
                  ))}
              </View>
            </Card>
          ))
        )}
      </ScrollView>

      <ActionSheet
        visible={chosen !== null}
        title={chosen ? `${title(chosen.nodeId) ?? 'Session'}` : ''}
        subtitle={chosen ? `${dayLabel(chosen.day, today)} · ${timeRange(chosen)}` : undefined}
        onClose={() => setChosen(null)}
        actions={
          !chosen
            ? []
            : chosen.status === 'planned'
              ? [
                  ...(chosen.nodeId
                    ? [
                        {
                          icon: 'play' as const,
                          label: 'Start',
                          tint: 'cta' as const,
                          onPress: () => {
                            const s = chosen;
                            setChosen(null);
                            router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { id: path.id, nodeId: s.nodeId!, sessionId: s.id } });
                          },
                        },
                      ]
                    : []),
                  {
                    icon: 'swap-horizontal-outline' as const,
                    label: 'Move…',
                    onPress: () => {
                      setMoving(chosen);
                      setChosen(null);
                    },
                  },
                  {
                    icon: 'checkmark-done-outline' as const,
                    label: 'I did it',
                    tint: 'calm' as const,
                    onPress: () => {
                      const s = chosen;
                      setChosen(null);
                      // The planned time counts in the streak and statistics too.
                      void recordPathStudy(db, s, s.minutes * 60).then(() => changed());
                    },
                  },
                  {
                    icon: 'play-skip-forward-outline' as const,
                    label: 'Skip this session',
                    tone: 'danger' as const,
                    onPress: () => {
                      const s = chosen;
                      setChosen(null);
                      void markSession(db, s.id, 'skipped').then(() => changed('Skipped. It stays in the history and won’t be planned again.'));
                    },
                  },
                ]
              : [{ icon: 'information-circle-outline' as const, label: 'Done, missed and skipped sessions stay as they are', onPress: () => setChosen(null) }]
        }
      />
      {moving ? (
        <MoveSheet
          session={moving}
          today={today}
          onClose={() => setMoving(null)}
          onMove={async (to) => {
            const result = await moveSessionChecked(db, moving.id, to);
            if (result.ok) {
              setMoving(null);
              await changed('Moved. Planning again will leave it where you put it.');
              return null;
            }
            if (result.reason === 'overlap') return `That overlaps ${timeRange(result.conflict)} on the same day.`;
            if (result.reason === 'past') return 'Pick a time that hasn’t passed yet.';
            return 'This session can’t be moved any more.';
          }}
        />
      ) : null}
    </View>
  );
}

/** Picks a new day and start time for a session. `onMove` returns a message when it can't. */
function MoveSheet({
  session,
  today,
  onClose,
  onMove,
}: {
  session: PathSession;
  today: string;
  onClose: () => void;
  onMove: (to: { day: string; startMinute: number }) => Promise<string | null>;
}) {
  const insets = useSafeAreaInsets();
  const [day, setDay] = useState(session.day >= today ? session.day : today);
  const [start, setStart] = useState(session.startMinute);
  const [problem, setProblem] = useState<string | null>(null);
  const options = dayOptions(today).map((d) => ({ value: d.day, label: d.label }));
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable onPress={onClose} className="flex-1 bg-black/40" accessibilityLabel="Close" />
      <View className="gap-4 rounded-t-3xl bg-card p-5" style={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}>
        <Text className="text-lg font-bold text-ink">Move session</Text>
        <Chips label="Day" options={options} value={day} onChange={setDay} />
        <Stepper label="Starts at" value={start} text={showTime(start)} step={15} min={0} max={24 * 60 - session.minutes} onChange={setStart} />
        <Text className="text-sm text-muted">
          {showTime(start)}–{showTime(start + session.minutes)} · {session.minutes} min
        </Text>
        {problem ? <Text className="text-sm text-alert">{problem}</Text> : null}
        <Button label="Move here" icon="checkmark" onPress={() => void onMove({ day, startMinute: start }).then(setProblem)} />
        <Button label="Cancel" variant="secondary" onPress={onClose} />
      </View>
    </Modal>
  );
}

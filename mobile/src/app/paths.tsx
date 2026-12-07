import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Card, CardTitle, CompletionAndMastery, ProgressBar, SessionRow, StatTile } from '@/components/paths/parts';
import { Button, EmptyState, Icon, Pill, useColors, type IconName } from '@/components/ui';
import { pathProgress } from '@/data/path-adapt';
import { useStudyData } from '@/hooks/use-study-data';
import { pathXp } from '@/lib/achievements';
import { autoPausedOn, catchUp, dismissAutoPause, resumePath } from '@/data/path-calendar';
import { dismissTip, isTipDismissed } from '@/data/settings';
import { listActiveSessions, listNodes, listPaths, type PathSummary } from '@/data/paths';
import { addDays, dayKey, fromDayKey, WEEKDAYS } from '@/lib/dates';
import { dayLabel, missedRecap, nextItem, pastDayLabel, SESSION_KINDS, timeRange } from '@/lib/path-view';
import { AUTO_PAUSE_DAYS } from '@/lib/path-schedule';
import type { PathSession } from '@/lib/paths';
import { refreshSessionAlerts } from '@/services/path-alerts';
import { clearPlanJob, usePlanJob } from '@/services/path-planner';

type Row = PathSummary & { mastered: number; masteredPercent: number; next: { id: string; title: string } | null };
type Tab = 'today' | 'paths' | 'schedule' | 'progress';
type Filter = 'all' | 'active' | 'paused' | 'done';

const STATUS_LABEL: Record<PathSummary['status'], string> = {
  draft: 'Draft',
  active: 'Active',
  paused: 'Paused',
  completed: 'Finished',
  archived: 'Archived',
};

const TABS: { key: Tab; label: string; icon: IconName }[] = [
  { key: 'today', label: 'Today', icon: 'today-outline' },
  { key: 'paths', label: 'Paths', icon: 'map-outline' },
  { key: 'schedule', label: 'Schedule', icon: 'calendar-outline' },
  { key: 'progress', label: 'Progress', icon: 'stats-chart-outline' },
];

/** Days of history loaded for the Progress tab, and days ahead for the Schedule tab. */
const HISTORY_DAYS = 60;
const AHEAD_DAYS = 13;

/**
 * Learning paths home, in four tabs: Today (what to study now), Paths (every path), Schedule (the
 * coming days across active paths) and Progress (streak and study time).
 * URL: /paths[?tab=today|paths|schedule|progress]
 */
export default function PathsScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ tab?: Tab }>();
  const [tab, setTab] = useState<Tab>(params.tab && TABS.some((t) => t.key === params.tab) ? params.tab : 'today');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [sessions, setSessions] = useState<PathSession[]>([]);
  const [topics, setTopics] = useState<Map<string, string>>(new Map());
  const [autoPaused, setAutoPaused] = useState<AutoPaused[]>([]);
  const [version, setVersion] = useState(0);

  useFocusEffect(
    useCallback(() => {
      let live = true;
      void (async () => {
        // Sessions whose time has passed are marked missed and the calendar planned again, before showing it.
        await catchUp(db).catch(() => undefined);
        const paths = await listPaths(db);
        const now = new Date();
        const loadedSessions = await listActiveSessions(db, dayKey(addDays(now, -HISTORY_DAYS)), dayKey(addDays(now, AHEAD_DAYS)));
        const names = new Map<string, string>();
        const loaded: Row[] = [];
        const paused: AutoPaused[] = [];
        for (const path of paths) {
          const nodes = await listNodes(db, path.id);
          for (const n of nodes) names.set(n.id, n.title);
          const { mastery } = await pathProgress(db, path.id);
          const next = nextItem(nodes);
          if (path.status === 'paused') {
            const day = await autoPausedOn(db, path.id);
            if (day) paused.push({ id: path.id, title: path.title, day });
          }
          loaded.push({ ...path, mastered: mastery.counts.mastered, masteredPercent: mastery.masteredPercent, next: next ? { id: next.id, title: next.title } : null });
        }
        if (!live) return;
        setRows(loaded);
        setSessions(loadedSessions);
        setTopics(names);
        setAutoPaused(paused);
        void refreshSessionAlerts(db).catch(() => undefined);
      })();
      return () => {
        live = false;
      };
      // `version` loads everything again when it changes (ctx.reload).
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [db, version]),
  );

  const create = () => router.push('/paths/new');
  if (rows === null) return <View className="flex-1 bg-page" />;

  if (rows.length === 0) {
    return (
      <View className="flex-1 bg-page">
        <Stack.Screen options={{ title: 'Learning paths' }} />
        <View className="w-full max-w-3xl self-center px-4 pt-3">
          <PlanningCard />
        </View>
        <EmptyState
          icon="map-outline"
          title="Learn anything, step by step"
          text="Say what you want to learn and how much time you have. AI plans a roadmap with lessons, practice, quizzes and projects, puts it on your calendar, and adjusts it to how you do."
          action={
            <View className="w-full max-w-xs gap-2">
              <Button label="Plan a learning path" icon="sparkles" onPress={create} />
              <Button
                label="Use ChatGPT or Claude"
                icon="chatbubble-ellipses-outline"
                variant="secondary"
                onPress={() => router.push({ pathname: '/paths/new', params: { via: 'external' } })}
              />
            </View>
          }
        />
      </View>
    );
  }

  const pathTitles = new Map(rows.map((p) => [p.id, p.title]));
  const manyPaths = rows.filter((p) => p.status === 'active').length > 1;
  const ctx: Ctx = {
    rows,
    sessions,
    topics,
    pathTitles,
    manyPaths,
    autoPaused,
    today: dayKey(new Date()),
    create,
    showSchedule: () => setTab('schedule'),
    reload: () => setVersion((v) => v + 1),
  };

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen options={{ title: 'Learning paths' }} />
      <View className="w-full max-w-3xl self-center px-4 pt-3">
        <TabBar active={tab} onChange={setTab} />
      </View>
      <ScrollView contentContainerClassName="w-full max-w-3xl gap-4 self-center p-4" contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
        {tab === 'today' || tab === 'paths' ? <PlanningCard /> : null}
        {tab === 'today' ? <TodayTab ctx={ctx} /> : null}
        {tab === 'paths' ? <PathsTab ctx={ctx} /> : null}
        {tab === 'schedule' ? <ScheduleTab ctx={ctx} /> : null}
        {tab === 'progress' ? <ProgressTab ctx={ctx} /> : null}
      </ScrollView>
    </View>
  );
}

/** A path that paused itself after missed study days (data/path-calendar.ts catchUp). */
type AutoPaused = { id: string; title: string; day: string };

type Ctx = {
  rows: Row[];
  sessions: PathSession[];
  topics: Map<string, string>;
  pathTitles: Map<string, string>;
  manyPaths: boolean;
  autoPaused: AutoPaused[];
  today: string;
  create: () => void;
  showSchedule: () => void;
  /** Loads everything again (after resuming a path, say). */
  reload: () => void;
};

/** Where a session leads: its topic (with the session's timer), or the path's schedule. */
function openSession(s: PathSession) {
  if (s.nodeId) router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { id: s.pathId, nodeId: s.nodeId, sessionId: s.id } });
  else router.push({ pathname: '/paths/[id]/schedule', params: { id: s.pathId } });
}

function sessionTopic(ctx: Ctx, s: PathSession) {
  return s.nodeId ? (ctx.topics.get(s.nodeId) ?? null) : (ctx.pathTitles.get(s.pathId) ?? null);
}

function TabBar({ active, onChange }: { active: Tab; onChange: (tab: Tab) => void }) {
  const colors = useColors();
  return (
    <View className="flex-row rounded-2xl bg-surface p-1" accessibilityRole="tablist">
      {TABS.map((t) => {
        const on = t.key === active;
        return (
          <Pressable
            key={t.key}
            onPress={() => onChange(t.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={t.label}
            className={`flex-1 items-center gap-0.5 rounded-xl py-2 ${on ? 'bg-card' : 'active:bg-line'}`}
          >
            <Icon name={t.icon} size={18} color={on ? colors.primary : colors.muted} />
            <Text className={`text-xs font-semibold ${on ? 'text-primary' : 'text-muted'}`}>{t.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A roadmap being planned in the background (services/path-planner), or ready to look at. */
function PlanningCard() {
  const colors = useColors();
  const job = usePlanJob();
  if (!job) return null;
  const open = () => router.push('/paths/new');
  const goal = job.draft.goal.trim();

  if (job.status === 'planning') {
    return (
      <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={`${job.label} ${goal}`} className="flex-row items-center gap-3 rounded-2xl border border-primary bg-card p-4 active:bg-surface">
        <ActivityIndicator color={colors.primary} />
        <View className="flex-1">
          <Text className="text-base font-bold text-ink">{job.label}</Text>
          <Text className="text-sm text-muted" numberOfLines={1}>
            {goal}
          </Text>
          <Text className="text-xs text-muted">Keep using the app. It’ll be ready here in a minute.</Text>
        </View>
      </Pressable>
    );
  }

  const ready = job.status === 'ready';
  return (
    <View className={`gap-3 rounded-2xl border bg-card p-4 ${ready ? 'border-calm' : 'border-alert/50'}`}>
      <View className="flex-row items-center gap-3">
        <Icon name={ready ? 'checkmark-circle' : 'alert-circle-outline'} size={26} color={ready ? colors.calm : colors.alert} />
        <View className="flex-1">
          <Text className="text-base font-bold text-ink">{ready ? 'Your roadmap is ready' : 'Planning didn’t work'}</Text>
          <Text className="text-sm text-muted" numberOfLines={2}>
            {ready ? (job.plan?.title || goal) : (job.error ?? goal)}
          </Text>
        </View>
      </View>
      <View className="flex-row gap-2">
        <Button label="Discard" icon="trash-outline" variant="secondary" className="flex-1 px-2" onPress={clearPlanJob} />
        <Button label={ready ? 'Review and start' : 'Try again'} icon={ready ? 'eye-outline' : 'refresh'} variant={ready ? 'cta' : 'primary'} className="flex-[2] px-2" onPress={open} />
      </View>
    </View>
  );
}

// ─── Today ──────────────────────────────────────────────────────────────────────────────────────

function TodayTab({ ctx }: { ctx: Ctx }) {
  const colors = useColors();
  const todays = ctx.sessions.filter((s) => s.day === ctx.today && s.status !== 'skipped');
  const done = todays.filter((s) => s.status === 'done');
  const upNext = todays.find((s) => s.status === 'planned');
  const doneMinutes = Math.round(done.reduce((sum, s) => sum + s.seconds, 0) / 60);
  const active = ctx.rows.filter((p) => p.status === 'active' && p.next);
  const tomorrow = ctx.sessions.find((s) => s.day > ctx.today && s.status === 'planned');

  return (
    <>
      {ctx.autoPaused.map((p) => (
        <AutoPausedNote key={p.id} ctx={ctx} path={p} />
      ))}
      <MissedNote ctx={ctx} />
      {upNext ? (
        <Card className="border-primary">
          <Text className="text-xs font-bold uppercase text-primary">Up next · {timeRange(upNext)}</Text>
          <View className="flex-row items-center gap-3">
            <View className="h-11 w-11 items-center justify-center rounded-xl bg-primary-soft">
              <Icon name={SESSION_KINDS[upNext.kind].icon} size={22} color={colors.primary} />
            </View>
            <View className="flex-1">
              <Text className="text-base font-bold text-ink" numberOfLines={2}>
                {sessionTopic(ctx, upNext) ?? SESSION_KINDS[upNext.kind].label}
              </Text>
              <Text className="text-sm text-muted">
                {SESSION_KINDS[upNext.kind].label} · {upNext.minutes} min{ctx.manyPaths ? ` · ${ctx.pathTitles.get(upNext.pathId)}` : ''}
              </Text>
            </View>
          </View>
          <Button label="Start now" icon="play" variant="cta" onPress={() => openSession(upNext)} />
        </Card>
      ) : todays.length > 0 ? (
        <Card className="border-calm/40">
          <View className="flex-row items-center gap-3">
            <Icon name="checkmark-circle" size={28} color={colors.calm} />
            <View className="flex-1">
              <Text className="text-base font-bold text-ink">All done for today</Text>
              <Text className="text-sm text-muted">{doneMinutes} min studied. Nice work.</Text>
            </View>
          </View>
        </Card>
      ) : (
        <Card>
          <View className="flex-row items-center gap-3">
            <Icon name="cafe-outline" size={26} color={colors.muted} />
            <View className="flex-1">
              <Text className="text-base font-bold text-ink">Nothing planned today</Text>
              <Text className="text-sm text-muted">
                {tomorrow ? `Next session: ${dayLabel(tomorrow.day, ctx.today)}, ${timeRange(tomorrow)}.` : 'Study ahead below, or plan a path.'}
              </Text>
            </View>
          </View>
        </Card>
      )}

      {todays.length > 0 ? <TodaysPlan ctx={ctx} todays={todays} /> : null}

      {active.length > 0 ? (
        <Card className="p-0 py-3">
          <View className="px-4 pb-1">
            <CardTitle>Continue learning</CardTitle>
          </View>
          {active.map((p, i) => (
            <Pressable
              key={p.id}
              onPress={() => router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { id: p.id, nodeId: p.next!.id } })}
              accessibilityRole="button"
              accessibilityLabel={`Continue ${p.title}: ${p.next!.title}`}
              className={`flex-row items-center gap-3 px-4 py-3 active:bg-surface ${i === 0 ? '' : 'border-t border-line'}`}
            >
              <View className="h-9 w-9 items-center justify-center rounded-xl bg-primary-soft">
                <Icon name="play-outline" size={18} color={colors.primary} />
              </View>
              <View className="flex-1">
                <Text className="text-sm font-semibold text-ink" numberOfLines={1}>
                  {p.next!.title}
                </Text>
                <Text className="text-xs text-muted" numberOfLines={1}>
                  {p.title} · {p.percent}% done
                </Text>
              </View>
              <Icon name="chevron-forward" size={16} color={colors.muted} />
            </Pressable>
          ))}
        </Card>
      ) : null}
    </>
  );
}

type PlanFilter = 'upcoming' | 'missed' | 'all';

const PLAN_FILTERS: { key: PlanFilter; label: string; match: (s: PathSession) => boolean }[] = [
  { key: 'upcoming', label: 'Upcoming', match: (s) => s.status === 'planned' },
  { key: 'missed', label: 'Missed', match: (s) => s.status === 'missed' },
  { key: 'all', label: 'All', match: () => true },
];

/**
 * Today's sessions with a filter. Upcoming is one list by time, each row led by its path's name;
 * Missed and All are in one section per path (in the order each path's first session comes).
 */
function TodaysPlan({ ctx, todays }: { ctx: Ctx; todays: PathSession[] }) {
  const done = todays.filter((s) => s.status === 'done');
  const plannedMinutes = todays.reduce((sum, s) => sum + s.minutes, 0);
  const doneMinutes = Math.round(done.reduce((sum, s) => sum + s.seconds, 0) / 60);
  const counts = Object.fromEntries(PLAN_FILTERS.map((f) => [f.key, todays.filter(f.match).length])) as Record<PlanFilter, number>;
  const [filter, setFilter] = useState<PlanFilter>(counts.upcoming > 0 ? 'upcoming' : 'all');
  const shown = todays.filter(PLAN_FILTERS.find((f) => f.key === filter)!.match);
  const pathIds = [...new Set(shown.map((s) => s.pathId))];

  return (
    <Card className="p-0 py-3">
      <View className="gap-2 px-4 pb-1">
        <CardTitle right={<Text className="text-sm text-muted">{`${done.length} of ${todays.length}`}</Text>}>Today’s plan</CardTitle>
        <ProgressBar label="Studied" percent={plannedMinutes ? (doneMinutes / plannedMinutes) * 100 : 0} detail={`${doneMinutes} of ${plannedMinutes} min`} tone="calm" />
        <View className="flex-row gap-2 pt-1">
          {PLAN_FILTERS.map((f) => {
            const on = f.key === filter;
            return (
              <Pressable
                key={f.key}
                onPress={() => setFilter(f.key)}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                className={`rounded-full px-3.5 py-1.5 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
              >
                <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>
                  {f.label} {counts[f.key]}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {shown.length === 0 ? (
        <Text className="px-4 py-3 text-sm text-muted">{filter === 'missed' ? 'Nothing missed today.' : 'Nothing left for today.'}</Text>
      ) : filter === 'upcoming' ? (
        // What's still to come is one list by time; each row says which path it's for.
        <View className="mt-2 border-t border-line">
          {[...shown]
            .sort((x, y) => x.startMinute - y.startMinute)
            .map((s, i) => (
              <SessionRow
                key={s.id}
                session={s}
                topic={sessionTopic(ctx, s)}
                today={ctx.today}
                first={i === 0}
                label={ctx.pathTitles.get(s.pathId)}
                onPress={() => openSession(s)}
              />
            ))}
        </View>
      ) : (
        pathIds.map((pathId) => {
          const all = todays.filter((s) => s.pathId === pathId);
          const rows = shown.filter((s) => s.pathId === pathId);
          return (
            <View key={pathId} className="mt-2">
              <View className="flex-row items-center gap-2 border-t border-line bg-surface/60 px-4 py-2">
                <Text className="flex-1 text-sm font-bold text-ink" numberOfLines={1}>
                  {ctx.pathTitles.get(pathId) ?? 'Learning path'}
                </Text>
                <Text className="text-xs text-muted">
                  {all.filter((s) => s.status === 'done').length} of {all.length} done
                </Text>
              </View>
              {rows.map((s) => (
                <SessionRow key={s.id} session={s} topic={sessionTopic(ctx, s)} today={ctx.today} first={false} onPress={() => openSession(s)} />
              ))}
            </View>
          );
        })
      )}
    </Card>
  );
}

/** How many missed sessions the note lists before "and N more". */
const MISSED_SHOWN = 3;

/**
 * Sessions missed lately, and where the calendar moved that work, so it never disappears silently.
 * "Got it" hides it until something else is missed.
 */
function MissedNote({ ctx }: { ctx: Ctx }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const recap = missedRecap(ctx.sessions, ctx.today);
  const key = recap ? `missed:${recap.items[0].missed.id}` : null;
  const [hidden, setHidden] = useState<boolean | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let live = true;
    if (key) void isTipDismissed(db, key).then((d) => live && setHidden(d));
    return () => {
      live = false;
    };
  }, [db, key]);

  if (!recap || !key || hidden !== false) return null;
  const n = recap.items.length;
  const moved = recap.items.filter((i) => i.movedTo).length;
  const plural = n === 1 ? 'session' : 'sessions';

  // Collapsed, the first MISSED_SHOWN sessions are listed (newest first), still by day and path.
  const limit = showAll ? Infinity : MISSED_SHOWN;
  const groups = recap.days.flatMap(({ day, paths }) => paths.map((p) => ({ day, ...p })));
  const before = groups.map((_, i) => groups.slice(0, i).reduce((sum, g) => sum + g.items.length, 0));
  const shownDays = recap.days
    .map(({ day }) => ({
      day,
      paths: groups
        .map((g, i) => ({ ...g, items: g.items.slice(0, Math.max(0, limit - before[i])), total: g.items.length }))
        .filter((g) => g.day === day && g.items.length > 0),
    }))
    .filter((d) => d.paths.length > 0);

  return (
    <Card className="border-warning/60">
      <View className="flex-row items-start gap-3">
        <Icon name="time-outline" size={24} color={colors.warning} />
        <View className="flex-1 gap-0.5">
          <Text className="text-base font-bold text-ink">
            You missed {n} {plural} {recap.yesterday ? 'yesterday' : 'this week'}
          </Text>
          <Text className="text-sm text-muted">
            {moved === n
              ? 'No problem. The work was moved to your next study times.'
              : moved > 0
                ? 'Most of it was moved to your next study times.'
                : 'Your calendar was planned again from now.'}
          </Text>
        </View>
      </View>
      <View className="gap-3">
        {shownDays.map(({ day, paths }) => (
          <View key={day} className="gap-2">
            <Text className="text-xs font-bold uppercase text-muted">{pastDayLabel(day, ctx.today)}</Text>
            {paths.map(({ pathId, items, total }) => (
              <View key={pathId} className="gap-1.5 rounded-xl bg-surface px-3 py-2">
                <Text className="text-sm font-bold text-ink" numberOfLines={1}>
                  {ctx.pathTitles.get(pathId) ?? 'Learning path'}{' '}
                  <Text className="text-xs font-normal text-muted">
                    ({total} {total === 1 ? 'session' : 'sessions'})
                  </Text>
                </Text>
                {items.map(({ missed, movedTo }) => (
                  <View key={missed.id} className="flex-row items-center gap-2">
                    <Icon name={SESSION_KINDS[missed.kind].icon} size={16} color={colors.muted} />
                    <View className="flex-1">
                      <Text className="text-sm text-ink" numberOfLines={1}>
                        {SESSION_KINDS[missed.kind].label}: {sessionTopic(ctx, missed) ?? 'Study session'}
                      </Text>
                      <Text className={`text-xs ${movedTo ? 'text-calm' : 'text-muted'}`}>
                        {movedTo ? `Now ${dayLabel(movedTo.day, ctx.today).toLowerCase()}, ${timeRange(movedTo)}` : 'Back in your plan'}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            ))}
          </View>
        ))}
        {n > MISSED_SHOWN ? (
          <Pressable onPress={() => setShowAll((v) => !v)} accessibilityRole="button" className="flex-row items-center gap-1 self-start py-1">
            <Text className="text-sm font-semibold text-primary">{showAll ? 'Show less' : `Show all ${n}`}</Text>
            <Icon name={showAll ? 'chevron-up' : 'chevron-down'} size={14} color={colors.primary} />
          </Pressable>
        ) : null}
      </View>
      <View className="flex-row gap-2">
        <Button
          label="Got it"
          icon="checkmark"
          variant="secondary"
          className="flex-1 px-2"
          onPress={() => {
            setHidden(true);
            void dismissTip(db, key);
          }}
        />
        <Button label="See schedule" icon="calendar-outline" variant="secondary" className="flex-1 px-2" onPress={ctx.showSchedule} />
      </View>
    </Card>
  );
}

/**
 * A path paused itself after AUTO_PAUSE_DAYS study days in a row were missed, so its work stopped
 * piling up. Resume plans it again from today; "Keep paused" just hides the note.
 */
function AutoPausedNote({ ctx, path }: { ctx: Ctx; path: AutoPaused }) {
  const colors = useColors();
  const db = useSQLiteContext();
  const [busy, setBusy] = useState(false);
  return (
    <Card className="border-alert/50">
      <View className="flex-row items-start gap-3">
        <Icon name="pause-circle-outline" size={24} color={colors.alert} />
        <View className="flex-1 gap-0.5">
          <Text className="text-base font-bold text-ink">{path.title} is paused</Text>
          <Text className="text-sm text-muted">
            You missed {AUTO_PAUSE_DAYS} study days in a row, so we paused this path instead of piling up more sessions. Resume when you’re ready and it’s planned again from today.
          </Text>
        </View>
      </View>
      <View className="flex-row gap-2">
        <Button
          label="Keep paused"
          icon="close"
          variant="secondary"
          className="flex-1 px-2"
          disabled={busy}
          onPress={() => {
            setBusy(true);
            void dismissAutoPause(db, path.id).finally(ctx.reload);
          }}
        />
        <Button
          label="Resume"
          icon="play"
          variant="cta"
          className="flex-1 px-2"
          disabled={busy}
          onPress={() => {
            setBusy(true);
            void resumePath(db, path.id).finally(ctx.reload);
          }}
        />
      </View>
    </Card>
  );
}

// ─── Paths ──────────────────────────────────────────────────────────────────────────────────────

const FILTERS: { key: Filter; label: string; match: (s: PathSummary['status']) => boolean }[] = [
  { key: 'all', label: 'All', match: () => true },
  { key: 'active', label: 'Active', match: (s) => s === 'active' },
  { key: 'paused', label: 'Paused', match: (s) => s === 'paused' || s === 'draft' },
  { key: 'done', label: 'Finished', match: (s) => s === 'completed' || s === 'archived' },
];

function PathsTab({ ctx }: { ctx: Ctx }) {
  const colors = useColors();
  const [filter, setFilter] = useState<Filter>('all');
  const counts = Object.fromEntries(FILTERS.map((f) => [f.key, ctx.rows.filter((r) => f.match(r.status)).length])) as Record<Filter, number>;
  const shown = ctx.rows.filter((r) => FILTERS.find((f) => f.key === filter)!.match(r.status));

  return (
    <>
      <Button label="Plan a new learning path" icon="sparkles" onPress={ctx.create} />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2">
        {FILTERS.filter((f) => f.key === 'all' || counts[f.key] > 0).map((f) => {
          const on = f.key === filter;
          return (
            <Pressable
              key={f.key}
              onPress={() => setFilter(f.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              className={`rounded-full px-3.5 py-1.5 ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
            >
              <Text className={`text-sm font-semibold ${on ? 'text-white' : 'text-ink'}`}>
                {f.label} {counts[f.key]}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {shown.map((path) => (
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
          {path.next && (path.status === 'active' || path.status === 'paused') ? (
            <Pressable
              onPress={() => router.push({ pathname: '/paths/[id]/topic/[nodeId]', params: { id: path.id, nodeId: path.next!.id } })}
              accessibilityRole="button"
              accessibilityLabel={`Continue learning: ${path.next.title}`}
              className="flex-row items-center gap-3 rounded-xl bg-primary px-3 py-2.5 active:bg-primary-dark"
            >
              <Icon name="play" size={18} color={colors.white} />
              <View className="flex-1">
                <Text className="text-sm font-bold text-white">Continue learning</Text>
                <Text className="text-xs text-white/80" numberOfLines={1}>
                  Next: {path.next.title}
                </Text>
              </View>
              <Icon name="chevron-forward" size={16} color={colors.white} />
            </Pressable>
          ) : null}
        </Pressable>
      ))}
    </>
  );
}

// ─── Schedule ───────────────────────────────────────────────────────────────────────────────────

function ScheduleTab({ ctx }: { ctx: Ctx }) {
  const [picked, setPicked] = useState<string | null>(null);
  const days = Array.from({ length: 7 }, (_, i) => dayKey(addDays(fromDayKey(ctx.today), i)));
  const upcoming = ctx.sessions.filter((s) => s.day >= ctx.today && s.status !== 'skipped');
  const countOn = (day: string) => upcoming.filter((s) => s.day === day).length;
  const shown = upcoming.filter((s) => (picked ? s.day === picked : true));
  const shownDays = [...new Set(shown.map((s) => s.day))].sort();
  const weekMinutes = upcoming.filter((s) => s.day <= days[6]).reduce((sum, s) => sum + s.minutes, 0);

  return (
    <>
      <Card>
        <CardTitle right={<Text className="text-sm text-muted">{Math.round(weekMinutes / 6) / 10} h planned</Text>}>Next 7 days</CardTitle>
        <View className="flex-row gap-1">
          {days.map((day) => {
            const on = day === picked;
            const n = countOn(day);
            return (
              <Pressable
                key={day}
                onPress={() => setPicked(on ? null : day)}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                accessibilityLabel={`${dayLabel(day, ctx.today)}, ${n} sessions`}
                className={`flex-1 items-center gap-1 rounded-xl py-2 ${on ? 'bg-primary' : day === ctx.today ? 'bg-primary-soft' : 'active:bg-surface'}`}
              >
                <Text className={`text-xs ${on ? 'text-white' : 'text-muted'}`}>{WEEKDAYS[fromDayKey(day).getDay()]}</Text>
                <Text className={`text-base font-bold ${on ? 'text-white' : 'text-ink'}`}>{fromDayKey(day).getDate()}</Text>
                <View className="h-1.5 flex-row gap-0.5">
                  {Array.from({ length: Math.min(n, 4) }, (_, i) => (
                    <View key={i} className={`h-1.5 w-1.5 rounded-full ${on ? 'bg-white' : 'bg-primary'}`} />
                  ))}
                </View>
              </Pressable>
            );
          })}
        </View>
        {picked ? (
          <Pressable onPress={() => setPicked(null)} accessibilityRole="button" className="self-start">
            <Text className="text-sm font-semibold text-primary">Show all days</Text>
          </Pressable>
        ) : null}
      </Card>

      {shownDays.length === 0 ? (
        <EmptyState icon="calendar-outline" title="Nothing planned" text="Sessions from your active paths show here." />
      ) : (
        shownDays.map((day) => (
          <Card key={day} className="p-0 py-3">
            <Text className={`px-4 text-sm font-bold ${day === ctx.today ? 'text-primary' : 'text-ink'}`}>{dayLabel(day, ctx.today)}</Text>
            <View>
              {shown
                .filter((s) => s.day === day)
                .map((s, i) => (
                  <SessionRow
                    key={s.id}
                    session={s}
                    topic={sessionTopic(ctx, s)}
                    today={ctx.today}
                    first={i === 0}
                    note={ctx.manyPaths ? ctx.pathTitles.get(s.pathId) : undefined}
                    onPress={() => openSession(s)}
                  />
                ))}
            </View>
          </Card>
        ))
      )}

      <Button
        label="See it all on the calendar"
        icon="calendar-outline"
        variant="secondary"
        accessibilityLabel="Open the calendar: sessions with your reminders, exams and reviews"
        onPress={() => router.push('/calendar')}
      />

      {ctx.rows.some((p) => p.status === 'active') ? (
        <View className="gap-2">
          <Text className="px-1 text-xs text-muted">To move, skip or replan sessions, open a path’s own schedule:</Text>
          {ctx.rows
            .filter((p) => p.status === 'active')
            .map((p) => (
              <Button
                key={p.id}
                label={ctx.manyPaths ? p.title : 'Edit the schedule'}
                icon="create-outline"
                variant="secondary"
                onPress={() => router.push({ pathname: '/paths/[id]/schedule', params: { id: p.id } })}
              />
            ))}
        </View>
      ) : null}
    </>
  );
}

// ─── Progress ───────────────────────────────────────────────────────────────────────────────────

function ProgressTab({ ctx }: { ctx: Ctx }) {
  const colors = useColors();
  const study = useStudyData().data;
  const xpOf = (pathId: string) => (study ? pathXp(study, pathId, new Date()) : null);
  const past = ctx.sessions.filter((s) => s.day <= ctx.today);
  const doneDays = new Set(past.filter((s) => s.status === 'done').map((s) => s.day));

  // Streak: days in a row with a session done, up to today (or yesterday, if today isn't done yet).
  let streak = 0;
  let cursor = fromDayKey(ctx.today);
  if (!doneDays.has(ctx.today)) cursor = addDays(cursor, -1);
  while (doneDays.has(dayKey(cursor))) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }

  const weekStart = dayKey(addDays(fromDayKey(ctx.today), -6));
  const week = past.filter((s) => s.day >= weekStart);
  const weekDone = week.filter((s) => s.status === 'done');
  const weekMinutes = Math.round(weekDone.reduce((sum, s) => sum + s.seconds, 0) / 60);
  const weekDue = week.filter((s) => s.status !== 'skipped' && (s.day < ctx.today || s.status === 'done')).length;
  const kept = weekDue ? Math.round((weekDone.length / weekDue) * 100) : 0;
  const mastered = ctx.rows.reduce((sum, p) => sum + p.mastered, 0);
  const completed = ctx.rows.reduce((sum, p) => sum + p.done, 0);

  // Minutes a day over the last 7 days.
  const days = Array.from({ length: 7 }, (_, i) => dayKey(addDays(fromDayKey(ctx.today), i - 6)));
  const perDay = days.map((d) => Math.round(past.filter((s) => s.day === d && s.status === 'done').reduce((sum, s) => sum + s.seconds, 0) / 60));
  const top = Math.max(...perDay, 1);

  return (
    <>
      <Card>
        <View className="flex-row items-center gap-3">
          <Icon name="flame" size={32} color={streak > 0 ? colors.cta : colors.faint} />
          <View className="flex-1">
            <Text className="text-2xl font-extrabold text-ink">
              {streak} {streak === 1 ? 'day' : 'days'}
            </Text>
            <Text className="text-sm text-muted">
              {streak > 0 ? 'Session streak: days in a row with a planned session done.' : 'Finish a planned session today to start a session streak.'}
            </Text>
          </View>
        </View>
      </Card>

      <View className="flex-row flex-wrap gap-2">
        <StatTile value={`${weekMinutes} min`} label="studied this week" />
        <StatTile value={`${weekDone.length}`} label="sessions done this week" />
        <StatTile value={`${kept}%`} label="sessions kept this week" />
        <StatTile value={`${completed} · ${mastered}`} label="topics done · mastered" />
      </View>

      <Card>
        <CardTitle>Last 7 days</CardTitle>
        <View className="h-32 flex-row items-end gap-2" accessible accessibilityLabel={`Minutes studied: ${perDay.join(', ')}`}>
          {days.map((d, i) => (
            <View key={d} className="flex-1 items-center gap-1">
              <Text className="text-xs text-muted">{perDay[i] || ''}</Text>
              <View className={`w-full rounded-md ${d === ctx.today ? 'bg-primary' : 'bg-primary/50'}`} style={{ height: Math.max(4, (perDay[i] / top) * 80) }} />
              <Text className={`text-xs ${d === ctx.today ? 'font-bold text-primary' : 'text-muted'}`}>{WEEKDAYS[fromDayKey(d).getDay()]}</Text>
            </View>
          ))}
        </View>
      </Card>

      <Card>
        <CardTitle>By path</CardTitle>
        {ctx.rows
          .filter((p) => p.topics > 0)
          .map((p) => ({ ...p, xp: xpOf(p.id) }))
          .map((p) => (
            <Pressable
              key={p.id}
              onPress={() => router.push({ pathname: '/paths/[id]/progress', params: { id: p.id } })}
              accessibilityRole="button"
              className="gap-1 rounded-xl active:bg-surface"
            >
              <ProgressBar
                label={p.title}
                percent={p.percent}
                detail={`${p.percent}% · ${p.mastered} mastered${p.xp ? ` · ${p.xp.total.toLocaleString()} XP` : ''}`}
              />
            </Pressable>
          ))}
      </Card>
    </>
  );
}

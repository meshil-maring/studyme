import { router, Stack, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openRoute } from '@/components/notifications/open-route';
import { Button, EmptyState, Icon, IconButton, useColors } from '@/components/ui';
import { getSeen, loadInbox, markSeen } from '@/data/notifications';
import { useBackgroundJobs } from '@/hooks/use-background-jobs';
import { useReloadAfterSync } from '@/hooks/use-reload-after-sync';
import { dayKey } from '@/lib/dates';
import type { InboxItem, InboxTone } from '@/lib/inbox';
import { pastDayLabel } from '@/lib/path-view';
import { notificationPermission, refreshStudyAlerts, type Permission } from '@/services/notifications';
import { refreshSessionAlerts } from '@/services/path-alerts';

const openSettings = () => router.push('/notifications/settings');

/**
 * URL: /notifications — from Home's bell and More → More tools. What needs the student today and
 * what happened lately (lib/inbox.ts), each opening its screen. Looking marks everything seen, which
 * clears the dot on the bell; what was new keeps its dot until the screen is left.
 */
export default function NotificationsScreen() {
  const db = useSQLiteContext();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const jobs = useBackgroundJobs();
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [permission, setPermission] = useState<Permission | null>(null);

  const load = useCallback(() => {
    let live = true;
    Promise.all([loadInbox(db, { jobs }), getSeen(db)])
      .then(async ([list, seen]) => {
        if (!live) return;
        setItems(list);
        setFailed(false);
        setFresh((before) => new Set([...before, ...list.filter((item) => !seen.has(item.id)).map((item) => item.id)]));
        await markSeen(db, list);
      })
      .catch((error: unknown) => {
        console.error('Could not load notifications:', error);
        if (live) setFailed(true);
      });
    notificationPermission()
      .then((p) => live && setPermission(p))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [db, jobs]);
  useFocusEffect(load);
  useReloadAfterSync(load);
  // Leaving the screen: what was new has been seen.
  useFocusEffect(useCallback(() => () => setFresh(new Set()), []));

  async function allow() {
    const now = await notificationPermission({ ask: true });
    setPermission(now);
    if (now !== 'granted') return;
    // Whatever was waiting for permission can be scheduled now.
    void refreshStudyAlerts(db).catch(() => undefined);
    void refreshSessionAlerts(db).catch(() => undefined);
  }

  const today = dayKey(new Date());
  const todays = items?.filter((item) => item.group === 'today') ?? [];
  const recents = items?.filter((item) => item.group === 'recent') ?? [];

  return (
    <View className="flex-1 bg-page">
      <Stack.Screen
        options={{
          title: 'Notifications',
          headerRight: () => <IconButton icon="settings-outline" label="Notification settings" onPress={openSettings} />,
        }}
      />
      {failed && items === null ? (
        <EmptyState
          icon="alert-circle-outline"
          title="Couldn't load your notifications"
          text="Your study history is safe. Try again."
          action={<Button label="Try again" onPress={load} />}
        />
      ) : items === null ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator color={colors.primary} accessibilityLabel="Loading" />
        </View>
      ) : (
        <ScrollView
          contentContainerClassName="w-full max-w-2xl gap-6 self-center px-5 pt-3"
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        >
          {permission === 'undetermined' ? <AllowCard onAllow={() => void allow()} /> : null}

          {items.length === 0 ? (
            <EmptyState
              icon="notifications-outline"
              title="You’re all caught up"
              text="Reminders, reviews due, today's sessions, your streak, badges and AI results show up here."
              action={<Button label="Notification settings" icon="settings-outline" variant="secondary" onPress={openSettings} />}
            />
          ) : null}

          {todays.length > 0 ? (
            <View className="gap-2">
              <Heading>Needs you today</Heading>
              <List items={todays} fresh={fresh} />
            </View>
          ) : null}

          {recents.length > 0 ? (
            <View className="gap-2">
              <Heading>Recent</Heading>
              {days(recents).map(({ day, list }) => (
                <View key={day} className="gap-2">
                  <Text className="px-1 text-sm font-semibold text-muted">{day === today ? 'Today' : pastDayLabel(day, today)}</Text>
                  <List items={list} fresh={fresh} />
                </View>
              ))}
            </View>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}

/** The items by day, in the order given (newest first). */
function days(items: InboxItem[]): { day: string; list: InboxItem[] }[] {
  const out: { day: string; list: InboxItem[] }[] = [];
  for (const item of items) {
    const last = out[out.length - 1];
    if (last?.day === item.day) last.list.push(item);
    else out.push({ day: item.day, list: [item] });
  }
  return out;
}

function Heading({ children }: { children: string }) {
  return (
    <Text accessibilityRole="header" className="px-1 text-xs font-bold uppercase tracking-wider text-muted">
      {children}
    </Text>
  );
}

const TONES: Record<InboxTone, { color: InboxTone; soft: string }> = {
  primary: { color: 'primary', soft: 'bg-primary-soft' },
  calm: { color: 'calm', soft: 'bg-calm-soft' },
  cta: { color: 'cta', soft: 'bg-cta/15' },
  alert: { color: 'alert', soft: 'bg-alert/10' },
  warning: { color: 'warning', soft: 'bg-warning/15' },
};

function List({ items, fresh }: { items: InboxItem[]; fresh: ReadonlySet<string> }) {
  const colors = useColors();
  return (
    <View className="overflow-hidden rounded-3xl bg-surface">
      {items.map((item, i) => {
        const tone = TONES[item.tone];
        const isNew = fresh.has(item.id);
        return (
          <Pressable
            key={item.id}
            onPress={() => openRoute(item.href)}
            accessibilityRole="button"
            accessibilityLabel={`${isNew ? 'New. ' : ''}${item.title}. ${item.detail}`}
            className={`flex-row items-center gap-3 p-4 active:bg-line ${i > 0 ? 'border-t border-line' : ''}`}
          >
            <View className={`h-11 w-11 items-center justify-center rounded-2xl ${tone.soft}`}>
              <Icon name={item.icon} size={22} color={colors[tone.color]} />
            </View>
            <View className="flex-1">
              <Text className="text-base font-bold text-ink">{item.title}</Text>
              <Text className="text-sm text-muted">{item.detail}</Text>
            </View>
            {isNew ? <View testID="new-dot" className="h-2.5 w-2.5 rounded-full bg-primary" /> : null}
            <Icon name="chevron-forward" size={18} color={colors.faint} />
          </Pressable>
        );
      })}
    </View>
  );
}

/** Notifications were never allowed on this phone: offer to, once, at the top. */
function AllowCard({ onAllow }: { onAllow: () => void }) {
  const colors = useColors();
  return (
    <View className="gap-3 rounded-3xl border border-primary bg-card p-4">
      <View className="flex-row items-center gap-3">
        <View className="h-11 w-11 items-center justify-center rounded-2xl bg-primary-soft">
          <Icon name="notifications-outline" size={22} color={colors.primary} />
        </View>
        <View className="flex-1">
          <Text className="text-base font-bold text-ink">Get these on your phone too</Text>
          <Text className="text-sm text-muted">Reminders when reviews are due, before path sessions and when your streak needs you.</Text>
        </View>
      </View>
      <Button label="Turn on notifications" icon="notifications" onPress={onAllow} />
    </View>
  );
}

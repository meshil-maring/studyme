import { usePathname } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, scaled, useColors } from '@/components/ui';
import { listRecallCards, setRecall } from '@/data/cards';
import type { FavoriteCard } from '@/data/types';
import { onRecallsChanged } from '@/lib/recall-events';
import { recallMessage } from '@/lib/recall';
import { browserNotifications, refreshRecallAlerts } from '@/services/notifications';
import { useSyncVersion } from '@/providers/account-context';

import { openRoute } from './open-route';

/** A timer waits at most this long, then looks again (a phone asleep can stretch timers). */
const MAX_WAIT_MS = 15 * 60 * 1000;
const SNOOZE_MINUTES = 10;

/** One recall of one card: a new time for the same card is a new reminder. */
const keyOf = (card: FavoriteCard) => `${card.id}@${card.recallAt}`;

/** While studying, the session brings short recalls back by itself: the reminder waits until after. */
const isStudying = (path: string) => path.startsWith('/study') || path.startsWith('/revise');

/**
 * "Recall me" reminders while the app is open, on phones and on the web: when a card's time comes,
 * a banner at the top says so, with Recall now and Snooze. In a browser tab that is in the
 * background, the browser's own notification goes off too (when allowed). With the app closed, the
 * phone's scheduled notification does the reminding (services/notifications.ts). Draws nothing
 * until a card is due; lives once, in the root layout.
 */
export function RecallKeeper() {
  const db = useSQLiteContext();
  const pathname = usePathname();
  const syncVersion = useSyncVersion();
  // Bumped to look again: a recall set or removed, the app back in front, a timer.
  const [check, setCheck] = useState(0);
  const [due, setDue] = useState<FavoriteCard[]>([]);
  const announced = useRef(new Set<string>());
  const studying = isStudying(pathname);

  const recheck = useCallback(() => setCheck((n) => n + 1), []);
  useEffect(() => onRecallsChanged(recheck), [recheck]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') recheck();
    });
    return () => sub.remove();
  }, [recheck]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const cards = await listRecallCards(db);
      if (cancelled) return;
      const now = Date.now();
      const at = (c: FavoriteCard) => new Date(c.recallAt ?? '').getTime();
      const dueNow = cards.filter((c) => at(c) <= now);
      const fresh = dueNow.filter((c) => !announced.current.has(keyOf(c)));
      for (const card of fresh) announced.current.add(keyOf(card));
      // Keep those still waiting (studied or removed ones drop out), and add the new ones.
      const still = new Set(dueNow.map(keyOf));
      setDue((shown) => [...shown.filter((c) => still.has(keyOf(c))), ...fresh]);
      if (fresh.length > 0) notifyBrowser(fresh);

      const next = cards.map(at).filter((t) => t > now).sort((a, b) => a - b)[0];
      if (next !== undefined) timer = setTimeout(recheck, Math.min(next - now + 250, MAX_WAIT_MS));
    })().catch((error: unknown) => console.warn('Could not check recall reminders:', error));
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [db, check, syncVersion, studying, recheck]);

  async function snooze() {
    const cards = due;
    setDue([]);
    const at = new Date(Date.now() + SNOOZE_MINUTES * 60_000).toISOString();
    for (const card of cards) await setRecall(db, card.id, at);
    void refreshRecallAlerts(db, { ask: false }).catch(() => {});
  }

  function recallNow() {
    const { url } = recallMessage(due);
    setDue([]);
    openRoute(url);
  }

  if (due.length === 0 || studying) return null;
  return <RecallBanner cards={due} onRecall={recallNow} onSnooze={snooze} onClose={() => setDue([])} />;
}

/** The browser's notification, only while the tab is out of sight (in sight, the banner says it). */
function notifyBrowser(cards: FavoriteCard[]) {
  const N = browserNotifications();
  if (!N || N.permission !== 'granted' || typeof document === 'undefined' || document.visibilityState === 'visible') return;
  const { title, body, url } = recallMessage(cards);
  try {
    const n = new N(title, { body, tag: 'recall-me' });
    n.onclick = () => {
      window.focus();
      openRoute(url);
      n.close();
    };
  } catch {
    // Some browsers only notify from a service worker; the banner still shows on return.
  }
}

function RecallBanner({
  cards,
  onRecall,
  onSnooze,
  onClose,
}: {
  cards: FavoriteCard[];
  onRecall: () => void;
  onSnooze: () => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { title, body } = recallMessage(cards);
  return (
    <Animated.View
      entering={FadeInUp}
      exiting={FadeOutUp}
      pointerEvents="box-none"
      className="absolute left-0 right-0 items-center px-3"
      style={{ top: insets.top + scaled(8), zIndex: 50, elevation: 12 }}
    >
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="assertive"
        className="w-full rounded-3xl border border-cta/60 bg-card p-4 shadow-xl"
        style={{ maxWidth: scaled(520) }}
      >
        <View className="flex-row items-start gap-3">
          <View className="h-11 w-11 items-center justify-center rounded-2xl bg-cta">
            <Icon name="alarm" size={22} color={colors.white} />
          </View>
          <View className="flex-1">
            <Text className="text-base font-bold text-ink">{title}</Text>
            <Text className="mt-0.5 text-sm text-muted" numberOfLines={2}>
              {body}
            </Text>
          </View>
          <Pressable
            onPress={onClose}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Close reminder"
            className="h-8 w-8 items-center justify-center rounded-full active:bg-surface"
          >
            <Icon name="close" size={18} color={colors.muted} />
          </Pressable>
        </View>
        <View className="mt-3 flex-row gap-2.5">
          <Pressable
            onPress={onSnooze}
            accessibilityRole="button"
            accessibilityLabel={`Snooze ${SNOOZE_MINUTES} minutes`}
            className="h-11 flex-1 flex-row items-center justify-center gap-1.5 rounded-full border border-line bg-card active:bg-surface"
          >
            <Icon name="time-outline" size={18} color={colors.ink} />
            <Text className="text-sm font-bold text-ink">Snooze {SNOOZE_MINUTES} min</Text>
          </Pressable>
          <Pressable
            onPress={onRecall}
            accessibilityRole="button"
            accessibilityLabel="Recall now"
            className="h-11 flex-1 flex-row items-center justify-center gap-1.5 rounded-full bg-cta active:opacity-90"
          >
            <Icon name="play" size={18} color={colors.white} />
            <Text className="text-sm font-bold text-white">Recall now</Text>
          </Pressable>
        </View>
      </View>
    </Animated.View>
  );
}

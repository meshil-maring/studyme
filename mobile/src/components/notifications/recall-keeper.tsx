import { usePathname } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { listRecallCards, setRecall } from '@/data/cards';
import { getNotificationPrefs } from '@/data/notifications';
import type { FavoriteCard } from '@/data/types';
import { DEFAULT_PREFS } from '@/lib/notifications';
import { onRecallsChanged } from '@/lib/recall-events';
import { recallMessage } from '@/lib/recall';
import { browserNotifications, refreshRecallAlerts } from '@/services/notifications';
import { useSyncVersion } from '@/providers/account-context';

import { openRoute } from './open-route';
import { ReminderBanner } from './reminder-banner';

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
 * phone's scheduled notification does the reminding (services/notifications.ts). Turning "Recall
 * me" off in Notification settings stops both. Draws nothing until a card is due; lives once, in the
 * root layout's banner stack (components/notifications/reminder-banner.tsx).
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
      const [all, prefs] = await Promise.all([listRecallCards(db), getNotificationPrefs(db).catch(() => DEFAULT_PREFS)]);
      if (cancelled) return;
      const cards = prefs.recallCards ? all : [];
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
  const { title, body } = recallMessage(due);
  return (
    <ReminderBanner
      tone="cta"
      icon="alarm"
      title={title}
      body={body}
      onClose={() => setDue([])}
      actions={[
        { label: `Snooze ${SNOOZE_MINUTES} min`, icon: 'time-outline', accessibilityLabel: `Snooze ${SNOOZE_MINUTES} minutes`, onPress: () => void snooze() },
        { label: 'Recall now', icon: 'play', primary: true, onPress: recallNow },
      ]}
    />
  );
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

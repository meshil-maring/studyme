import { router, usePathname } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Modal, Pressable, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withSequence, withSpring, withTiming } from 'react-native-reanimated';

import { Button, Icon, useColors } from '@/components/ui';
import { loadStudyData } from '@/data/analytics';
import { getSetting, setSetting, SETTINGS } from '@/data/settings';
import { achievements, type XpSummary } from '@/lib/achievements';

export type LevelUp = { from: number; xp: XpSummary };

/**
 * Whether the student reached a new level since last seen on this device. The first look only
 * remembers the level (no celebration for levels earned before this existed). The highest level
 * seen is kept, so dropping a level (missed study) and regaining it isn't celebrated twice.
 */
export async function checkLevelUp(db: Parameters<typeof loadStudyData>[0], today = new Date()): Promise<LevelUp | null> {
  const xp = achievements(await loadStudyData(db), today).level;
  const seen = Number(await getSetting(db, SETTINGS.xpLevelSeen));
  if (!Number.isFinite(seen) || seen < 1) {
    await setSetting(db, SETTINGS.xpLevelSeen, String(xp.level));
    return null;
  }
  if (xp.level <= seen) return null;
  await setSetting(db, SETTINGS.xpLevelSeen, String(xp.level));
  return { from: seen, xp };
}

/**
 * Celebrates a new level wherever the student is: checks after each screen change (studying ends
 * on another screen) and when the app comes back to the front. Lives once, in the root layout.
 */
export function LevelUpWatcher() {
  const db = useSQLiteContext();
  const pathname = usePathname();
  const [shown, setShown] = useState<LevelUp | null>(null);
  const busy = useRef(false);

  const check = useCallback(() => {
    if (busy.current) return;
    busy.current = true;
    checkLevelUp(db)
      .then((up) => up && setShown(up))
      .catch(() => {})
      .finally(() => {
        busy.current = false;
      });
  }, [db]);

  // A moment after arriving on a screen, so the screen's own loading goes first.
  useEffect(() => {
    const timer = setTimeout(check, 800);
    return () => clearTimeout(timer);
  }, [pathname, check]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => state === 'active' && check());
    return () => sub.remove();
  }, [check]);

  return shown ? <LevelUpCelebration up={shown} onClose={() => setShown(null)} /> : null;
}

const SPARKS = 12;

/** The celebration: the new level bursts in with sparks, then the bar fills towards the next. */
export function LevelUpCelebration({ up, onClose }: { up: LevelUp; onClose: () => void }) {
  const colors = useColors();
  const still = useReducedMotion();
  const { xp, from } = up;
  const percent = Math.min(100, Math.max(0, ((xp.points - xp.from) / (xp.next - xp.from)) * 100));
  const jumped = xp.level - from;

  const badge = useSharedValue(still ? 1 : 0);
  const glow = useSharedValue(still ? 1 : 0);
  const words = useSharedValue(still ? 1 : 0);
  const bar = useSharedValue(still ? percent : 0);
  useEffect(() => {
    if (still) return;
    badge.value = withSpring(1, { damping: 7, stiffness: 120 });
    glow.value = withSequence(withTiming(1.35, { duration: 450 }), withTiming(1, { duration: 500 }));
    words.value = withDelay(250, withTiming(1, { duration: 400 }));
    bar.value = withDelay(650, withTiming(percent, { duration: 900 }));
  }, [still, badge, glow, words, bar, percent]);

  const badgeStyle = useAnimatedStyle(() => ({ transform: [{ scale: badge.value }, { rotate: `${(1 - badge.value) * -90}deg` }] }));
  const glowStyle = useAnimatedStyle(() => ({ transform: [{ scale: glow.value }], opacity: Math.min(1, glow.value) * 0.35 }));
  const wordsStyle = useAnimatedStyle(() => ({ opacity: words.value, transform: [{ translateY: (1 - words.value) * 16 }] }));
  const barStyle = useAnimatedStyle(() => ({ width: `${bar.value}%` }));

  const close = () => onClose();
  return (
    <Modal transparent visible animationType="fade" onRequestClose={close} statusBarTranslucent>
      <Pressable onPress={close} accessibilityLabel="Close" className="flex-1 items-center justify-center bg-black/60 p-6">
        <Pressable
          onPress={() => {}}
          accessible={false}
          className="w-full max-w-sm items-center gap-4 rounded-3xl bg-surface px-6 pb-6 pt-10"
        >
          <View className="h-40 w-40 items-center justify-center">
            {still ? null : Array.from({ length: SPARKS }, (_, i) => <Spark key={i} index={i} color={i % 2 ? colors.cta : colors.primary} />)}
            <Animated.View style={glowStyle} className="absolute h-36 w-36 rounded-full bg-cta" />
            <Animated.View
              style={badgeStyle}
              accessible
              accessibilityRole="header"
              accessibilityLabel={`Level up! You reached level ${xp.level}`}
              className="h-28 w-28 items-center justify-center rounded-full border-4 border-cta bg-primary"
            >
              <Text className="text-xs font-extrabold tracking-widest text-white">LEVEL</Text>
              <Text className="text-5xl font-extrabold text-white">{xp.level}</Text>
            </Animated.View>
          </View>

          <Animated.View style={wordsStyle} className="w-full items-center gap-2">
            <Text className="text-3xl font-extrabold text-cta">Level up!</Text>
            <Text className="text-center text-base text-ink">
              {jumped > 1 ? `Up ${jumped} levels at once, from ${from} to ${xp.level}.` : `You reached level ${xp.level}.`} Your steady study is paying off.
            </Text>
            <View className="mt-2 w-full gap-1.5">
              <View className="flex-row justify-between">
                <Text className="text-sm font-bold text-ink">{xp.points.toLocaleString()} XP</Text>
                <Text className="text-sm text-muted">
                  {(xp.next - xp.points).toLocaleString()} to level {xp.level + 1}
                </Text>
              </View>
              <View className="h-3 overflow-hidden rounded-full bg-line">
                <Animated.View style={barStyle} className="h-3 rounded-full bg-primary" />
              </View>
            </View>
            <View className="mt-1 flex-row items-center gap-2 rounded-2xl bg-card px-3 py-2">
              <Icon name="flame" size={18} color={colors.cta} />
              <Text className="flex-1 text-sm text-ink">Reach your daily goal each day: the streak bonus levels you up fastest.</Text>
            </View>
          </Animated.View>

          <View className="w-full gap-2">
            <Button label="Keep going" icon="arrow-forward" variant="cta" onPress={close} />
            <Pressable
              onPress={() => {
                close();
                router.push('/progress/achievements');
              }}
              accessibilityRole="button"
              hitSlop={8}
              className="items-center py-1"
            >
              <Text className="text-sm font-bold text-primary">See achievements</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** One spark flying out from the badge and fading. */
function Spark({ index, color }: { index: number; color: string }) {
  const t = useSharedValue(0);
  const angle = (index / SPARKS) * Math.PI * 2;
  const distance = index % 2 ? 78 : 64;
  useEffect(() => {
    t.value = withDelay(120 + (index % 3) * 60, withTiming(1, { duration: 900 }));
  }, [t, index]);
  const style = useAnimatedStyle(() => ({
    opacity: t.value < 0.7 ? 1 : (1 - t.value) / 0.3,
    transform: [{ translateX: Math.cos(angle) * distance * t.value }, { translateY: Math.sin(angle) * distance * t.value }, { scale: 0.4 + t.value * 0.8 }],
  }));
  return (
    <Animated.View style={style} className="absolute">
      <Icon name="star" size={16} color={color} />
    </Animated.View>
  );
}

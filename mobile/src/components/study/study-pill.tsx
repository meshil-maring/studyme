import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Animated,
  Keyboard,
  PanResponder,
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FocusSoundSheet } from '@/components/study/focus-sound';
import { Icon, scaled, useColors } from '@/components/ui';
import { getSetting, setSetting, SETTINGS } from '@/data/settings';
import { formatClock, PHASE_LABELS } from '@/lib/pomodoro';
import { DEFAULT_PILL_POSITION, parsePillPosition, pillTop, snapPill, type PillPosition } from '@/lib/study-pill';
import { useFocusSound } from '@/providers/focus-sound';
import { usePomodoro } from '@/providers/pomodoro';

// Screens that ask for the pill to step aside: ones with the music button in their header
// already, the pen screens, and welcome. Counted, so two asking at once both have to let go.
let hiders = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const isHidden = () => hiders > 0;

/**
 * Hides the floating pill while this screen is showing (not while it sits under another one).
 * Pass false to let it show again, e.g. when a pen toolbar closes.
 */
export function useHideStudyPill(hide = true) {
  useFocusEffect(
    useCallback(() => {
      if (!hide) return;
      hiders += 1;
      emit();
      return () => {
        hiders -= 1;
        emit();
      };
    }, [hide]),
  );
}

/** True while the on-screen keyboard is up (never on the web, which has no such event). */
function useKeyboardShown() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    // iOS says so before the keyboard moves, Android only after.
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const a = Keyboard.addListener(showEvent, () => setShown(true));
    const b = Keyboard.addListener(hideEvent, () => setShown(false));
    return () => {
      a.remove();
      b.remove();
    };
  }, []);
  return shown;
}

const EDGE = 8; // gap to the screen edge, in points
const DRAG_SLOP = 6; // movement before a touch counts as a drag, not a tap

/**
 * The Pomodoro timer and study sound, floating over every screen while either is on: time
 * left and pause/resume (or stop for a sound). Tap it for the full timer and sounds sheet; drag
 * it anywhere and it sticks to the nearer side. Shows nothing while both are off.
 */
export function StudyPill() {
  const timer = usePomodoro();
  const { playing, stop } = useFocusSound();
  const hiddenByScreen = useSyncExternalStore(subscribe, isHidden, isHidden);
  const keyboard = useKeyboardShown();
  const [open, setOpen] = useState(false);
  const timing = timer.status !== 'idle';
  if (!(timing || playing) && !open) return null;
  if ((hiddenByScreen || keyboard) && !open) return null;
  return (
    <>
      {timing || playing ? <FloatingPill onOpen={() => setOpen(true)} onStopSound={stop} /> : null}
      <FocusSoundSheet visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

function FloatingPill({ onOpen, onStopSound }: { onOpen: () => void; onStopSound: () => void }) {
  const db = useSQLiteContext();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const timer = usePomodoro();
  const { playing, sound } = useFocusSound();
  const timing = timer.status !== 'idle';
  const paused = timer.status === 'paused';

  const [position, setPosition] = useState<PillPosition>(DEFAULT_PILL_POSITION);
  const [size, setSize] = useState({ w: scaled(120), h: scaled(52) });
  const bounds = { width, top: insets.top + EDGE, bottom: height - insets.bottom - EDGE - size.h };
  const restX = position.side === 'left' ? insets.left + EDGE : width - insets.right - EDGE - size.w;
  const restY = pillTop(position, bounds);

  const [xy] = useState(() => new Animated.ValueXY({ x: restX, y: restY }));
  // Shared with the drag handlers, which are made once: whether a drag is on, and the latest
  // layout (kept up to date after each render).
  const gesture = useRef({ dragging: false, live: { restX, restY, bounds, size, insets } });
  useEffect(() => {
    gesture.current.live = { restX, restY, bounds, size, insets };
  });

  useEffect(() => {
    let cancelled = false;
    getSetting(db, SETTINGS.studyPill)
      .then((raw) => {
        if (!cancelled) setPosition(parsePillPosition(raw));
      })
      .catch(() => {}); // keep the default spot
    return () => {
      cancelled = true;
    };
  }, [db]);

  // Glide to where it belongs: after a drag, a turn of the phone, or its width changing.
  useEffect(() => {
    if (gesture.current.dragging) return;
    Animated.spring(xy, { toValue: { x: restX, y: restY }, useNativeDriver: false, bounciness: 4 }).start();
  }, [xy, restX, restY]);

  // The handlers read the refs only during a drag, never while rendering.
  // eslint-disable-next-line react-hooks/refs
  const [pan] = useState(() =>
    PanResponder.create({
      // Taps go to the buttons inside; only a real drag is taken over.
      onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dx) > DRAG_SLOP || Math.abs(g.dy) > DRAG_SLOP,
      onPanResponderGrant: () => {
        gesture.current.dragging = true;
        xy.stopAnimation();
      },
      onPanResponderMove: (_e, g) => {
        const { restX: x0, restY: y0 } = gesture.current.live;
        xy.setValue({ x: x0 + g.dx, y: y0 + g.dy });
      },
      onPanResponderRelease: (_e, g) => {
        const { restX: x0, restY: y0, bounds: b, size: s, insets: inset } = gesture.current.live;
        gesture.current.dragging = false;
        const next = snapPill(x0 + g.dx + s.w / 2, y0 + g.dy, b);
        setPosition(next);
        setSetting(db, SETTINGS.studyPill, JSON.stringify(next)).catch(() => {});
        // Snap even when the spot is unchanged (no re-render to do it).
        const x = next.side === 'left' ? inset.left + EDGE : b.width - inset.right - EDGE - s.w;
        Animated.spring(xy, {
          toValue: { x, y: pillTop(next, b) },
          useNativeDriver: false,
          bounciness: 4,
        }).start();
      },
      onPanResponderTerminate: () => {
        gesture.current.dragging = false;
        const { restX: x, restY: y } = gesture.current.live;
        Animated.spring(xy, { toValue: { x, y }, useNativeDriver: false }).start();
      },
    }),
  );

  const onLayout = (e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout;
    if (Math.abs(w - size.w) > 0.5 || Math.abs(h - size.h) > 0.5) setSize({ w, h });
  };

  const onBreak = timer.phase !== 'focus';
  const accent = timing && !paused && !onBreak ? colors.primary : colors.ink;
  const summary = [
    timing
      ? `${PHASE_LABELS[timer.phase]} ${formatClock(timer.left)} left${paused ? ', paused' : ''}`
      : null,
    playing ? `${sound.title} playing` : null,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <Animated.View
      {...pan.panHandlers}
      onLayout={onLayout}
      testID="study-pill"
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        transform: xy.getTranslateTransform(),
        shadowColor: '#000',
        shadowOpacity: 0.18,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 4 },
        elevation: 6,
      }}
    >
      <View className="flex-row items-center rounded-full border border-line bg-card p-1">
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={`Study timer and sounds: ${summary}`}
        accessibilityHint="Opens the timer and sounds. Drag to move."
        className="h-11 flex-row items-center gap-1.5 rounded-full pl-3 pr-2 active:bg-surface"
      >
        {timing ? (
          <>
            <Icon name={onBreak ? 'cafe-outline' : 'timer-outline'} size={20} color={accent} />
            <Text
              className={`text-base font-bold ${paused ? 'text-muted' : onBreak ? 'text-ink' : 'text-primary'}`}
              style={{ fontVariant: ['tabular-nums'] }}
            >
              {formatClock(timer.left)}
            </Text>
          </>
        ) : null}
        {playing ? <Icon name="musical-notes" size={timing ? 16 : 20} color={colors.primary} /> : null}
      </Pressable>
      {timing ? (
        <Pressable
          onPress={paused ? timer.start : timer.pause}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={paused ? 'Resume timer' : 'Pause timer'}
          className="h-11 w-11 items-center justify-center rounded-full bg-primary-soft active:bg-line"
        >
          <Icon name={paused ? 'play' : 'pause'} size={20} color={colors.primary} />
        </Pressable>
      ) : (
        <Pressable
          onPress={onStopSound}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={`Stop ${sound.title}`}
          className="h-11 w-11 items-center justify-center rounded-full bg-primary-soft active:bg-line"
        >
          <Icon name="stop" size={18} color={colors.primary} />
        </Pressable>
      )}
      </View>
    </Animated.View>
  );
}

// Picking a colour for the pen, highlighter, typed text or a shape's fill: a compact dark panel
// over the bottom of the screen, in the manner of OneNote and drawing apps.
//
// Two views: a grid of ready-made colours (with the presets for what is being coloured on top),
// or a hue ring round a strength-and-brightness square, with HEX, RGB and HSV boxes beside it.
// Under both: how solid the colour is (opacity), the colours used lately, and favourite colours
// (★ adds the one chosen; a long press takes one away). The eyedropper picks a colour off the
// page where the page can (the native page), and lists the colours on the page elsewhere.
//
// The ring, square and sliders follow the finger on the UI thread (Gesture Handler and
// Reanimated), so the markers and the preview move at once; what is coloured hears of it a few
// times a second while the finger moves, and once more when it lifts. The gradients are small
// pictures (assets/images/color), so the panel needs no native code of its own.

import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Image, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { useKeyboardOverlap } from '@/components/notes/editor/use-keyboard-overlap';
import { Tabler } from '@/components/ui/tabler';
import { getSetting, setSetting, SETTINGS } from '@/data/settings';
import { hexToHsv, hexToRgb, hsvToHex, luminance, rgba, rgbToHsv, type Hsv } from '@/lib/color';
import { hslToHex, parseHexColor } from '@/lib/ink';

/** The panel's own colours: dark whatever the app's theme, like a drawing app's. */
export const PANEL = {
  back: '#2c2c2e',
  raised: '#48484a',
  field: '#3a3a3c',
  chosen: '#ebebf0',
  text: '#f2f2f7',
  muted: '#a1a1a6',
  line: '#3d3d40',
  accent: '#64a8ff',
};

const RING = require('../../../assets/images/color/hue-ring.png');
const FADE_WHITE = require('../../../assets/images/color/fade-white.png');
const FADE_BLACK = require('../../../assets/images/color/fade-black.png');
const FADE_IN = require('../../../assets/images/color/fade-in.png');

/** The hue ring's thickness, as a share of its width (as drawn in hue-ring.png). */
const RING_SHARE = 0.1;

/** How often (ms) what is coloured hears of a colour while a finger moves. */
const LIVE_MS = 60;

// --- Colours used lately, and favourites ---------------------------------------------------------

const MAX_RECENT = 12;
const MAX_FAVOURITES = 15;

// Kept between panels, so a colour used is in Recent the next time at once, before the saved
// lists are read again.
let memory: { recent: string[]; favourites: string[]; read: boolean } = { recent: [], favourites: [], read: false };

function readList(saved: string | null): string[] {
  if (!saved) return [];
  try {
    const list = JSON.parse(saved) as unknown;
    if (!Array.isArray(list)) return [];
    return list.map((c) => (typeof c === 'string' ? parseHexColor(c) : null)).filter((c): c is string => !!c);
  } catch {
    // A broken setting just means no colours there.
    return [];
  }
}

/**
 * The colours used lately (newest first, saved as they are used) and the favourites (the colours
 * saved with ★; once called saved colours, under the same setting), kept on the device.
 */
export function useColorMemory() {
  const db = useSQLiteContext();
  const [lists, setLists] = useState(memory);

  useEffect(() => {
    if (memory.read) return;
    let live = true;
    void Promise.all([getSetting(db, SETTINGS.inkRecentColors), getSetting(db, SETTINGS.inkColors)])
      .then(([recent, favourites]) => {
        memory = { recent: readList(recent), favourites: readList(favourites), read: true };
        if (live) setLists(memory);
      })
      .catch(() => {
        // Colours used and saved are a nicety: if they can't be read, there just aren't any.
      });
    return () => {
      live = false;
    };
  }, [db]);

  const save = useCallback(
    (next: typeof memory) => {
      memory = next;
      setLists(next);
    },
    [],
  );

  /** A colour was used: it goes first in Recent. */
  const used = useCallback(
    (color: string) => {
      const next = [color, ...memory.recent.filter((c) => c !== color)].slice(0, MAX_RECENT);
      save({ ...memory, recent: next });
      setSetting(db, SETTINGS.inkRecentColors, JSON.stringify(next)).catch(() => {});
    },
    [db, save],
  );

  /** ★: adds a colour to the favourites, or takes it away if it is one. */
  const toggleFavourite = useCallback(
    (color: string) => {
      const has = memory.favourites.includes(color);
      const next = has ? memory.favourites.filter((c) => c !== color) : [color, ...memory.favourites].slice(0, MAX_FAVOURITES);
      save({ ...memory, favourites: next });
      setSetting(db, SETTINGS.inkColors, JSON.stringify(next)).catch(() => {});
    },
    [db, save],
  );

  return { recent: lists.recent, favourites: lists.favourites, used, toggleFavourite };
}

/** `fn` at most every `ms` while it is called often, its last call always made; at once with `now`. */
function useThrottled<T>(fn: (value: T) => void, ms: number) {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  const state = useRef<{ last: number; timer: ReturnType<typeof setTimeout> | null; value: T | null }>({ last: 0, timer: null, value: null });
  useEffect(
    () => () => {
      const s = state.current;
      if (s.timer) clearTimeout(s.timer);
    },
    [],
  );
  return useCallback(
    (value: T, now = false) => {
      const s = state.current;
      s.value = value;
      const run = () => {
        s.timer = null;
        s.last = Date.now();
        latest.current(s.value as T);
      };
      if (now) {
        if (s.timer) clearTimeout(s.timer);
        run();
        return;
      }
      if (s.timer) return;
      const wait = ms - (Date.now() - s.last);
      if (wait <= 0) run();
      else s.timer = setTimeout(run, wait);
    },
    [ms],
  );
}

// --- Small parts ---------------------------------------------------------------------------------

/** The ring of every hue the colour button wears, `size` across. */
export function HueRing({ size }: { size: number }) {
  return (
    <Image source={RING} resizeMode="stretch" style={{ position: 'absolute', left: 0, top: 0, width: size, height: size }} />
  );
}

/** A chequered background, as see-through colour is shown on. */
function Checks({ rows = 3, columns = 40 }: { rows?: number; columns?: number }) {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
      {Array.from({ length: rows }, (_, r) => (
        <View key={r} style={{ flex: 1, flexDirection: 'row' }}>
          {Array.from({ length: columns }, (_, c) => (
            <View key={c} style={{ flex: 1, backgroundColor: (r + c) % 2 === 0 ? '#8e8e93' : '#d1d1d6' }} />
          ))}
        </View>
      ))}
    </View>
  );
}

/** A round button with an icon, for the panel's header. */
function RoundButton({
  icon,
  label,
  selected = false,
  onPress,
}: {
  icon: 'color-picker' | 'droplet-off';
  label: string;
  selected?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      className="h-10 w-10 items-center justify-center rounded-full"
      style={{ backgroundColor: selected ? PANEL.chosen : PANEL.raised }}
    >
      <Tabler name={icon} size={21} color={selected ? PANEL.back : PANEL.text} />
    </Pressable>
  );
}

/** A colour to pick: a circle, with a ring round it when it is the one chosen. */
function Dot({
  color,
  name,
  selected,
  size = 30,
  onPress,
  onLongPress,
  hint,
}: {
  color: string;
  name: string;
  selected: boolean;
  size?: number;
  onPress: () => void;
  onLongPress?: () => void;
  hint?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="radio"
      accessibilityLabel={name}
      accessibilityHint={hint}
      accessibilityState={{ checked: selected }}
      accessibilityActions={onLongPress ? [{ name: 'longpress', label: hint }] : undefined}
      onAccessibilityAction={onLongPress ? (e) => e.nativeEvent.actionName === 'longpress' && onLongPress() : undefined}
      style={{ width: size + 8, height: size + 8, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
    >
      <View
        style={{
          width: size + 6,
          height: size + 6,
          borderRadius: (size + 6) / 2,
          borderWidth: 2,
          borderColor: selected ? PANEL.chosen : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, borderWidth: 1, borderColor: PANEL.line }} />
      </View>
    </Pressable>
  );
}

// --- The grid of colours -------------------------------------------------------------------------

/** Each column's hue, from cyan round to green, as drawing apps lay them out. */
const GRID_HUES = [195, 218, 250, 280, 330, 4, 20, 34, 44, 56, 66, 100];
/** Each row's lightness, dark to light (the greys have their own row above). */
const GRID_LIGHTS = [16, 24, 32, 41, 50, 59, 68, 77, 86, 93];
const GRID_COLUMNS = GRID_HUES.length;

/** The grid's colours, row by row: greys from white to black, then the hues from dark to light. */
export const GRID_COLORS: string[][] = [
  Array.from({ length: GRID_COLUMNS }, (_, i) => hslToHex(0, 0, Math.round(100 - (100 * i) / (GRID_COLUMNS - 1)))),
  ...GRID_LIGHTS.map((l) => GRID_HUES.map((h) => hslToHex(h, l > 85 ? 80 : 95, l))),
];

function ColorGrid({ color, onPick }: { color: string; onPick: (color: string) => void }) {
  return (
    <View className="overflow-hidden rounded-xl" accessibilityRole="radiogroup" accessibilityLabel="Colours">
      {GRID_COLORS.map((row, r) => (
        <View key={r} className="flex-row">
          {row.map((c) => {
            const selected = c === color;
            return (
              <Pressable
                key={c}
                onPress={() => onPick(c)}
                accessibilityRole="radio"
                accessibilityLabel={`Colour ${c}`}
                accessibilityState={{ checked: selected }}
                style={{
                  flex: 1,
                  height: 22,
                  backgroundColor: c,
                  borderWidth: selected ? 2 : 0,
                  borderColor: selected ? (luminance(c) > 0.6 ? '#000000' : '#ffffff') : undefined,
                  borderRadius: selected ? 3 : 0,
                }}
              />
            );
          })}
        </View>
      ))}
    </View>
  );
}

// --- The wheel: a hue ring round a strength-and-brightness square ---------------------------------

/** The square inside a ring `size` wide: its side, and how far in from the ring's edge it starts. */
function squareIn(size: number) {
  const inner = size / 2 - size * RING_SHARE;
  const side = Math.floor((inner - 6) * Math.SQRT2);
  return { side, at: (size - side) / 2, inner };
}

/**
 * The hue ring and the square inside it. A touch on the ring turns the hue; in the square (or
 * just round it) it sets strength (left to right) and brightness (bottom to top). `onChange` gets
 * every move (`done` when the finger lifts).
 */
function Wheel({ size, hsv, onChange }: { size: number; hsv: Hsv; onChange: (hsv: Hsv, done: boolean) => void }) {
  const { side, at, inner } = squareIn(size);
  const thick = size * RING_SHARE;
  const h = useSharedValue(hsv.h);
  const s = useSharedValue(hsv.s);
  const v = useSharedValue(hsv.v);
  // 0: nothing; 1: the ring; 2: the square.
  const target = useSharedValue(0);

  // A colour chosen elsewhere (the grid, a box, a recent one) moves the markers, unless a finger is moving them.
  useEffect(() => {
    if (target.get() !== 0) return;
    h.set(hsv.h);
    s.set(hsv.s);
    v.set(hsv.v);
  }, [hsv, h, s, v, target]);

  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  const tell = useCallback((nh: number, ns: number, nv: number, done: boolean) => latest.current({ h: nh, s: ns, v: nv }, done), []);

  const follow = (x: number, y: number, begin: boolean) => {
    'worklet';
    const dx = x - size / 2;
    const dy = y - size / 2;
    if (begin) {
      const d = Math.sqrt(dx * dx + dy * dy);
      target.set(d >= inner - 4 ? 1 : 2);
    }
    if (target.get() === 1) {
      h.set(((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360);
    } else {
      s.set(Math.min(1, Math.max(0, (x - at) / side)));
      v.set(Math.min(1, Math.max(0, 1 - (y - at) / side)));
    }
  };

  const pan = usePanGesture({
    minDistance: 0,
    onBegin: (e) => {
      'worklet';
      follow(e.x, e.y, true);
      scheduleOnRN(tell, h.get(), s.get(), v.get(), false);
    },
    onUpdate: (e) => {
      'worklet';
      follow(e.x, e.y, false);
      scheduleOnRN(tell, h.get(), s.get(), v.get(), false);
    },
    onFinalize: () => {
      'worklet';
      target.set(0);
      scheduleOnRN(tell, h.get(), s.get(), v.get(), true);
    },
  });

  const along = size / 2 - thick / 2;
  const ringMarker = thick + 8;
  const ringMarkerStyle = useAnimatedStyle(() => {
    const a = (h.get() * Math.PI) / 180;
    return {
      left: size / 2 + along * Math.sin(a) - ringMarker / 2,
      top: size / 2 - along * Math.cos(a) - ringMarker / 2,
      backgroundColor: hsvToHex(h.get(), 1, 1),
    };
  });
  const hueStyle = useAnimatedStyle(() => ({ backgroundColor: hsvToHex(h.get(), 1, 1) }));
  const dot = 20;
  const squareMarkerStyle = useAnimatedStyle(() => ({
    left: at + s.get() * side - dot / 2,
    top: at + (1 - v.get()) * side - dot / 2,
    backgroundColor: hsvToHex(h.get(), s.get(), v.get()),
  }));

  const step = (dh: number, ds: number, dv: number) =>
    onChange(
      {
        h: (hsv.h + dh + 360) % 360,
        s: Math.min(1, Math.max(0, hsv.s + ds)),
        v: Math.min(1, Math.max(0, hsv.v + dv)),
      },
      true,
    );

  return (
    <GestureDetector gesture={pan}>
      <View style={{ width: size, height: size }} collapsable={false}>
        <HueRing size={size} />
        <Animated.View
          pointerEvents="none"
          style={[{ position: 'absolute', left: at, top: at, width: side, height: side, borderRadius: 6, overflow: 'hidden' }, hueStyle]}
        >
          <Image source={FADE_WHITE} resizeMode="stretch" style={{ position: 'absolute', width: side, height: side }} />
          <Image source={FADE_BLACK} resizeMode="stretch" style={{ position: 'absolute', width: side, height: side }} />
        </Animated.View>
        {/* For screen readers: the ring and the square, each with steps. */}
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Hue ring"
          accessibilityValue={{ min: 0, max: 360, now: Math.round(hsv.h), text: `${Math.round(hsv.h)} degrees` }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 10 : -10, 0, 0)}
          pointerEvents="none"
          style={{ position: 'absolute', left: 0, top: 0, width: size, height: thick }}
        />
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="Strength and brightness"
          accessibilityValue={{ text: `strength ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%` }}
          accessibilityActions={[
            { name: 'increment', label: 'Brighter' },
            { name: 'decrement', label: 'Darker' },
            { name: 'stronger', label: 'Stronger colour' },
            { name: 'weaker', label: 'Weaker colour' },
          ]}
          onAccessibilityAction={(e) => {
            const name = e.nativeEvent.actionName;
            if (name === 'increment' || name === 'decrement') step(0, 0, name === 'increment' ? 0.05 : -0.05);
            else step(0, name === 'stronger' ? 0.05 : -0.05, 0);
          }}
          pointerEvents="none"
          style={{ position: 'absolute', left: at, top: at, width: side, height: side }}
        />
        <Animated.View
          pointerEvents="none"
          style={[
            { position: 'absolute', width: ringMarker, height: ringMarker, borderRadius: ringMarker / 2, borderWidth: 3, borderColor: '#ffffff', elevation: 3 },
            ringMarkerStyle,
          ]}
        />
        <Animated.View
          pointerEvents="none"
          style={[
            { position: 'absolute', width: dot, height: dot, borderRadius: dot / 2, borderWidth: 2.5, borderColor: '#ffffff', elevation: 3 },
            squareMarkerStyle,
          ]}
        />
      </View>
    </GestureDetector>
  );
}

// --- A slider ------------------------------------------------------------------------------------

const THUMB = 24;

/**
 * A bar to drag along, `value` 0 to 1: the finger sets it where it touches and as it moves, on
 * the UI thread; `onChange` gets each move (`done` when the finger lifts). `track` draws the bar.
 * Screen readers step it by `step`.
 */
export function Slider({
  label,
  value,
  onChange,
  track,
  thumbColor = '#ffffff',
  step = 0.05,
  valueText,
}: {
  label: string;
  value: number;
  onChange: (value: number, done: boolean) => void;
  track: ReactNode;
  thumbColor?: string;
  step?: number;
  valueText?: string;
}) {
  const [width, setWidth] = useState(0);
  const at = useSharedValue(value);
  const moving = useSharedValue(false);
  const room = useSharedValue(0);

  useEffect(() => {
    if (!moving.get()) at.set(value);
  }, [value, at, moving]);

  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  const tell = useCallback((next: number, done: boolean) => latest.current(next, done), []);

  const follow = (x: number) => {
    'worklet';
    const w = room.get();
    if (w <= 0) return;
    at.set(Math.min(1, Math.max(0, (x - THUMB / 2) / Math.max(1, w - THUMB))));
  };
  const pan = usePanGesture({
    minDistance: 0,
    onBegin: (e) => {
      'worklet';
      moving.set(true);
      follow(e.x);
      scheduleOnRN(tell, at.get(), false);
    },
    onUpdate: (e) => {
      'worklet';
      follow(e.x);
      scheduleOnRN(tell, at.get(), false);
    },
    onFinalize: () => {
      'worklet';
      moving.set(false);
      scheduleOnRN(tell, at.get(), true);
    },
  });
  const thumbStyle = useAnimatedStyle(() => ({ left: at.get() * Math.max(0, room.get() - THUMB) }));

  // Its own gesture root, so it works outside the panel too (the corners bubble sits on the page,
  // and the app has no root of its own). Inside another root this one turns itself off.
  return (
    <GestureHandlerRootView style={{ alignSelf: 'stretch' }}>
      <GestureDetector gesture={pan}>
        <View
          onLayout={(e) => {
            setWidth(e.nativeEvent.layout.width);
            room.set(e.nativeEvent.layout.width);
          }}
          collapsable={false}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={label}
          accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100), text: valueText }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) =>
            onChange(Math.min(1, Math.max(0, value + (e.nativeEvent.actionName === 'increment' ? step : -step))), true)
          }
          className="h-9 justify-center"
        >
          <View pointerEvents="none" className="h-6 overflow-hidden rounded-full" style={{ marginHorizontal: 2 }}>
            {width > 0 ? track : null}
          </View>
          <Animated.View
            pointerEvents="none"
            style={[
              {
                position: 'absolute',
                width: THUMB,
                height: THUMB,
                borderRadius: THUMB / 2,
                borderWidth: 3,
                borderColor: '#ffffff',
                backgroundColor: thumbColor,
                elevation: 4,
                shadowColor: '#000',
                shadowOpacity: 0.35,
                shadowRadius: 3,
                shadowOffset: { width: 0, height: 1 },
              },
              thumbStyle,
            ]}
          />
        </View>
      </GestureDetector>
    </GestureHandlerRootView>
  );
}

/** The opacity bar's track: the colour from see-through to solid over a chequered background. */
function OpacityTrack({ color }: { color: string }) {
  return (
    <View style={{ flex: 1 }}>
      <Checks />
      <Image source={FADE_IN} resizeMode="stretch" style={{ position: 'absolute', width: '100%', height: '100%', tintColor: color || '#888888' }} />
    </View>
  );
}

// --- HEX, RGB and HSV boxes ----------------------------------------------------------------------

type Mode = 'hex' | 'rgb' | 'hsv';

/** A number to type, `max` at most; shown from the colour except while it is being typed. */
function NumberBox({ label, name, value, max, onChange }: { label: string; name: string; value: number; max: number; onChange: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <View className="flex-row items-center gap-2">
      <Text className="w-4 text-xs font-bold" style={{ color: PANEL.muted }}>
        {label}
      </Text>
      <TextInput
        value={draft ?? String(Math.round(value))}
        onChangeText={(text) => {
          const digits = text.replace(/[^0-9]/g, '').slice(0, 3);
          setDraft(digits);
          if (digits !== '') onChange(Math.min(max, parseInt(digits, 10)));
        }}
        onBlur={() => setDraft(null)}
        onSubmitEditing={() => setDraft(null)}
        keyboardType="number-pad"
        maxLength={3}
        selectTextOnFocus
        accessibilityLabel={name}
        className="h-8 flex-1 rounded-lg px-2 text-center text-sm"
        style={{ backgroundColor: PANEL.field, color: PANEL.text, paddingVertical: 0 }}
      />
    </View>
  );
}

/** The colour as numbers to read and type: HEX, RGB (0–255) or HSV (hue in degrees, strength and brightness in %). */
function ValueBoxes({ hsv, hex, onHsv, onHex }: { hsv: Hsv; hex: string; onHsv: (hsv: Hsv) => void; onHex: (hex: string) => void }) {
  const [mode, setMode] = useState<Mode>(lastMode);
  const [draft, setDraft] = useState<string | null>(null);
  const rgb = hexToRgb(hex) ?? { r: 0, g: 0, b: 0 };
  const setRgb = (part: Partial<typeof rgb>) => {
    const next = { ...rgb, ...part };
    onHsv(rgbToHsv(next.r, next.g, next.b, hsv.h));
  };

  return (
    <View className="flex-1 gap-2">
      <View className="flex-row rounded-lg p-0.5" style={{ backgroundColor: PANEL.field }} accessibilityRole="tablist">
        {(['hex', 'rgb', 'hsv'] as const).map((m) => {
          const selected = mode === m;
          return (
            <Pressable
              key={m}
              onPress={() => {
                lastMode = m;
                setMode(m);
              }}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              accessibilityLabel={m.toUpperCase()}
              className="h-7 flex-1 items-center justify-center rounded-md"
              style={selected ? { backgroundColor: PANEL.raised } : undefined}
            >
              <Text className="text-xs font-bold" style={{ color: selected ? PANEL.text : PANEL.muted }}>
                {m.toUpperCase()}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {mode === 'hex' ? (
        <View className="gap-1">
          <TextInput
            value={draft ?? hex.toUpperCase()}
            onChangeText={(text) => {
              const t = text.replace(/[^0-9a-fA-F#]/g, '').slice(0, 7);
              setDraft(t);
              // Six digits make a colour at once; three wait for the box to be left.
              const six = /^#?[0-9a-fA-F]{6}$/.test(t) ? parseHexColor(t) : null;
              if (six) onHex(six);
            }}
            onBlur={() => {
              const parsed = draft ? parseHexColor(draft) : null;
              if (parsed) onHex(parsed);
              setDraft(null);
            }}
            onSubmitEditing={() => {
              const parsed = draft ? parseHexColor(draft) : null;
              if (parsed) onHex(parsed);
              setDraft(null);
            }}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={7}
            selectTextOnFocus
            accessibilityLabel="Hex colour"
            className="h-9 rounded-lg px-2 text-center text-base font-semibold"
            style={{ backgroundColor: PANEL.field, color: PANEL.text, paddingVertical: 0, letterSpacing: 1 }}
          />
          <Text className="text-center text-xs" style={{ color: PANEL.muted }}>
            Type 6 digits, e.g. 1F6FE5
          </Text>
        </View>
      ) : mode === 'rgb' ? (
        <View className="gap-1.5">
          <NumberBox label="R" name="Red, 0 to 255" value={rgb.r} max={255} onChange={(r) => setRgb({ r })} />
          <NumberBox label="G" name="Green, 0 to 255" value={rgb.g} max={255} onChange={(g) => setRgb({ g })} />
          <NumberBox label="B" name="Blue, 0 to 255" value={rgb.b} max={255} onChange={(b) => setRgb({ b })} />
        </View>
      ) : (
        <View className="gap-1.5">
          <NumberBox label="H" name="Hue, 0 to 360 degrees" value={hsv.h} max={360} onChange={(h) => onHsv({ ...hsv, h: h % 360 })} />
          <NumberBox label="S" name="Strength, 0 to 100%" value={hsv.s * 100} max={100} onChange={(s) => onHsv({ ...hsv, s: s / 100 })} />
          <NumberBox label="V" name="Brightness, 0 to 100%" value={hsv.v * 100} max={100} onChange={(v) => onHsv({ ...hsv, v: v / 100 })} />
        </View>
      )}
    </View>
  );
}

// The view and the number boxes last shown: the panel opens as it was left.
let lastView: 'grid' | 'wheel' = 'grid';
let lastMode: Mode = 'hex';

// --- The panel -----------------------------------------------------------------------------------

export type NamedColor = { color: string; name: string };

type PanelProps = {
  /** What is being coloured, e.g. "Pen colour", for screen readers. */
  label: string;
  /** The colour now ('' when a selection has more than one, or for no fill). */
  color: string;
  presets: NamedColor[];
  /**
   * The colours already on the page, for the eyedropper where the page can't be picked from.
   * Without them or `onEyedropper` there is no eyedropper.
   */
  pageColors?: string[];
  /** How solid lines are (0–1); with `onOpacity`, the opacity bar shows. */
  opacity?: number;
  onOpacity?: (opacity: number) => void;
  onPick: (color: string) => void;
  /** Picks a colour off the page itself (the panel closes meanwhile); without it the eyedropper lists the page's colours. */
  onEyedropper?: () => void;
  /** Offers no colour at all, e.g. "No fill": it picks ''. */
  noneLabel?: string;
};

/**
 * The colour panel, over the bottom of the screen, above the pens' tray. Picking a colour calls
 * `onPick` straight away (while a finger drags, a few times a second); the panel stays open until
 * it is closed (a tap outside it). The colour it closes on goes into Recent.
 */
export function ColorPanel({ visible, onClose, ...props }: PanelProps & { visible: boolean; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { ref: keyboardRef, onLayout: onKeyboardLayout, overlap: keyboardOverlap } = useKeyboardOverlap();
  const trayRoom = Math.max(insets.bottom, 12) + 84;
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <View
          ref={keyboardRef}
          onLayout={onKeyboardLayout}
          collapsable={false}
          className="flex-1 justify-end"
          // Above the tray, which stays in sight; above the keyboard while a box is typed in.
          style={{ paddingBottom: keyboardOverlap > 0 ? keyboardOverlap + 8 : trayRoom }}
        >
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close colours"
            style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
          />
          {visible ? <Panel {...props} /> : null}
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

function Panel({ label, color, presets, pageColors, opacity, onOpacity, onPick, onEyedropper, noneLabel }: PanelProps) {
  const memo = useColorMemory();
  const [view, setView] = useState<'grid' | 'wheel' | 'page'>(lastView);
  const [width, setWidth] = useState(0);
  // The colour as hue, strength and brightness, so a grey keeps the hue it was picked with.
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(color || '#1f6fe5'));
  const [shown, setShown] = useState(color);
  // The colours told to what is coloured lately: they come back as `color` a moment later, while
  // the finger has moved on, and mustn't pull the panel back.
  const [told, setTold] = useState<string[]>([]);
  // What the panel opened on, to go back to and to tell whether anything was picked.
  const [before] = useState(color);
  const [beforeOpacity] = useState(opacity ?? 1);
  if (color !== shown) {
    setShown(color);
    if (color && !told.includes(color) && hsvToHex(hsv.h, hsv.s, hsv.v) !== color) setHsv(hexToHsv(color, hsv));
  }
  // The colour as shown now: it follows the finger at once, ahead of `color`.
  const hex = color || told.length > 0 ? hsvToHex(hsv.h, hsv.s, hsv.v) : '';
  const alpha = opacity ?? 1;
  const percent = Math.round(alpha * 100);

  // The colour it closes on is a colour used.
  const closing = useRef({ color, used: memo.used });
  useEffect(() => {
    closing.current = { color, used: memo.used };
  });
  useEffect(
    () => () => {
      const { color: last, used } = closing.current;
      if (last && last !== before) used(last);
    },
    [before],
  );

  const livePick = useThrottled((next: string) => {
    setTold((list) => [next, ...list.filter((c) => c !== next)].slice(0, 12));
    onPick(next);
  }, LIVE_MS);
  const liveOpacity = useThrottled((o: number) => onOpacity?.(o), LIVE_MS);

  /** A colour from anywhere in the panel: shown at once, told at once (or a few times a second while dragged). */
  function pickHsv(next: Hsv, done = true) {
    setHsv(next);
    livePick(hsvToHex(next.h, next.s, next.v), done);
  }
  /** No colour (no fill): the panel shows none until a colour is picked again. */
  function pickNone() {
    setTold([]);
    onPick('');
  }
  function pickHex(next: string) {
    pickHsv(hexToHsv(next, hsv));
  }

  const wheel = Math.max(150, Math.min(216, (width || 340) - 140));

  return (
    <View
      accessibilityLabel={label}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width - 32)}
      className="gap-3 self-center p-4"
      style={{
        width: '94%',
        maxWidth: 420,
        borderRadius: 22,
        backgroundColor: PANEL.back,
        shadowColor: '#000',
        shadowOpacity: 0.35,
        shadowRadius: 18,
        shadowOffset: { width: 0, height: 6 },
        elevation: 12,
      }}
    >
      {/* Eyedropper (and no colour), Grid / Wheel, then the colour before and now. */}
      <View className="flex-row items-center gap-2">
        {onEyedropper || pageColors ? (
          <RoundButton
            icon="color-picker"
            label={onEyedropper ? 'Pick a colour from the page' : 'Colours already on this page'}
            selected={view === 'page'}
            onPress={() => (onEyedropper ? onEyedropper() : setView(view === 'page' ? lastView : 'page'))}
          />
        ) : null}
        {noneLabel ? <RoundButton icon="droplet-off" label={noneLabel} selected={!hex} onPress={pickNone} /> : null}
        <View className="flex-1 flex-row justify-center rounded-full p-0.5" style={{ backgroundColor: PANEL.field }} accessibilityRole="tablist">
          {(['grid', 'wheel'] as const).map((v) => {
            const selected = view === v;
            return (
              <Pressable
                key={v}
                onPress={() => {
                  lastView = v;
                  setView(v);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                className="h-9 flex-1 items-center justify-center rounded-full"
                style={selected ? { backgroundColor: PANEL.chosen } : undefined}
              >
                <Text className="text-sm font-semibold" style={{ color: selected ? '#1c1c1e' : PANEL.text }}>
                  {v === 'grid' ? 'Grid' : 'Wheel'}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Preview
          before={before}
          beforeOpacity={beforeOpacity}
          color={hex}
          alpha={alpha}
          hasOpacity={!!onOpacity}
          onBack={() => {
            if (before) pickHex(before);
            else pickNone();
            if (onOpacity && beforeOpacity !== alpha) onOpacity(beforeOpacity);
          }}
        />
      </View>

      {view === 'grid' ? (
        <View className="gap-2">
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <View className="flex-row" accessibilityRole="radiogroup">
              {presets.map((c) => (
                <Dot key={c.color} color={c.color} name={c.name} selected={c.color === hex} size={26} onPress={() => pickHex(c.color)} />
              ))}
            </View>
          </ScrollView>
          <ColorGrid color={hex} onPick={pickHex} />
        </View>
      ) : view === 'wheel' ? (
        <View className="flex-row items-center gap-3">
          <Wheel size={wheel} hsv={hsv} onChange={pickHsv} />
          <ValueBoxes hsv={hsv} hex={hsvToHex(hsv.h, hsv.s, hsv.v)} onHsv={(next) => pickHsv(next)} onHex={pickHex} />
        </View>
      ) : (
        <View className="gap-2">
          <Text className="text-sm" style={{ color: PANEL.muted }}>
            {pageColors && pageColors.length > 0 ? 'Colours already on this page:' : 'Nothing on this page has a colour to pick yet.'}
          </Text>
          <View className="flex-row flex-wrap" accessibilityRole="radiogroup">
            {(pageColors ?? []).map((c) => (
              <Dot key={c} color={c} name={`Colour from the page ${c}`} selected={c === hex} onPress={() => pickHex(c)} />
            ))}
          </View>
        </View>
      )}

      {onOpacity ? (
        <View className="flex-row items-center gap-3">
          <Text className="w-14 text-xs font-semibold" style={{ color: PANEL.muted }}>
            Opacity
          </Text>
          <View className="flex-1">
            <Slider
              label={`Opacity ${percent}%`}
              value={alpha}
              valueText={`${percent}%`}
              onChange={(v, done) => liveOpacity(Math.max(0.1, Math.round(v * 100) / 100), done)}
              track={<OpacityTrack color={hex} />}
            />
          </View>
          <Text className="w-10 text-right text-xs font-semibold" style={{ color: PANEL.text }}>
            {percent}%
          </Text>
        </View>
      ) : null}

      <View className="h-px" style={{ backgroundColor: PANEL.line }} />

      <MemoryRow title="Recent" empty="Colours you use show here.">
        {memo.recent.map((c) => (
          <Dot key={c} color={c} name={`Recent colour ${c}`} selected={c === hex} onPress={() => pickHex(c)} />
        ))}
      </MemoryRow>
      <MemoryRow title="Favourites">
        {memo.favourites.map((c) => (
          <Dot
            key={c}
            color={c}
            name={`Favourite colour ${c}`}
            selected={c === hex}
            onPress={() => pickHex(c)}
            onLongPress={() => memo.toggleFavourite(c)}
            hint="Long press to take it out of your favourites"
          />
        ))}
        {hex && !memo.favourites.includes(hex) ? (
          <Pressable
            onPress={() => memo.toggleFavourite(hex)}
            accessibilityRole="button"
            accessibilityLabel="Add to favourites"
            style={{ width: 38, height: 38, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
          >
            <View className="items-center justify-center rounded-full" style={{ width: 30, height: 30, backgroundColor: PANEL.raised }}>
              <Tabler name="star" size={19} color={PANEL.text} />
            </View>
          </Pressable>
        ) : null}
      </MemoryRow>
    </View>
  );
}

/** A row of colours with its name, scrolling sideways. */
function MemoryRow({ title, empty, children }: { title: string; empty?: string; children: ReactNode }) {
  const list = Array.isArray(children) ? children.flat().filter(Boolean) : children ? [children] : [];
  return (
    <View className="flex-row items-center">
      <Text className="w-20 text-xs font-semibold" style={{ color: PANEL.muted }}>
        {title}
      </Text>
      {list.length === 0 && empty ? (
        <Text className="flex-1 text-xs" style={{ color: PANEL.muted }}>
          {empty}
        </Text>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
          <View className="flex-row items-center" accessibilityRole="radiogroup" accessibilityLabel={title}>
            {children}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

/** The colour before the panel opened (tap it to go back) beside the colour now, see-through over checks. */
function Preview({
  before,
  beforeOpacity,
  color,
  alpha,
  hasOpacity,
  onBack,
}: {
  before: string;
  beforeOpacity: number;
  color: string;
  alpha: number;
  hasOpacity: boolean;
  onBack: () => void;
}) {
  return (
    <Pressable
      onPress={onBack}
      accessibilityRole="button"
      accessibilityLabel={`Chosen colour ${color || 'none'}${hasOpacity && color ? `, ${Math.round(alpha * 100)}% solid` : ''}`}
      accessibilityHint={`Before: ${before || 'none'}. Tap to go back to it.`}
      className="flex-row overflow-hidden rounded-xl"
      style={{ width: 64, height: 36, borderWidth: 1, borderColor: PANEL.line }}
    >
      <View style={{ flex: 1 }}>
        <Checks rows={4} columns={4} />
        <View style={{ flex: 1, backgroundColor: before ? rgba(before, hasOpacity ? beforeOpacity : 1) : 'transparent' }} />
      </View>
      <View style={{ flex: 1 }}>
        <Checks rows={4} columns={4} />
        <View style={{ flex: 1, backgroundColor: color ? rgba(color, hasOpacity ? alpha : 1) : 'transparent' }} />
      </View>
    </Pressable>
  );
}

// Picking a colour for the pen, highlighter or typed text: a dark panel over the bottom of the
// screen, as drawing apps have. A grid of ready-made colours or a colour ring, how solid the line
// is (pens and highlighter), the colours already on the page, and a row of saved colours with +
// to save the one chosen (kept on the device).

import { Tabler } from '@/components/ui/tabler';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, Text, View, type GestureResponderEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { getSetting, setSetting, SETTINGS } from '@/data/settings';
import { hexToHsl, hslToHex, parseHexColor } from '@/lib/ink';

/** How many saved colours are remembered. */
const MAX_SAVED = 15;

const WEB_NO_TOUCH_SCROLL = (Platform.OS === 'web' ? { touchAction: 'none', userSelect: 'none' } : {}) as object;

/** The panel's own colours: dark whatever the app's theme, like a drawing app's. */
export const PANEL = {
  back: '#2c2c2e',
  raised: '#48484a',
  chosen: '#ebebf0',
  text: '#f2f2f7',
  muted: '#a1a1a6',
  line: '#3d3d40',
};

/** The colours saved with +, newest first, and a way to save one. */
export function useRecentColors() {
  const db = useSQLiteContext();
  const [recent, setRecent] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    void getSetting(db, SETTINGS.inkColors).then((saved) => {
      if (!live || !saved) return;
      try {
        const list = JSON.parse(saved) as unknown;
        if (Array.isArray(list)) {
          setRecent(list.map((c) => (typeof c === 'string' ? parseHexColor(c) : null)).filter((c): c is string => !!c));
        }
      } catch {
        // A broken setting just means no saved colours.
      }
    }).catch(() => {
      // Saved colours are a nicety: if they can't be read, there just aren't any.
    });
    return () => {
      live = false;
    };
  }, [db]);

  const add = useCallback(
    (color: string) => {
      setRecent((list) => {
        const next = [color, ...list.filter((c) => c !== color)].slice(0, MAX_SAVED);
        setSetting(db, SETTINGS.inkColors, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [db],
  );

  return { recent, add };
}

// --- The grid of colours ------------------------------------------------------------------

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
    <View className="overflow-hidden rounded-2xl" accessibilityRole="radiogroup" accessibilityLabel="Colours">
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
                  aspectRatio: 1,
                  backgroundColor: c,
                  borderWidth: selected ? 2.5 : 0,
                  borderColor: selected ? (hexToHsl(c).l > 60 ? '#000000' : '#ffffff') : undefined,
                  borderRadius: selected ? 4 : 0,
                }}
              />
            );
          })}
        </View>
      ))}
    </View>
  );
}

// --- The colour ring ----------------------------------------------------------------------

/** How many dots the big ring is drawn with. */
const RING_DOTS = 72;

/** Dots of every hue in a circle, `size` across: the ring the colour button and the Ring view show. */
export function HueRing({ size, thickness }: { size: number; thickness: number }) {
  const radius = (size - thickness) / 2;
  const dots = size > 60 ? RING_DOTS : 36;
  // Each dot overlaps the next, so the ring looks unbroken.
  const dot = Math.max(thickness, (2 * Math.PI * radius) / dots + 1.5);
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width: size, height: size }}>
      {Array.from({ length: dots }, (_, i) => {
        const angle = (i / dots) * 2 * Math.PI;
        return (
          <View
            key={i}
            style={{
              position: 'absolute',
              width: dot,
              height: thickness,
              borderRadius: thickness / 2,
              left: size / 2 + radius * Math.sin(angle) - dot / 2,
              top: size / 2 - radius * Math.cos(angle) - thickness / 2,
              transform: [{ rotate: `${(i / dots) * 360}deg` }],
              backgroundColor: hslToHex((i / dots) * 360, 90, 55),
            }}
          />
        );
      })}
    </View>
  );
}

/** A chequered background, as see-through colour is shown on. */
function Checks({ rows = 3, columns = 48 }: { rows?: number; columns?: number }) {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
      {Array.from({ length: rows }, (_, r) => (
        <View key={r} style={{ flex: 1, flexDirection: 'row' }}>
          {Array.from({ length: columns }, (_, c) => (
            <View key={c} style={{ flex: 1, backgroundColor: (r + c) % 2 === 0 ? '#9a9a9e' : '#e5e5ea' }} />
          ))}
        </View>
      ))}
    </View>
  );
}

/** "#rrggbb" with an opacity from 0 to 1, as "rgba(…)". */
function withAlpha(hex: string, alpha: number): string {
  if (!parseHexColor(hex)) return 'transparent';
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** How many blocks of colour a bar is drawn with. */
const BAR_STEPS = 28;
const THUMB = 26;

/** A bar to drag along: `colorAt` gives the colour at a value from 0 to `max`. */
function Bar({
  label,
  value,
  max,
  colorAt,
  onChange,
  checkered = false,
}: {
  label: string;
  value: number;
  max: number;
  colorAt: (value: number) => string;
  onChange: (value: number) => void;
  /** See-through values: a chequered background shows through. */
  checkered?: boolean;
}) {
  const [width, setWidth] = useState(0);
  const choose = (e: GestureResponderEvent) => {
    if (width <= 0) return;
    onChange(Math.round(Math.min(1, Math.max(0, e.nativeEvent.locationX / width)) * max));
  };
  const step = (by: number) => onChange(Math.min(max, Math.max(0, value + by)));

  return (
    <View
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={choose}
      onResponderMove={choose}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max, now: value }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? max / 20 : -max / 20)}
      className="h-10 justify-center"
      style={WEB_NO_TOUCH_SCROLL}
    >
      <View pointerEvents="none" className="h-8 flex-row overflow-hidden rounded-full">
        {checkered ? <Checks /> : null}
        {Array.from({ length: BAR_STEPS }, (_, i) => (
          <View key={i} style={{ flex: 1, backgroundColor: colorAt(((i + 0.5) / BAR_STEPS) * max) }} />
        ))}
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: Math.min(width - THUMB - 3, Math.max(3, (value / max) * width - THUMB / 2)),
          width: THUMB,
          height: THUMB,
          borderRadius: THUMB / 2,
          borderWidth: 3,
          borderColor: '#ffffff',
          backgroundColor: checkered ? '#ffffff' : colorAt(value),
          shadowColor: '#000',
          shadowOpacity: 0.4,
          shadowRadius: 3,
          shadowOffset: { width: 0, height: 1 },
          elevation: 3,
        }}
      />
    </View>
  );
}

const RING_SIZE = 200;
const RING_THICKNESS = 26;

/** The Ring view: a ring of every hue to drag round, and bars for how strong and how light. */
function ColorRing({ color, onPick }: { color: string; onPick: (color: string) => void }) {
  const [hsl, setHsl] = useState(() => hexToHsl(color || '#1f2933'));
  // A colour chosen elsewhere (a saved one, say) moves the ring; one picked here keeps the hue it
  // was picked with (a grey has none).
  const [shown, setShown] = useState(color);
  if (color !== shown) {
    setShown(color);
    if (color && hslToHex(hsl.h, hsl.s, hsl.l) !== color) setHsl(hexToHsl(color));
  }

  function pick(next: { h: number; s: number; l: number }) {
    setHsl(next);
    onPick(hslToHex(next.h, next.s, next.l));
  }

  const chooseHue = (e: GestureResponderEvent) => {
    const dx = e.nativeEvent.locationX - RING_SIZE / 2;
    const dy = e.nativeEvent.locationY - RING_SIZE / 2;
    const angle = (Math.atan2(dx, -dy) * 180) / Math.PI;
    // A grey takes on some colour, so the tap shows.
    pick({ h: Math.round((angle + 360) % 360), s: Math.max(hsl.s, 60), l: hsl.l > 90 || hsl.l < 10 ? 50 : hsl.l });
  };
  const marker = RING_THICKNESS + 6;
  const along = (RING_SIZE - RING_THICKNESS) / 2;
  const radians = (hsl.h * Math.PI) / 180;

  return (
    <View className="items-center gap-3">
      <View
        style={[{ width: RING_SIZE, height: RING_SIZE }, WEB_NO_TOUCH_SCROLL]}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={chooseHue}
        onResponderMove={chooseHue}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Colour ring"
        accessibilityValue={{ min: 0, max: 360, now: Math.round(hsl.h) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => pick({ ...hsl, h: (hsl.h + (e.nativeEvent.actionName === 'increment' ? 15 : 345)) % 360 })}
      >
        <HueRing size={RING_SIZE} thickness={RING_THICKNESS} />
        {/* Where the ring is set: a white circle on the hue. */}
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            width: marker,
            height: marker,
            borderRadius: marker / 2,
            borderWidth: 3,
            borderColor: '#ffffff',
            left: RING_SIZE / 2 + along * Math.sin(radians) - marker / 2,
            top: RING_SIZE / 2 - along * Math.cos(radians) - marker / 2,
            backgroundColor: hslToHex(hsl.h, 90, 55),
          }}
        />
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: RING_SIZE / 2 - 52,
            top: RING_SIZE / 2 - 52,
            width: 104,
            height: 104,
            borderRadius: 52,
            backgroundColor: color || hslToHex(hsl.h, hsl.s, hsl.l),
            borderWidth: 2,
            borderColor: PANEL.line,
          }}
        />
      </View>
      <View className="w-full gap-1">
        <Text className="text-xs font-semibold" style={{ color: PANEL.muted }}>
          Strength
        </Text>
        <Bar label="Strength" value={hsl.s} max={100} colorAt={(s) => hslToHex(hsl.h, s, hsl.l)} onChange={(s) => pick({ ...hsl, s })} />
        <Text className="text-xs font-semibold" style={{ color: PANEL.muted }}>
          Light or dark
        </Text>
        <Bar
          label="Light or dark"
          value={hsl.l}
          max={100}
          colorAt={(l) => hslToHex(hsl.h, hsl.s, l)}
          onChange={(l) => pick({ ...hsl, l })}
        />
      </View>
    </View>
  );
}

// --- The panel -----------------------------------------------------------------------------

/** A colour to pick: a circle, with a ring round it when it is the one chosen. */
function Dot({ color, name, selected, onPress }: { color: string; name: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityLabel={name}
      accessibilityState={{ checked: selected }}
      style={{ width: 48, height: 48, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
    >
      <View
        style={{
          width: 46,
          height: 46,
          borderRadius: 23,
          borderWidth: 3,
          borderColor: selected ? PANEL.chosen : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: color, borderWidth: 1, borderColor: PANEL.line }} />
      </View>
    </Pressable>
  );
}

export type NamedColor = { color: string; name: string };

type PanelProps = {
  /** What is being coloured, e.g. "Pen colour", for screen readers. */
  label: string;
  /** The colour now ('' when a selection has more than one). */
  color: string;
  presets: NamedColor[];
  /** The colours already on the page. */
  pageColors: string[];
  /** How solid lines are (0–1); with `onOpacity`, the see-through bar shows. */
  opacity?: number;
  onOpacity?: (opacity: number) => void;
  onPick: (color: string) => void;
};

/**
 * The colour panel, over the bottom of the screen. Picking a colour calls `onPick` straight away;
 * the panel stays open until it is closed (a tap outside it).
 */
export function ColorPanel({ visible, onClose, ...props }: PanelProps & { visible: boolean; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      {/* Above the pens' tray, which stays in sight. */}
      <View className="flex-1 justify-end" style={{ paddingBottom: Math.max(insets.bottom, 12) + 84 }}>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close colours"
          style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
        />
        {visible ? <Panel {...props} /> : null}
      </View>
    </Modal>
  );
}

function Panel({ label, color, presets, pageColors, opacity, onOpacity, onPick }: PanelProps) {
  const [view, setView] = useState<'grid' | 'ring' | 'page'>('grid');
  const saved = useRecentColors();
  const shown = useMemo(() => {
    const list: NamedColor[] = [...presets];
    for (const c of saved.recent) if (!list.some((p) => p.color === c)) list.push({ color: c, name: `Saved colour ${c}` });
    return list;
  }, [presets, saved.recent]);
  const alpha = opacity ?? 1;
  const percent = Math.round(alpha * 100);

  return (
    <View
      accessibilityLabel={label}
      className="max-w-md gap-4 self-center p-5"
      style={{
        width: '94%',
        borderRadius: 28,
        backgroundColor: PANEL.back,
        shadowColor: '#000',
        shadowOpacity: 0.3,
        shadowRadius: 18,
        shadowOffset: { width: 0, height: 6 },
        elevation: 12,
      }}
    >
      {/* The page's colours, then Grid and Ring. */}
      <View className="flex-row items-center">
        <Pressable
          onPress={() => setView(view === 'page' ? 'grid' : 'page')}
          accessibilityRole="button"
          accessibilityLabel="Colours already on this page"
          accessibilityState={{ selected: view === 'page' }}
          className="h-11 w-11 items-center justify-center rounded-full"
          style={{ backgroundColor: view === 'page' ? PANEL.chosen : PANEL.raised }}
        >
          <Tabler name="color-picker" size={22} color={view === 'page' ? PANEL.back : PANEL.text} />
        </Pressable>
        <View className="flex-1 flex-row justify-center gap-2" accessibilityRole="tablist">
          {(['grid', 'ring'] as const).map((v) => {
            const selected = view === v;
            return (
              <Pressable
                key={v}
                onPress={() => setView(v)}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                className="h-11 justify-center rounded-full px-5"
                style={{ backgroundColor: selected ? PANEL.chosen : PANEL.raised }}
              >
                <Text className="text-base" style={{ color: selected ? '#1c1c1e' : PANEL.text }}>
                  {v === 'grid' ? 'Grid' : 'Ring'}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <View className="w-11" />
      </View>

      <ScrollView style={{ maxHeight: 330 }} keyboardShouldPersistTaps="handled">
        {view === 'grid' ? (
          <ColorGrid color={color} onPick={onPick} />
        ) : view === 'ring' ? (
          <ColorRing color={color} onPick={onPick} />
        ) : (
          <View className="gap-2">
            <Text className="text-sm" style={{ color: PANEL.muted }}>
              {pageColors.length > 0 ? 'Colours already on this page:' : 'Nothing on this page has a colour to pick yet.'}
            </Text>
            <View className="flex-row flex-wrap" accessibilityRole="radiogroup">
              {pageColors.map((c) => (
                <Dot key={c} color={c} name={`Colour from the page ${c}`} selected={c === color} onPress={() => onPick(c)} />
              ))}
            </View>
          </View>
        )}
      </ScrollView>

      {onOpacity ? (
        <Bar
          label={`Opacity ${percent}%`}
          value={percent}
          max={100}
          checkered
          colorAt={(v) => withAlpha(color, Math.max(0.1, v / 100))}
          onChange={(v) => onOpacity(Math.max(10, v) / 100)}
        />
      ) : null}

      <View className="h-px" style={{ backgroundColor: PANEL.line }} />

      <View className="flex-row gap-4">
        {/* The colour as it will be drawn. */}
        <View
          accessibilityLabel={`Chosen colour ${color || 'mixed'}${onOpacity ? `, ${percent}% solid` : ''}`}
          className="overflow-hidden rounded-2xl"
          style={{ width: 92, height: 92, borderWidth: 1, borderColor: PANEL.line }}
        >
          {alpha < 1 ? <Checks rows={6} columns={6} /> : null}
          <View style={{ flex: 1, backgroundColor: withAlpha(color, alpha) }} />
        </View>
        <View className="flex-1 flex-row flex-wrap content-start" accessibilityRole="radiogroup">
          {shown.map((c) => (
            <Dot key={c.color} color={c.color} name={c.name} selected={c.color === color} onPress={() => onPick(c.color)} />
          ))}
          {color ? (
            <Pressable
              onPress={() => saved.add(color)}
              accessibilityRole="button"
              accessibilityLabel="Save this colour"
              style={{ width: 48, height: 48, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
            >
              <View className="items-center justify-center rounded-full bg-white" style={{ width: 34, height: 34 }}>
                <Tabler name="plus" size={24} color="#1c1c1e" />
              </View>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}

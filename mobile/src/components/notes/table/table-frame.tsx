// Around a selected table: its outline with a handle at each corner and side, the lines between
// columns (and under the selected cell's row) to drag, and the dashed "+" areas that add a column
// or a row. A drag moves only a line or an outline, on the UI thread; the table itself changes once,
// when the finger lifts, so that is smooth however big it is, and one step to undo.
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ReactNode } from 'react';
import { Platform, Pressable, View, type ViewStyle } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { KEEPS_FOCUS } from '@/components/notes/editor/keep-focus';
import type { EditorLook } from '@/components/notes/editor/look';
import { FRAME, STRIP } from '@/components/notes/table/metrics';

const cursor = (name: string) => (Platform.OS === 'web' ? ({ cursor: name } as unknown as ViewStyle) : null);

/** Between a dashed area and the lines round it; a tap there counts too. */
const STRIP_GAP = 5;

/** A slim dashed area with one "+" in its middle, at the place and size given. */
function AddStrip({ label, look, onPress, style }: { label: string; look: EditorLook; onPress: () => void; style: ViewStyle }) {
  return (
    <Pressable
      {...KEEPS_FOCUS}
      onPress={onPress}
      tabIndex={-1}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[{ position: 'absolute', padding: STRIP_GAP }, style]}
    >
      {({ pressed }) => (
        <View
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            borderWidth: 1,
            borderStyle: 'dashed',
            borderColor: look.secondary,
            borderRadius: 5,
            backgroundColor: pressed ? look.border : 'transparent',
          }}
        >
          <MaterialCommunityIcons name="plus" size={15} color={look.text} />
        </View>
      )}
    </Pressable>
  );
}

/** Space round a handle's dot, or at each side of a line, that takes hold of it. */
const HOLD = 10;
const DOT = 14;

/** How far a drag has gone (px): what it is of (a handle, or the line at `at`), and across and down. */
export type Drag = { kind: 'none' | 'frame' | 'column' | 'row'; at: number; x: number; y: number };
export const STILL: Drag = { kind: 'none', at: 0, x: 0, y: 0 };

/** One of the outline's handles. Pulled away from the table it makes it bigger, towards it smaller. */
function Handle({
  drag,
  left,
  top,
  across,
  down,
  onDone,
}: {
  drag: SharedValue<Drag>;
  left: number;
  top: number;
  /** Which way is away from the table: -1, 0 (doesn't change its width) or 1. */
  across: -1 | 0 | 1;
  down: -1 | 0 | 1;
  onDone: (x: number, y: number) => void;
}) {
  const pan = usePanGesture({
    minDistance: 2,
    hitSlop: 6,
    onUpdate: (e) => {
      'worklet';
      drag.set({ kind: 'frame', at: 0, x: e.translationX * across, y: e.translationY * down });
    },
    onDeactivate: (e) => {
      'worklet';
      if (!e.canceled) scheduleOnRN(onDone, e.translationX * across, e.translationY * down);
    },
    onFinalize: () => {
      'worklet';
      drag.set(STILL);
    },
  });
  const look = across === 0 ? 'ns-resize' : down === 0 ? 'ew-resize' : across === down ? 'nwse-resize' : 'nesw-resize';
  return (
    <GestureDetector gesture={pan}>
      <View
        {...KEEPS_FOCUS}
        collapsable={false}
        testID="table-handle"
        style={[{ position: 'absolute', left: left - HOLD, top: top - HOLD, width: HOLD * 2, height: HOLD * 2, alignItems: 'center', justifyContent: 'center' }, cursor(look)]}
      >
        <View style={{ width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: '#FFFFFF', borderWidth: 2.5, borderColor: FRAME }} />
      </View>
    </GestureDetector>
  );
}

/** The line after a column (`along` 'column') or under a row, dragged to make it wider or taller. */
function Divider({
  drag,
  along,
  at,
  length,
  name,
  onDone,
}: {
  drag: SharedValue<Drag>;
  along: 'column' | 'row';
  /** Where the line is (px), across for a column's and down for a row's. */
  at: number;
  length: number;
  name: string;
  /** How far it was moved (px). */
  onDone: (by: number) => void;
}) {
  const column = along === 'column';
  // The other way, the finger scrolls the page (or a wide table).
  const pan = usePanGesture({
    activeOffsetX: column ? [-3, 3] : undefined,
    failOffsetY: column ? [-12, 12] : undefined,
    activeOffsetY: column ? undefined : [-3, 3],
    failOffsetX: column ? undefined : [-12, 12],
    onUpdate: (e) => {
      'worklet';
      drag.set({ kind: along, at, x: e.translationX, y: e.translationY });
    },
    onDeactivate: (e) => {
      'worklet';
      if (!e.canceled) scheduleOnRN(onDone, column ? e.translationX : e.translationY);
    },
    onFinalize: () => {
      'worklet';
      drag.set(STILL);
    },
  });
  return (
    <GestureDetector gesture={pan}>
      <View
        {...KEEPS_FOCUS}
        collapsable={false}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={name}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => onDone(e.nativeEvent.actionName === 'increment' ? 18 : -18)}
        style={[
          column
            ? { position: 'absolute', left: at - HOLD + 2, top: 0, width: HOLD * 2 - 4, height: length }
            : { position: 'absolute', left: 0, top: at - HOLD + 4, width: length, height: HOLD * 2 - 8 },
          cursor(column ? 'col-resize' : 'row-resize'),
        ]}
      />
    </GestureDetector>
  );
}

/** The outline while a handle is dragged. It is over the table, not in it: a wide table's scrolling would cut it off. */
export function DraggedOutline({ drag, scrolled, width, height }: { drag: SharedValue<Drag>; scrolled: SharedValue<number>; width: number; height: number }) {
  const outline = useAnimatedStyle(() => {
    const d = drag.get();
    if (d.kind !== 'frame') return { opacity: 0, left: 0, width: 0, height: 0 };
    return { opacity: 1, left: -scrolled.get(), width: Math.max(40, width + STRIP + d.x), height: Math.max(40, height + STRIP + d.y) };
  });
  return <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, borderWidth: 2, borderStyle: 'dashed', borderColor: FRAME }, outline]} />;
}

export function TableFrame({
  drag,
  width,
  height,
  columnEnds,
  row,
  look,
  onResize,
  onColumn,
  onRow,
  onAddColumn,
  onAddRow,
  children,
}: {
  /** What is being dragged, for the lines and outlines that show it. */
  drag: SharedValue<Drag>;
  /** The table's own size (px), without the "+" areas. */
  width: number;
  height: number;
  /** Where each column ends (px). */
  columnEnds: number[];
  /** The selected cell's row: its number in words, and where it ends (px). */
  row: { name: string; end: number } | null;
  look: EditorLook;
  /** A handle was dragged: how much wider and taller (px). */
  onResize: (wider: number, taller: number) => void;
  onColumn: (column: number, wider: number) => void;
  onRow: (taller: number) => void;
  onAddColumn: () => void;
  onAddRow: () => void;
  /** Over the table's outline, and under its handles. */
  children?: ReactNode;
}) {
  const wide = width + STRIP;
  const tall = height + STRIP;

  const guide = useAnimatedStyle(() => {
    const d = drag.get();
    if (d.kind === 'column') return { opacity: 1, left: Math.max(0, d.at + d.x) - 1, top: 0, width: 2, height };
    if (d.kind === 'row') return { opacity: 1, left: 0, top: Math.max(0, d.at + d.y) - 1, width, height: 2 };
    return { opacity: 0, left: 0, top: 0, width: 0, height: 0 };
  });

  const line = { position: 'absolute', backgroundColor: look.syntax } as const;
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, top: 0, width: wide, height: tall }}>
      {columnEnds.map((end, c) => (
        <Divider key={c} drag={drag} along="column" at={end} length={height} name={`Width of column ${c + 1}`} onDone={(by) => onColumn(c, by)} />
      ))}
      {row ? <Divider drag={drag} along="row" at={row.end} length={width} name={`Height of ${row.name}`} onDone={onRow} /> : null}

      {/* The "+" areas are apart from the cells: past the table's own edges. */}
      <View pointerEvents="none" style={[line, { left: width - 1, top: height, width: 1, height: STRIP }]} />
      <View pointerEvents="none" style={[line, { left: width, top: height - 1, width: STRIP, height: 1 }]} />

      <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width: wide, height: tall, borderWidth: 2, borderColor: FRAME }} />
      {children}
      <Animated.View pointerEvents="none" style={[{ position: 'absolute', backgroundColor: FRAME }, guide]} />

      {([-1, 0, 1] as const).flatMap((down) =>
        ([-1, 0, 1] as const).map((across) =>
          across === 0 && down === 0 ? null : (
            <Handle
              key={`${across}${down}`}
              drag={drag}
              left={((across + 1) / 2) * wide}
              top={((down + 1) / 2) * tall}
              across={across}
              down={down}
              onDone={onResize}
            />
          ),
        ),
      )}

      {/* Over the handles, which take hold round their dots: the areas are slim, and a tap on them is for a row or column. */}
      <AddStrip label="Add a column" look={look} onPress={onAddColumn} style={{ left: width, top: 0, width: STRIP, height }} />
      <AddStrip label="Add a row" look={look} onPress={onAddRow} style={{ left: 0, top: height, width, height: STRIP }} />
    </View>
  );
}

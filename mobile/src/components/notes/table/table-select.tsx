// Selecting several cells: a grip for each column over the table and for each row beside it, the dot
// at the selection's corner to drag to more cells, and the outline round them.
import { memo } from 'react';
import { Pressable, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';

import { KEEPS_FOCUS } from '@/components/notes/editor/keep-focus';
import type { EditorLook } from '@/components/notes/editor/look';

/** A grip's own thickness, and the space between it and the table's end of its zone, which only takes hold of it. */
const GRIP = 5;
const GRIP_GAP = 6;

export const Grips = memo(function Grips({
  along,
  places,
  zone,
  from,
  to,
  header,
  look,
  onPress,
  onHold,
}: {
  along: 'rows' | 'columns';
  /** Where each row or column starts and how long it is (px), one after the other. */
  places: number[];
  /** How far out from the table a grip can be taken hold of (px). */
  zone: number;
  /** The first and last of those that are selected whole; -1 for none. */
  from: number;
  to: number;
  header: boolean;
  look: EditorLook;
  onPress: (along: 'rows' | 'columns', at: number) => void;
  /** Held down: the selection goes on to it. */
  onHold: (along: 'rows' | 'columns', at: number) => void;
}) {
  const columns = along === 'columns';
  return Array.from({ length: places.length / 2 }, (_, k) => {
    const lit = k >= from && k <= to;
    const start = places[k * 2];
    const size = places[k * 2 + 1];
    const name = columns ? `column ${k + 1}` : header && k === 0 ? 'the heading row' : `row ${header ? k : k + 1}`;
    return (
      <Pressable
        key={k}
        {...KEEPS_FOCUS}
        onPress={() => onPress(along, k)}
        onLongPress={() => onHold(along, k)}
        tabIndex={-1}
        accessibilityRole="button"
        accessibilityLabel={`Select ${name}`}
        accessibilityState={{ selected: lit }}
        style={{
          position: 'absolute',
          ...(columns
            ? { left: start, top: 0, width: size, height: zone, alignItems: 'center', justifyContent: 'flex-end', paddingBottom: GRIP_GAP }
            : { left: 0, top: start, width: zone, height: size, alignItems: 'flex-end', justifyContent: 'center', paddingRight: GRIP_GAP }),
        }}
      >
        {({ pressed }) => (
          <View
            style={{
              borderRadius: GRIP / 2,
              backgroundColor: lit || pressed ? look.accent : look.syntax,
              opacity: lit || pressed ? 1 : 0.55,
              ...(columns ? { width: Math.max(12, size - 8), height: GRIP } : { width: GRIP, height: Math.max(12, size - 8) }),
            }}
          />
        )}
      </Pressable>
    );
  });
});

const DOT = 14;
/** The dot with the space round it that takes hold of it. */
export const DOT_HOLD = 28;

/** The dot at the selection's last corner. Dragged, it says how far (px); the selection follows it. */
export function SelectionDot({ left, top, look, onStart, onMove }: { left: number; top: number; look: EditorLook; onStart: () => void; onMove: (x: number, y: number) => void }) {
  const pan = usePanGesture({
    minDistance: 2,
    onActivate: () => {
      'worklet';
      scheduleOnRN(onStart);
    },
    onUpdate: (e) => {
      'worklet';
      scheduleOnRN(onMove, e.translationX, e.translationY);
    },
  });
  return (
    <GestureDetector gesture={pan}>
      <View
        {...KEEPS_FOCUS}
        collapsable={false}
        testID="table-dot"
        style={{ position: 'absolute', left: left - DOT_HOLD / 2, top: top - DOT_HOLD / 2, width: DOT_HOLD, height: DOT_HOLD, alignItems: 'center', justifyContent: 'center' }}
      >
        <View style={{ width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: look.accent, borderWidth: 2, borderColor: '#FFFFFF' }} />
      </View>
    </GestureDetector>
  );
}

/** The outline round several selected cells. */
export function SelectionOutline({ left, top, right, bottom, look }: { left: number; top: number; right: number; bottom: number; look: EditorLook }) {
  return (
    <View
      pointerEvents="none"
      testID="table-range"
      style={{ position: 'absolute', left, top, width: right - left + 1, height: bottom - top + 1, borderWidth: 2, borderColor: look.accent, borderRadius: 2 }}
    />
  );
}

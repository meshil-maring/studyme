// The standard note view's marks (lib/marks.ts), as the textbook reader has them: a slim rail at
// the right edge with arrows to the previous and next mark and a tick for each (the one being read
// longer, in blue). The ticks open the list of marks; tap one to go to it.
import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useMemo, useRef, useState, type ComponentRef, type RefObject } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import type { MarkRef } from '@/components/notes/mark-menu';
import type { MarkPlaces, ViewNode } from '@/components/ui/note-marks';
import type { NoteMark } from '@/lib/marks';

/** How far down the screen a mark has to be to count as the one being read (as in the reader). */
const READING_LINE = 96;
/** Room left above a mark gone to. */
const JUMP_GAP = 16;

const DARK = '#1E2228';
const LIGHT_INK = '#E8EAED';
const ACCENT = '#9DB8E0';

/**
 * Where the marks are, for the rail: the views the note's text is drawn in (RichText tells it, see
 * components/ui/note-marks.tsx), measured within `root`, the note's text, which sits straight in
 * the scroll view's content. `count` is how many marks the note has.
 */
export function useMarkRail(scroll: RefObject<ComponentRef<typeof ScrollView> | null>, count: number) {
  const views = useRef(new Map<number, ViewNode>());
  const root = useRef<ViewNode | null>(null);
  const rootY = useRef(0);
  const tops = useRef(new Map<number, number>());
  const view = useRef({ y: 0, height: 0, content: 0 });
  // The last mark gone to: at the end of the note it may not reach the reading line, but it's the one being read.
  const jumpedTo = useRef<number | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [menu, setMenu] = useState<MarkRef | null>(null);

  const update = useCallback(() => {
    const { y, height, content } = view.current;
    let current: number | null = null;
    for (let i = 0; i < count; i++) {
      const top = tops.current.get(i);
      if (top === undefined) continue;
      if (top > y + READING_LINE) break;
      current = i;
    }
    const gone = jumpedTo.current;
    const top = gone === null ? undefined : tops.current.get(gone);
    if (gone !== null && top !== undefined && content > height && y >= content - height - 2 && top >= y && top < y + height) current = gone;
    setActive(current);
  }, [count]);

  const jump = useCallback(
    (index: number) => {
      const node = views.current.get(index);
      const base = root.current;
      if (!node || !base) return;
      jumpedTo.current = index;
      setActive(index);
      node.measureLayout(
        base,
        (_x, y) => {
          const top = rootY.current + y;
          tops.current.set(index, top);
          scroll.current?.scrollTo({ y: Math.max(0, top - JUMP_GAP), animated: true });
        },
        () => {},
      );
    },
    [scroll],
  );

  // A mark the note was opened at (a path names it): gone to once the note's text is laid out.
  const laidOut = useRef(false);
  const pending = useRef<number | null>(null);
  const goTo = useCallback(
    (index: number) => {
      if (laidOut.current && views.current.has(index)) jump(index);
      else pending.current = index;
    },
    [jump],
  );

  const measure = useCallback(() => {
    const base = root.current;
    if (!base) return;
    for (const [index, node] of views.current) {
      node.measureLayout(
        base,
        (_x, y) => {
          tops.current.set(index, rootY.current + y);
          update();
        },
        () => {},
      );
    }
    const wanted = pending.current;
    if (laidOut.current && wanted !== null && views.current.has(wanted)) {
      pending.current = null;
      jump(wanted);
    }
  }, [update, jump]);

  const places: MarkPlaces = useMemo(
    () => ({
      place: (indexes, node) => {
        for (const index of indexes) {
          if (node) views.current.set(index, node);
          else views.current.delete(index);
        }
      },
      open: (index, label) => setMenu({ index, label }),
    }),
    [],
  );


  // Down: the next mark. Up: back to the start of the one being read when it is above the line, else the one before.
  const step = useCallback(
    (way: -1 | 1) => {
      if (way === 1) {
        const nextIndex = active === null ? 0 : active + 1;
        if (nextIndex < count) jump(nextIndex);
        return;
      }
      if (active === null) return;
      const top = tops.current.get(active) ?? 0;
      const back = top < view.current.y + READING_LINE - 44 ? active : active - 1;
      if (back >= 0) jump(back);
    },
    [active, count, jump],
  );

  return {
    places,
    active,
    jump,
    goTo,
    step,
    menu,
    closeMenu: () => setMenu(null),
    /** On the note's text: where it is in the scroll view's content. */
    rootProps: {
      ref: root,
      collapsable: false,
      onLayout: (e: LayoutChangeEvent) => {
        rootY.current = e.nativeEvent.layout.y;
        laidOut.current = true;
        measure();
      },
    },
    /** Where the note's text starts in the scroll view's content (for its own contents list). */
    rootY: () => rootY.current,
    /** On the scroll view. */
    scrollProps: {
      scrollEventThrottle: 32,
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
        view.current = { y: contentOffset.y, height: layoutMeasurement.height, content: contentSize.height };
        update();
      },
      onContentSizeChange: measure,
    },
  };
}

/** The rail, over the right edge of the note (put it in a box over the scroll view, full height). */
export function MarkRail({
  marks,
  active,
  onStep,
  onJump,
  onMenu,
}: {
  marks: NoteMark[];
  active: number | null;
  onStep: (way: -1 | 1) => void;
  onJump: (index: number) => void;
  /** A mark's ⋯ in the list: rename or remove it. */
  onMenu: (mark: MarkRef) => void;
}) {
  const [open, setOpen] = useState(false);
  const { width } = useWindowDimensions();
  if (marks.length === 0) return null;
  const position = active === null ? -1 : marks.findIndex((m) => m.index === active);
  return (
    <>
      <View pointerEvents="box-none" style={{ position: 'absolute', top: 0, bottom: 0, right: 3, justifyContent: 'center' }}>
        <View
          accessibilityRole="toolbar"
          accessibilityLabel="Marks"
          style={{
            width: 28,
            alignItems: 'center',
            gap: 4,
            padding: 3,
            borderRadius: 999,
            backgroundColor: 'rgba(30,34,40,0.9)',
            borderWidth: 1,
            borderColor: 'rgba(255,255,255,0.08)',
          }}
        >
          <RailStep icon="chevron-up" label="Previous mark" disabled={position < 0} onPress={() => onStep(-1)} />
          <Pressable
            onPress={() => setOpen(true)}
            accessibilityRole="button"
            accessibilityLabel={`Marks (${marks.length})`}
            hitSlop={{ left: 10, right: 4 }}
            style={{ alignItems: 'center', gap: 6, paddingVertical: 7, width: '100%', maxHeight: 300, overflow: 'hidden' }}
          >
            {marks.map((m) => (
              <View
                key={m.index}
                style={{
                  width: m.index === active ? 14 : 8,
                  height: m.index === active ? 3 : 2,
                  borderRadius: 2,
                  backgroundColor: m.index === active ? ACCENT : 'rgba(232,234,237,0.5)',
                }}
              />
            ))}
          </Pressable>
          <RailStep icon="chevron-down" label="Next mark" disabled={position >= marks.length - 1} onPress={() => onStep(1)} />
        </View>
      </View>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={{ flex: 1 }} onPress={() => setOpen(false)} accessibilityLabel="Close the list of marks">
          <View pointerEvents="box-none" style={{ flex: 1, justifyContent: 'center', alignItems: 'flex-end', paddingRight: 38 }}>
            {/* A press inside the list mustn't close it. */}
            <Pressable
              onPress={() => {}}
              accessibilityRole="menu"
              accessibilityLabel="Marks"
              style={{
                width: Math.min(300, width - 56),
                maxHeight: '70%',
                paddingTop: 10,
                paddingBottom: 6,
                paddingHorizontal: 6,
                borderRadius: 16,
                backgroundColor: DARK,
                borderWidth: 1,
                borderColor: 'rgba(255,255,255,0.08)',
                shadowColor: '#000',
                shadowOpacity: 0.3,
                shadowRadius: 16,
                shadowOffset: { width: 0, height: 8 },
                elevation: 12,
              }}
            >
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 10, paddingBottom: 8 }}>
                <Text style={{ color: '#9AA0A6', fontSize: 11, fontWeight: '700', letterSpacing: 1.5 }}>MARKS</Text>
                <Text style={{ color: '#9AA0A6', fontSize: 11, fontWeight: '700' }}>{marks.length}</Text>
              </View>
              <ScrollView>
                {marks.map((m) => {
                  const current = m.index === active;
                  return (
                    <View
                      key={m.index}
                      style={{ flexDirection: 'row', alignItems: 'center', borderRadius: 10, backgroundColor: current ? 'rgba(255,255,255,0.1)' : undefined }}
                    >
                      <Pressable
                        onPress={() => {
                          setOpen(false);
                          onJump(m.index);
                        }}
                        accessibilityRole="menuitem"
                        accessibilityState={{ selected: current }}
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, paddingLeft: 10, paddingRight: 4, minHeight: 40 }}
                      >
                        <View style={{ width: current ? 14 : 10, height: 2, borderRadius: 2, backgroundColor: current ? ACCENT : 'rgba(232,234,237,0.5)' }} />
                        <Text numberOfLines={2} style={{ flex: 1, color: LIGHT_INK, fontSize: 14, fontWeight: current ? '700' : '500' }}>
                          {m.label}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => {
                          setOpen(false);
                          onMenu({ index: m.index, label: m.label });
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`Rename or remove ${m.label}`}
                        style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}
                      >
                        <Ionicons name="ellipsis-horizontal" size={16} color="rgba(232,234,237,0.6)" />
                      </Pressable>
                    </View>
                  );
                })}
              </ScrollView>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

function RailStep({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: 'chevron-up' | 'chevron-down';
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={8}
      style={{
        width: 22,
        height: 22,
        borderRadius: 11,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'rgba(255,255,255,0.12)',
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <Ionicons name={icon} size={14} color={LIGHT_INK} />
    </Pressable>
  );
}

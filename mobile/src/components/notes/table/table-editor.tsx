// One table of a note, to work in: a tap selects a cell, a second tap writes in it. Several are
// selected by their row's or column's grip, by dragging over them, or all at once from the toolbar.
// While something is selected, the table has its toolbar, its outline with handles, and the "+"
// areas. It knows nothing of the note: tables-in-text.tsx gives it the table and takes its changes.
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { PixelRatio, Platform, ScrollView, View, type ViewProps, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';

import type { EditorLook } from '@/components/notes/editor/look';
import { EDGE, GRIP_IN, GRIP_OUT, GRIP_OUT_BY_TEXT, STRIP, TOOLBAR_FOLLOWS, TOOLBAR_GAP, TOOLBAR_HEIGHT, useSameNumbers, type CellMetrics } from '@/components/notes/table/metrics';
import { DraggedOutline, STILL, TableFrame, type Drag } from '@/components/notes/table/table-frame';
import { cellName, Row } from '@/components/notes/table/table-grid';
import { DOT_HOLD, Grips, SelectionDot, SelectionOutline } from '@/components/notes/table/table-select';
import { readSelection, type SelectedCell, type Spot, type Whole } from '@/components/notes/table/table-selection';
import { TableToolbar, type TableAction } from '@/components/notes/table/table-toolbar';
import { toast } from '@/lib/dialogs';
import type { EditorShortcut } from '@/lib/editor-commands';
import { cellsToCopy } from '@/lib/note-tables';
import {
  alignCells,
  clearCells,
  columnWidths,
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  isOneCell,
  setColumnWidths,
  setRowHeights,
  sideOf,
  unitOf,
  type CellRange,
  type Table,
} from '@/lib/table';

const WEB = Platform.OS === 'web';
/** A drag shorter than this (px) changes nothing. */
const LEAST_DRAG = 3;
/** How far past its cell the selection's dot is dragged before the next one is selected (px). */
const DOT_SLACK = 20;

/** Which way an arrow key goes: down and across. */
const ARROWS: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

/** What the browser's key event has, of which the table's keys need this much. */
type KeyPress = {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  target: unknown;
  currentTarget: unknown;
  preventDefault: () => void;
};

/** And of its mouse's. */
type MousePlace = { clientX: number; clientY: number };
type MousePress = MousePlace & { button: number; shiftKey: boolean; pointerType: string };
type PointerDown = { nativeEvent: MousePress };
/** With Shift, a browser would select the page's text up to the click. */
const keepPageSelection = (e: { shiftKey: boolean; preventDefault: () => void }) => {
  if (e.shiftKey) e.preventDefault();
};

type Props = {
  table: Table;
  selected: SelectedCell | null;
  look: EditorLook;
  metrics: CellMetrics;
  /** How wide the page is where the table is (px). */
  available: number;
  /** Whether there is room over the table for its toolbar; else it is under it, and the text makes room. */
  toolbarAbove: boolean;
  /** The selected cell's text box, while it is written in. */
  input: ReactNode;
  /** A cell was tapped, or the keyboard went to it; `write` starts writing in it, after the words `add` if given. */
  onCell: (row: string, column: string, write?: boolean, add?: string) => void;
  /** The cells from one to another were selected, or with `whole` all of their rows or columns, or the whole table. */
  onSelect: (from: Spot, to: Spot, whole?: Whole) => void;
  /** The table was changed: its new state, and the cell selected in it (without one, the same as now). */
  onChange: (table: Table, at?: Spot) => void;
  onDelete: () => void;
  /** Finished with the table: nothing of it is selected. */
  onDone: () => void;
  /** Out of the table by the keyboard, to the text above or below it. */
  onLeave: (to: 'above' | 'below') => void;
  /** The table's menu is open: the cursor is out of the table, but not for good. */
  onHold: (held: boolean) => void;
  /** The browser's cursor went somewhere else on the page. */
  onAway: () => void;
  onShortcut?: (key: EditorShortcut) => boolean;
  /** How much room the table takes in the text (px). */
  onHeight: (height: number) => void;
};

export function TableEditor({ table, selected, look, metrics, available, toolbarAbove, input, onCell, onSelect, onChange, onDelete, onDone, onLeave, onHold, onAway, onShortcut, onHeight }: Props) {
  // Words follow the phone's font size setting, and the columns with them.
  const scale = WEB ? 1 : PixelRatio.getFontScale();
  const unit = unitOf(metrics.fontSize) * scale;
  const widths = useSameNumbers(columnWidths(table, metrics.fontSize * scale, available));
  const columnEnds = widths.map((_, c) => widths.slice(0, c + 1).reduce((sum, w) => sum + w, 0));
  // The cells have the lines at their left and top; the table has the last ones.
  const width = (columnEnds.at(-1) ?? 0) + 1;
  const [height, setHeight] = useState(0);
  const [rowPlaces, setRowPlaces] = useState<ReadonlyMap<string, { top: number; height: number }>>(new Map());
  const container = useRef<ComponentRef<typeof View>>(null);
  const grid = useRef<ComponentRef<typeof View>>(null);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  /** How far a wide table is scrolled, and how wide the part that shows is (px). */
  const scrolled = useSharedValue(0);
  const showing = useRef(0);
  const drag = useSharedValue<Drag>(STILL);

  const selection = readSelection(table, selected);
  const on = selection !== null;
  const editing = on && selected?.editing === true;
  // The cell the selection starts at, which keys go on from; the one it goes on to; and all of its cells.
  const { row: r, column: c } = selection?.from ?? NOWHERE;
  const { row: toRow, column: toColumn } = selection?.to ?? NOWHERE;
  const range = selection?.range ?? NO_CELLS;
  const several = on && !isOneCell(range);
  const wholeRows = several && range.left === 0 && range.right === table.columns.length - 1;
  const wholeColumns = several && range.top === 0 && range.bottom === table.rows.length - 1;

  /** The last press was the mouse's, and it went on to other cells: letting go of it isn't a tap. */
  const mouse = useRef({ is: false, moved: false });
  const stopMouse = useRef<(() => void) | null>(null);
  useEffect(() => () => stopMouse.current?.(), []);
  /** Where the selection's dot was when a drag of it started, and the cell it is over. */
  const dotFrom = useRef({ x: 0, y: 0, scrolled: 0, over: NOWHERE });

  /** The cell at a place on the table (px), or the nearest one. */
  function spotAt(x: number, y: number): Spot {
    const column = columnEnds.findIndex((end) => x < end);
    const row = table.rows.findIndex(({ id }) => {
      const place = rowPlaces.get(id);
      return place !== undefined && y < place.top + place.height;
    });
    return { row: row < 0 ? table.rows.length - 1 : row, column: column < 0 ? columnEnds.length - 1 : column };
  }

  function tapCell(row: string, column: string) {
    if (!mouse.current.moved) onCell(row, column);
  }

  /** A finger held on a cell takes the selection on to it. A mouse held there is only a slow click. */
  function holdCell(row: string, column: string) {
    const to = { row: table.rows.findIndex((one) => one.id === row), column: table.columns.findIndex((one) => one.id === column) };
    if (!selection || mouse.current.is || (to.row === r && to.column === c)) tapCell(row, column);
    else onSelect(selection.from, to);
  }

  function tapGrip(along: 'rows' | 'columns', at: number) {
    if (mouse.current.moved) return;
    const spot = along === 'rows' ? { row: at, column: 0 } : { row: 0, column: at };
    onSelect(spot, spot, along);
  }

  function holdGrip(along: 'rows' | 'columns', at: number) {
    if (!selection || mouse.current.is) tapGrip(along, at);
    else onSelect(selection.from, along === 'rows' ? { row: at, column: c } : { row: r, column: at }, along);
  }

  function startDot() {
    // It is held at its cell's last corner: the next cell is reached a little way past that.
    const place = rowPlaces.get(table.rows[range.bottom].id) ?? { top: 0, height: 0 };
    dotFrom.current = {
      x: columnEnds[range.right] - Math.min(widths[range.right] / 2, DOT_SLACK),
      y: place.top + place.height - Math.min(place.height / 2, DOT_SLACK),
      scrolled: scrolled.get(),
      over: { row: range.bottom, column: range.right },
    };
  }

  /** The dot was dragged this far: the selection goes on to the cell it is over now. */
  function moveDot(x: number, y: number) {
    const start = dotFrom.current;
    const over = spotAt(start.x + x + scrolled.get() - start.scrolled, start.y + y);
    if (!selection || (over.row === start.over.row && over.column === start.over.column)) return;
    start.over = over;
    onSelect(selection.from, over, selection.whole === 'all' ? undefined : selection.whole);
  }

  // The rows get functions that never change, so a change in one row draws only that one again.
  const now = useRef({ tapCell, holdCell, tapGrip, holdGrip, startDot, moveDot, spotAt, onSelect });
  useLayoutEffect(() => {
    now.current = { tapCell, holdCell, tapGrip, holdGrip, startDot, moveDot, spotAt, onSelect };
  });
  const pressCell = useCallback((row: string, column: string) => now.current.tapCell(row, column), []);
  const longPressCell = useCallback((row: string, column: string) => now.current.holdCell(row, column), []);
  const pressGrip = useCallback((along: 'rows' | 'columns', at: number) => now.current.tapGrip(along, at), []);
  const longPressGrip = useCallback((along: 'rows' | 'columns', at: number) => now.current.holdGrip(along, at), []);
  const onDotStart = useCallback(() => now.current.startDot(), []);
  const onDotMove = useCallback((x: number, y: number) => now.current.moveDot(x, y), []);
  const placeRow = useCallback((row: string, top: number, tall: number) => {
    setRowPlaces((now) => {
      const was = now.get(row);
      return was && was.top === top && was.height === tall ? now : new Map(now).set(row, { top, height: tall });
    });
  }, []);

  // The browser's keys go to the table while a cell is selected and not written in.
  const takeKeys = () => (container.current as unknown as HTMLElement | null)?.focus({ preventScroll: true });
  useEffect(() => {
    if (WEB && on && !editing) takeKeys();
  }, [on, editing, selected?.row, selected?.column]);

  /**
   * A mouse went down on the cells, or on the grips of rows or columns. Moved on, it selects as far as
   * it goes; with Shift, from where the selection was to there.
   */
  function onMouse(e: MousePress, whole?: 'rows' | 'columns') {
    mouse.current = { is: e.pointerType === 'mouse', moved: false };
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const spot = (at: MousePlace) => {
      const box = (grid.current as unknown as HTMLElement).getBoundingClientRect();
      return now.current.spotAt(at.clientX - box.left, at.clientY - box.top);
    };
    let last = spot(e);
    const goOn = e.shiftKey && selection !== null;
    const from = goOn ? selection.from : last;
    const select = (to: Spot) => {
      last = to;
      mouse.current.moved = true;
      now.current.onSelect(from, to, whole);
    };
    if (goOn) select(last);
    const stop = () => {
      stopMouse.current = null;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', stop);
      document.removeEventListener('pointercancel', stop);
      if (!mouse.current.moved) return;
      takeKeys();
      // After the click that comes with letting go.
      setTimeout(() => {
        mouse.current.moved = false;
      }, 0);
    };
    const move = (m: PointerEvent) => {
      if (m.buttons === 0) return stop();
      const to = spot(m);
      if (to.row !== last.row || to.column !== last.column) select(to);
    };
    stopMouse.current?.();
    stopMouse.current = stop;
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', stop);
    document.addEventListener('pointercancel', stop);
  }
  const cellsMouse = WEB ? ({ onPointerDown: (e: PointerDown) => onMouse(e.nativeEvent), onMouseDown: keepPageSelection } as unknown as ViewProps) : null;
  const rowsMouse = WEB ? ({ onPointerDown: (e: PointerDown) => onMouse(e.nativeEvent, 'rows') } as unknown as ViewProps) : null;
  const columnsMouse = WEB ? ({ onPointerDown: (e: PointerDown) => onMouse(e.nativeEvent, 'columns') } as unknown as ViewProps) : null;

  // The selected cell shows, or the one the selection goes on to, with the dot at its corner, and the
  // "+" area after the last one.
  const whole = selection?.whole !== undefined;
  const cellStart = toColumn > 0 ? columnEnds[toColumn - 1] : 0;
  const cellEnd = on ? columnEnds[toColumn] + EDGE + (toColumn === table.columns.length - 1 ? STRIP + EDGE : DOT_HOLD / 2) : 0;
  const markOf = (toRow - range.top) * (range.right - range.left + 1) + toColumn - range.left;
  useEffect(() => {
    if (!on || whole) return;
    if (WEB) (container.current as unknown as HTMLElement | null)?.querySelectorAll('[data-testid=table-selected]')[markOf]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const from = scrolled.get();
    const to = Math.min(cellStart, Math.max(from, cellEnd - showing.current));
    // After the table has its new width.
    if (showing.current > 0 && to !== from) requestAnimationFrame(() => scroller.current?.scrollTo({ x: to, animated: true }));
  }, [on, whole, markOf, toRow, toColumn, cellStart, cellEnd, scrolled]);

  function onMenu(open: boolean) {
    onHold(open);
    if (WEB && !open && on && !editing) takeKeys();
  }

  const copy = () => void Clipboard.setStringAsync(cellsToCopy(table, range));

  function clear() {
    const written = table.rows.slice(range.top, range.bottom + 1).some((row) => row.cells.slice(range.left, range.right + 1).some((cell) => cell.text));
    if (written) onChange(clearCells(table, range));
  }

  function act(action: TableAction) {
    if (!selection) return;
    const { from, to } = selection;
    const { top, left, bottom, right } = range;
    if (action === 'column-left') onChange(insertColumn(table, left), { row: r, column: left });
    else if (action === 'column-right') onChange(insertColumn(table, right + 1), { row: r, column: right + 1 });
    else if (action === 'row-above') onChange(insertRow(table, top), { row: top, column: c });
    else if (action === 'row-below') onChange(insertRow(table, bottom + 1), { row: bottom + 1, column: c });
    else if (action === 'select-row') onSelect(from, to, 'rows');
    else if (action === 'select-column') onSelect(from, to, 'columns');
    else if (action === 'clear') clear();
    else if (action === 'copy') {
      copy();
      toast('Copied');
    } else {
      // Without its last row or column there is no table: that asks first, as deleting it does.
      const next = action === 'delete-column' ? deleteColumn(table, left, right) : action === 'delete-row' ? deleteRow(table, top, bottom) : null;
      const row = action === 'delete-row' ? top : r;
      const column = action === 'delete-column' ? left : c;
      if (next) onChange(next, { row: Math.min(row, next.rows.length - 1), column: Math.min(column, next.columns.length - 1) });
      else onDelete();
    }
  }

  /** A handle was dragged: every column, or row, grows or shrinks by the same part. */
  function resize(wider: number, taller: number) {
    let next = table;
    if (Math.abs(wider) >= LEAST_DRAG) {
      const part = Math.max(0.1, (width + wider) / width);
      next = setColumnWidths(next, new Map(widths.map((w, k) => [k, (w * part) / unit])));
    }
    if (Math.abs(taller) >= LEAST_DRAG && height > 0) {
      const part = Math.max(0.1, (height + taller) / height);
      next = setRowHeights(next, new Map(table.rows.map((row, k) => [k, ((rowPlaces.get(row.id)?.height ?? 0) * part) / unit])));
    }
    if (next !== table) onChange(next);
  }

  function resizeColumn(column: number, wider: number) {
    if (Math.abs(wider) >= LEAST_DRAG) onChange(setColumnWidths(table, new Map([[column, (widths[column] + wider) / unit]])));
  }

  function resizeRow(taller: number) {
    if (lastPlace && Math.abs(taller) >= LEAST_DRAG) onChange(setRowHeights(table, new Map([[range.bottom, (lastPlace.height + taller) / unit]])));
  }

  /**
   * The keyboard of a computer: arrows and Tab go from cell to cell, with Shift the arrows select
   * more of them, Enter or a letter writes in one.
   */
  function onKeyDown(e: KeyPress) {
    if (!selection || e.defaultPrevented) return;
    // Not the keys of the toolbar's own buttons or its menu.
    if (!editing && e.target !== e.currentTarget) return;
    const lastRow = table.rows.length - 1;
    const lastColumn = table.columns.length - 1;
    const goTo = (row: number, column: number, write = false) => onCell(table.rows[row].id, table.columns[column].id, write);
    const done = () => e.preventDefault();
    if (e.key === 'Tab') {
      done();
      const next = r * (lastColumn + 1) + c + (e.shiftKey ? -1 : 1);
      if (next < 0) onLeave('above');
      else if (next > lastRow * (lastColumn + 1) + lastColumn) onChange(insertRow(table, lastRow + 1), { row: lastRow + 1, column: 0 });
      else goTo(Math.floor(next / (lastColumn + 1)), next % (lastColumn + 1), editing);
      return;
    }
    if (editing) {
      if (e.key !== 'Escape') return;
      done();
      goTo(r, c);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      const key = e.key.toLowerCase();
      if (key === 'a') {
        done();
        onSelect(selection.from, selection.from, 'all');
      } else if (key === 'c' || key === 'x') {
        done();
        copy();
        if (key === 'x') clear();
      }
      const shortcut: EditorShortcut | null =
        key === 'z' ? (e.shiftKey ? 'redo' : 'undo') : key === 'y' ? 'redo' : key === 'b' ? 'bold' : key === 'i' ? 'italic' : key === 'u' ? 'underline' : null;
      if (shortcut && onShortcut?.(shortcut)) done();
      return;
    }
    if (e.altKey) return;
    if (e.shiftKey && ARROWS[e.key]) {
      done();
      const [down, across] = ARROWS[e.key];
      const to = { row: Math.min(lastRow, Math.max(0, toRow + down)), column: Math.min(lastColumn, Math.max(0, toColumn + across)) };
      onSelect(selection.from, to, selection.whole === 'all' ? undefined : selection.whole);
    } else if (e.key === 'ArrowUp') {
      done();
      if (r === 0) onLeave('above');
      else goTo(r - 1, c);
    } else if (e.key === 'ArrowDown') {
      done();
      if (r === lastRow) onLeave('below');
      else goTo(r + 1, c);
    } else if (e.key === 'ArrowLeft') {
      done();
      if (c > 0) goTo(r, c - 1);
    } else if (e.key === 'ArrowRight') {
      done();
      if (c < lastColumn) goTo(r, c + 1);
    } else if (e.key === 'Enter' || e.key === 'F2') {
      done();
      goTo(r, c, true);
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      done();
      clear();
    } else if (e.key === 'Escape') {
      done();
      if (selected?.to) goTo(r, c);
      else onLeave('below');
    } else if (e.key.length === 1) {
      done();
      onCell(table.rows[r].id, table.columns[c].id, true, e.key);
    }
  }

  /** The browser's cursor left the table (its text box, or the table itself), unless only for its menu or another window. */
  function onBlur() {
    setTimeout(() => {
      const table = container.current as unknown as HTMLElement | null;
      if (table && document.hasFocus() && !table.contains(document.activeElement)) onAway();
    }, 0);
  }

  const forBrowser = WEB ? ({ tabIndex: on && !editing ? 0 : -1, onKeyDown, onBlur } as unknown as ViewProps) : null;
  const oneLine = metrics.lineHeight * scale + metrics.padY * 2 + 1;
  const place = on ? rowPlaces.get(table.rows[toRow].id) : undefined;
  const firstPlace = on ? rowPlaces.get(table.rows[range.top].id) : undefined;
  const lastPlace = on ? rowPlaces.get(table.rows[range.bottom].id) : undefined;
  const rowGrips = useSameNumbers(table.rows.flatMap(({ id }) => [rowPlaces.get(id)?.top ?? 0, rowPlaces.get(id)?.height ?? 0]));
  const columnGrips = useSameNumbers(columnEnds.flatMap((end, k) => [end - widths[k], widths[k]]));
  const withScroll = useAnimatedStyle(() => ({ left: EDGE - scrolled.get() }));
  const bar = TOOLBAR_HEIGHT + TOOLBAR_GAP;
  const over = toolbarAbove && on ? bar : 0;
  const follows = place !== undefined && place.top > TOOLBAR_FOLLOWS;
  const under = on && !toolbarAbove && !follows;
  // With the toolbar over it, a table has no text there that the grips would be in the way of.
  const gripOut = toolbarAbove && !follows ? GRIP_OUT : GRIP_OUT_BY_TEXT;
  const [tall, setTall] = useState(0);
  const room = tall + (under ? bar : 0);
  const tellHeight = useRef(onHeight);
  useLayoutEffect(() => {
    tellHeight.current = onHeight;
  });
  useLayoutEffect(() => {
    if (tall > 0) tellHeight.current(room);
  }, [tall, room]);

  return (
    <View
      ref={container}
      {...forBrowser}
      pointerEvents="box-none"
      accessibilityLabel={`Table with ${table.columns.length} columns and ${table.rows.length} rows`}
      style={[{ paddingTop: over, paddingBottom: under ? bar : 0 }, NO_RING]}
    >
      <ScrollView
        horizontal
        bounces={false}
        showsHorizontalScrollIndicator={WEB}
        keyboardShouldPersistTaps="always"
        nestedScrollEnabled
        ref={scroller}
        scrollEventThrottle={16}
        onScroll={(e) => scrolled.set(e.nativeEvent.contentOffset.x)}
        onLayout={(e) => {
          showing.current = e.nativeEvent.layout.width;
          setTall(Math.ceil(e.nativeEvent.layout.height));
        }}
        // No wider than the table: a tap beside it is the text's.
        style={[{ flexGrow: 0, alignSelf: 'flex-start', maxWidth: '100%' }, WEB ? ({ scrollbarWidth: 'thin', scrollbarColor: `${look.syntax} transparent` } as object) : null]}
        contentContainerStyle={{ padding: EDGE }}
      >
        <View style={{ width: width + (on ? STRIP : 0), paddingBottom: on ? STRIP : 0 }}>
          <View
            ref={grid}
            {...cellsMouse}
            onLayout={(e) => setHeight(Math.round(e.nativeEvent.layout.height))}
            style={{ width, borderRightWidth: 1, borderBottomWidth: 1, borderColor: look.syntax }}
          >
            {table.rows.map((row, k) => {
              const has = on && k >= range.top && k <= range.bottom;
              return (
                <Row
                  key={row.id}
                  row={row}
                  index={k}
                  columns={table.columns}
                  widths={widths}
                  header={table.header}
                  look={look}
                  metrics={metrics}
                  minHeight={Math.max(oneLine, (row.height ?? 0) * unit)}
                  from={has ? range.left : -1}
                  to={has ? range.right : -1}
                  several={has && several}
                  input={k === r && editing ? input : null}
                  onPressCell={pressCell}
                  onHoldCell={longPressCell}
                  onHeight={placeRow}
                />
              );
            })}
          </View>
          {on ? (
            <TableFrame
              drag={drag}
              width={width}
              height={height}
              columnEnds={columnEnds}
              row={lastPlace ? { name: cellName(range.bottom, 0, table.header).replace(/, column.*/, ''), end: lastPlace.top + lastPlace.height } : null}
              look={look}
              onResize={resize}
              onColumn={resizeColumn}
              onRow={resizeRow}
              onAddColumn={() => onChange(insertColumn(table, table.columns.length), { row: r, column: table.columns.length })}
              onAddRow={() => onChange(insertRow(table, table.rows.length), { row: table.rows.length, column: 0 })}
            >
              {several && firstPlace && lastPlace ? (
                <SelectionOutline left={range.left > 0 ? columnEnds[range.left - 1] : 0} top={firstPlace.top} right={columnEnds[range.right]} bottom={lastPlace.top + lastPlace.height} look={look} />
              ) : null}
            </TableFrame>
          ) : null}
          {lastPlace && !editing ? <SelectionDot left={columnEnds[range.right]} top={lastPlace.top + lastPlace.height} look={look} onStart={onDotStart} onMove={onDotMove} /> : null}
        </View>
      </ScrollView>
      {on ? (
        <View pointerEvents="none" style={{ position: 'absolute', left: EDGE, top: over + EDGE }}>
          <DraggedOutline drag={drag} scrolled={scrolled} width={width} height={height} />
        </View>
      ) : null}
      {on ? (
        // As wide as what shows of the table: a wide one's grips go under its edges with their columns.
        <View pointerEvents="box-none" {...columnsMouse} style={{ position: 'absolute', left: 0, right: 0, top: over + EDGE - gripOut, height: gripOut - GRIP_IN, overflow: 'hidden' }}>
          <Animated.View pointerEvents="box-none" style={[{ position: 'absolute', top: 0, width, height: gripOut - GRIP_IN }, withScroll]}>
            <Grips along="columns" places={columnGrips} zone={gripOut - GRIP_IN} from={wholeColumns ? range.left : -1} to={wholeColumns ? range.right : -1} header={table.header} look={look} onPress={pressGrip} onHold={longPressGrip} />
          </Animated.View>
        </View>
      ) : null}
      {on ? (
        <View pointerEvents="box-none" {...rowsMouse} style={{ position: 'absolute', left: EDGE - GRIP_OUT, top: over + EDGE, width: GRIP_OUT - GRIP_IN, height }}>
          <Grips along="rows" places={rowGrips} zone={GRIP_OUT - GRIP_IN} from={wholeRows ? range.top : -1} to={wholeRows ? range.bottom : -1} header={table.header} look={look} onPress={pressGrip} onHold={longPressGrip} />
        </View>
      ) : null}
      {selection ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', left: EDGE, right: 0, ...(under ? { bottom: 0 } : { top: follows ? over + EDGE + place.top - bar : 0 }) }}>
          <TableToolbar
            look={look}
            rows={range.bottom - range.top + 1}
            columns={range.right - range.left + 1}
            all={wholeRows && wholeColumns}
            align={sideOf(table, range)}
            onAll={() => onSelect(selection.from, selection.from, wholeRows && wholeColumns ? undefined : 'all')}
            onAlign={(align) => onChange(alignCells(table, range, align))}
            onStyle={onShortcut ? (key) => void onShortcut(key) : undefined}
            onAction={act}
            onMenu={onMenu}
            onDone={onDone}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Without a selection. */
const NOWHERE: Spot = { row: -1, column: -1 };
const NO_CELLS: CellRange = { top: -1, left: -1, bottom: -1, right: -1 };

/** The outline round the table shows that it has the keys. */
const NO_RING = (WEB ? { outlineStyle: 'none' } : {}) as ViewStyle;

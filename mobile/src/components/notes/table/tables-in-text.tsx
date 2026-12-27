// A formatted text box whose tables can be worked in. The text box keeps room for each table and says
// where that is; the tables (table-editor.tsx) are drawn there, over it. So the note stays one text,
// with one cursor and one undo history, and the text box stays as it is: a cell being written in is a
// place in the note's text, which is how the note's commands, links and voice typing reach it.
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentProps, type ComponentType } from 'react';
import { Keyboard, Platform, Pressable, View, type ViewStyle } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { KEEPS_FOCUS } from '@/components/notes/editor/keep-focus';
import type { GapPlace } from '@/components/notes/editor/markdown-view';
import type { RichEditor } from '@/components/notes/editor/rich-editor';
import { EDGE, TOOLBAR_GAP, TOOLBAR_HEIGHT, useCellMetrics, useSameNumbers } from '@/components/notes/table/metrics';
import { tableClosed, tableOpened, type OpenTable } from '@/components/notes/table/open-table';
import { TableEditor } from '@/components/notes/table/table-editor';
import { cellName } from '@/components/notes/table/table-grid';
import { readSelection, sameRange, selectRange, selectSpots, type SelectedCell, type Spot, type Whole } from '@/components/notes/table/table-selection';
import { confirm } from '@/lib/confirm';
import { cellAt, cellsAt, cellsInNote, noteTables, selectionInNote, typedInCell, withoutTable, withTable, type CellPlace, type NoteTable } from '@/lib/note-tables';
import type { Align, Edit, Selection } from '@/lib/rich-text';
import { alignOf, isOneCell, readCell, writeCell, type Table } from '@/lib/table';

import type { RichEditorHandle } from '../../../../modules/ink-canvas';

type EditorProps = ComponentProps<typeof RichEditor>;

/** The platform's own formatted text box, which can also be a cell's, or keep room for tables. */
export type TextBoxProps = Omit<EditorProps, 'onEdit'> & {
  /** The box is a table's cell: its words have no blocks, sit at a side, and are bold in the header. */
  cell?: { align: Align; bold: boolean };
  /** Keeps this much room (px) for each of the text's tables, which are drawn over it, in place of drawing them. */
  gaps?: readonly number[];
  /** Where that room is. */
  onGaps?: (places: GapPlace[]) => void;
  /** The keyboard's cursor is going into that room (of the table with this number), from the line above or below it. */
  onEnterGap?: (table: number, from: 'above' | 'below') => void;
};

type Active = SelectedCell & {
  table: string;
  /** Where the cursor goes in the cell's words, until the text box has put it there. */
  cursor?: Selection;
};
type Known = { text: string; tables: NoteTable[] };

const WEB = Platform.OS === 'web';
/** Two taps on a cell within this (ms) keep the keyboard where it is. */
const DOUBLE_TAP = 300;
/** Going from one cell's text box to another's, there is none for this long (ms) at most. */
const BETWEEN_BOXES = WEB ? 0 : 250;
/** The page's margin beside the text box (px), whose blank space is the table's too. */
const MARGIN = 20;

/** Blank space doesn't look like a button. */
const NO_HAND = (WEB ? { cursor: 'auto' } : {}) as ViewStyle;

/** The place of a cell by number, while its table, row and column are there. */
function placeOf(tables: readonly NoteTable[], active: Active | null): CellPlace | null {
  if (!active) return null;
  const table = tables.findIndex((t) => t.table.id === active.table);
  const row = tables[table]?.table.rows.findIndex((r) => r.id === active.row) ?? -1;
  const column = tables[table]?.table.columns.findIndex((c) => c.id === active.column) ?? -1;
  return row >= 0 && column >= 0 ? { table, row, column } : null;
}

/** The text box of the cell being written in. */
function CellInput({ Box, text, onGone, ...props }: Omit<TextBoxProps, 'value' | 'ref'> & { Box: ComponentType<TextBoxProps>; text: string; onGone: () => void }) {
  // A phone doesn't say that a box lost the keyboard when it goes away with it.
  const gone = useRef(onGone);
  useLayoutEffect(() => {
    gone.current = onGone;
  });
  useEffect(() => () => gone.current(), []);
  // As typed: the note doesn't keep a space at the end of a cell, and the next word needs it.
  const [draft, setDraft] = useState(text);
  let shown = draft;
  if (readCell(writeCell(draft)) !== text) {
    // Changed otherwise: by a command, or undo.
    shown = text;
    setDraft(text);
  }
  return (
    <Box
      {...props}
      value={shown}
      autoFocus
      onChangeText={(words) => {
        setDraft(words);
        props.onChangeText(words);
      }}
    />
  );
}

export function TextWithTables({ Box, onEdit, ...props }: Omit<TextBoxProps, 'cell' | 'gaps' | 'onGaps' | 'onEnterGap'> & { Box: ComponentType<TextBoxProps>; onEdit: (edit: Edit) => void }) {
  const { value, selection, onChangeText, onSelectionChange, onFocus, onBlur, onShortcut, look, fontSize = 18, lineHeight = 28 / 18, style, testID, ref } = props;

  // The text's tables. Read again when the text changes, unless the change was made here.
  const [known, setKnown] = useState<Known>(() => ({ text: value, tables: noteTables(value) }));
  let now = known;
  if (known.text !== value) {
    now = { text: value, tables: noteTables(value, known.tables) };
    setKnown(now);
  }
  const { tables } = now;
  const [active, setActive] = useState<Active | null>(null);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(new Map());
  const [places, setPlaces] = useState<GapPlace[]>([]);
  const [width, setWidth] = useState(0);

  // The same, for what happens before the screen is drawn again (several keys at once).
  const latest = useRef(now);
  const activeNow = useRef<Active | null>(null);
  useLayoutEffect(() => {
    latest.current = now;
  });
  const box = useRef<RichEditorHandle>(null);
  /** Where the cursor is in the text box, for when it comes back there from a cell. */
  const boxSelection = useRef<Selection>({ start: value.length, end: value.length });
  /** Where it is in the words of the cell being written in. */
  const cellSelection = useRef<Selection | undefined>(undefined);
  /** Which of the text boxes has the keyboard. */
  const focused = useRef<'text' | 'cell' | null>(null);
  /** The table's menu, or the question before deleting it, has the cursor. */
  const held = useRef({ menu: false, question: false });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const working = useRef<OpenTable>({ leave: () => {}, finish: () => {} });
  useEffect(() => {
    const mine = working.current;
    return () => tableClosed(mine);
  }, []);

  function activate(next: Active | null) {
    if (next) tableOpened(working.current);
    else {
      held.current.menu = false;
      tableClosed(working.current);
    }
    activeNow.current = next;
    setActive(next);
  }

  function remember(text: string, next: NoteTable[]) {
    latest.current = { text, tables: next };
    setKnown(latest.current);
  }

  /** The selected cells as a selection of the note's text; of one cell, `words` of it, or all of them. */
  function selectionOf(next: Active, words?: Selection): Selection | null {
    const { text, tables: found } = latest.current;
    const table = found.findIndex((t) => t.table.id === next.table);
    const range = table < 0 ? undefined : readSelection(found[table].table, next)?.range;
    if (!range) return null;
    return isOneCell(range) ? selectionInNote(text, found, { table, row: range.top, column: range.left }, words) : cellsInNote(text, found, { table, range });
  }

  /** Tells the note where its cursor is: in a cell's words, or all of the selected cells'. */
  function tellSelection(next: Active, words?: Selection) {
    cellSelection.current = words;
    const at = selectionOf(next, words);
    if (at) onSelectionChange?.({ nativeEvent: { selection: at } });
  }

  // A command or undo put the cursor in a table: that cell is selected, or written in if one was
  // being written in; or several cells are. Anywhere else, the cursor goes to the text box, as it
  // does without tables.
  const inCell = selection ? (cellAt(now.text, tables, selection) ?? cellsAt(now.text, tables, selection)) : null;
  const applied = useRef<Selection | undefined>(undefined);
  useLayoutEffect(() => {
    if (!selection || applied.current === selection) return;
    applied.current = selection;
    const was = activeNow.current;
    const cell = cellAt(latest.current.text, latest.current.tables, selection);
    const cells = cell ? null : cellsAt(latest.current.text, latest.current.tables, selection);
    if (cells) {
      const { table } = latest.current.tables[cells.table];
      const had = was?.table === table.id ? readSelection(table, was) : null;
      // The same cells as before stay selected from the same one.
      activate(was && had && sameRange(had.range, cells.range) ? was : { table: table.id, ...selectRange(table, cells.range) });
      cellSelection.current = undefined;
      onSelectionChange?.({ nativeEvent: { selection } });
      return;
    }
    if (!cell) {
      if (was?.editing) void box.current?.focus();
      if (was) activate(null);
      return;
    }
    const { id, rows, columns } = latest.current.tables[cell.place.table].table;
    // From the text, writing goes on in the cell. After Done, an undo only shows what it changed.
    const editing = was ? was.editing : focused.current === 'text';
    activate({ table: id, row: rows[cell.place.row].id, column: columns[cell.place.column].id, editing, cursor: editing ? cell.words : undefined });
    cellSelection.current = editing ? cell.words : undefined;
    // The note's cursor is there now; from here on it goes where the student puts it.
    onSelectionChange?.({ nativeEvent: { selection } });
  });

  // On a phone, the keyboard coming up for something else (the title) ends the table's selection.
  useEffect(() => {
    if (WEB) return;
    const sub = Keyboard.addListener('keyboardDidShow', () => {
      if (activeNow.current && !activeNow.current.editing && !focused.current) activate(null);
    });
    return () => sub.remove();
  }, []);

  useImperativeHandle(ref, (): RichEditorHandle => ({ focus: async () => box.current?.focus(), blur: async () => box.current?.blur() }), []);

  // --- What the tables do ---

  function onCell(table: string, row: string, column: string, write = false, add = '') {
    const was = activeNow.current;
    // With several cells selected, a tap on one selects only that one.
    const again = was?.table === table && was.row === row && was.column === column && !was.to;
    // A second tap writes in the cell; while one is written in, a tap goes on in another.
    const byKeys = write || add !== '';
    const editing = byKeys || (again ? !was.editing : was?.editing === true);
    const next: Active = { table, row, column, editing };
    const place = placeOf(latest.current.tables, next);
    if (!place) return;
    if (add) typed(place, latest.current.tables[place.table].table.rows[place.row].cells[place.column].text + add);
    if (editing) {
      const { length } = latest.current.tables[place.table].table.rows[place.row].cells[place.column].text;
      next.cursor = { start: length, end: length };
    }
    activate(next);
    tellSelection(next, next.cursor);
    clearTimeout(timer.current);
    if (!editing) putKeyboardDown();
  }

  /** Nothing is written in: a phone's keyboard goes, unless a second tap follows. */
  function putKeyboardDown() {
    if (WEB) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (activeNow.current && !activeNow.current.editing) void box.current?.blur();
    }, DOUBLE_TAP);
  }

  /** Done with the table: nothing of it is selected, and no text box has the cursor. */
  function finish() {
    if (!activeNow.current) return;
    clearTimeout(timer.current);
    activate(null);
    if (WEB) (document.activeElement as HTMLElement | null)?.blur();
    else void box.current?.blur();
    onSelectionChange?.({ nativeEvent: { selection: boxSelection.current } });
  }

  useLayoutEffect(() => {
    working.current.leave = () => activate(null);
    working.current.finish = finish;
  });

  /** Several cells of a table were selected, or only one again. */
  function onSelect(id: string, from: Spot, to: Spot, whole?: Whole) {
    const table = latest.current.tables.find((t) => t.table.id === id)?.table;
    if (!table) return;
    const next: Active = { table: id, ...selectSpots(table, from, to, whole) };
    activate(next);
    tellSelection(next);
    putKeyboardDown();
  }

  /** Typing in the text box. A table typed there (Enter after "| a | b |") goes on in its new row. */
  function typedInText(text: string) {
    const before = latest.current.tables;
    const next = noteTables(text, before);
    remember(text, next);
    onChangeText(text);
    if (next.length !== before.length + 1) return;
    const made = next.find((t) => !before.some((old) => old.table.id === t.table.id))?.table;
    if (made?.rows.length === 2 && made.rows[1].cells.every((cell) => !cell.text) && made.rows[0].cells.some((cell) => cell.text)) {
      onCell(made.id, made.rows[1].id, made.columns[0].id, true);
    }
  }

  function typed(place: CellPlace, words: string) {
    const next = typedInCell(latest.current.text, latest.current.tables, place, words);
    remember(next.text, next.tables);
    onChangeText(next.text);
  }

  /** A table's rows, columns, sides or sizes changed: one step to undo. */
  function change(id: string, table: Table, at?: Spot) {
    const { text, tables: before } = latest.current;
    const k = before.findIndex((t) => t.table.id === id);
    const was = activeNow.current;
    if (k < 0 || !was) return;
    const next = withTable(text, before[k], table);
    remember(next, noteTables(next, before.map((t, n) => (n === k ? { ...t, table } : t))));
    const place = at ? { table: k, ...at } : placeOf(latest.current.tables, was);
    if (!place) return;
    const cell = latest.current.tables[k].table.rows[place.row].cells[place.column];
    const words = at ? (was.editing ? { start: cell.text.length, end: cell.text.length } : undefined) : cellSelection.current;
    const selected: Active = {
      table: id,
      row: latest.current.tables[k].table.rows[place.row].id,
      column: latest.current.tables[k].table.columns[place.column].id,
      editing: was.editing,
      cursor: was.editing ? words : undefined,
      to: at ? undefined : was.to,
    };
    activate(selected);
    cellSelection.current = words;
    onEdit({ text: next, selection: selectionOf(selected, words) ?? boxSelection.current });
  }

  async function deleteTable(id: string) {
    held.current.question = true;
    const yes = await confirm('Delete this table?', 'The table and everything written in it are deleted from the note.');
    held.current.question = false;
    const at = latest.current.tables.find((t) => t.table.id === id);
    if (!yes || !at) return;
    const edit = withoutTable(latest.current.text, at);
    activate(null);
    onEdit(edit);
  }

  /** From a table's first or last row to the line above or below it, making one where the note has none. */
  function leave(id: string, to: 'above' | 'below') {
    const { text } = latest.current;
    const at = latest.current.tables.find((t) => t.table.id === id);
    if (!at) return;
    if (to === 'above') {
      const cursor = Math.max(0, at.start - 1);
      onEdit({ text: at.start === 0 ? `\n${text}` : text, selection: { start: cursor, end: cursor } });
    } else {
      const cursor = at.end + 1;
      onEdit({ text: at.end === text.length ? `${text}\n` : text, selection: { start: cursor, end: cursor } });
    }
  }

  // --- The text box ---

  /** A text box lost the keyboard. Unless another of them has it now, the student stopped writing. */
  function onBoxBlur(from: 'text' | 'cell', then?: () => void) {
    if (focused.current === from) focused.current = null;
    setTimeout(() => {
      if (focused.current) return;
      onBlur?.();
      then?.();
    }, BETWEEN_BOXES);
  }

  function onBoxFocus() {
    focused.current = 'text';
    activate(null);
    onSelectionChange?.({ nativeEvent: { selection: boxSelection.current } });
    onFocus?.();
    // Under a table at the note's end there is no line yet for the cursor to be on.
    const { text, tables: found } = latest.current;
    if (found.at(-1)?.end === text.length) onEdit({ text: `${text}\n`, selection: { start: text.length + 1, end: text.length + 1 } });
  }

  function onCellBlur({ row, column }: Active) {
    onBoxBlur('cell', () => {
      const left = activeNow.current;
      if (!left?.editing || left.row !== row || left.column !== column) return;
      // Another window: the cursor is back when this one is.
      if (WEB && !document.hasFocus()) return;
      activate({ ...left, editing: false, cursor: undefined });
    });
  }

  const metrics = useCellMetrics(fontSize, lineHeight);
  const guess = (t: NoteTable) => EDGE * 2 + 1 + t.table.rows.length * (metrics.lineHeight + metrics.padY * 2 + 1);
  const gaps = useSameNumbers(tables.map((t) => heights.get(t.table.id) ?? guess(t)));
  const activePlace = placeOf(tables, active);
  const activeGap = activePlace ? places[activePlace.table] : undefined;
  /** Nothing is written under the table: all of the space there is blank. */
  const last = activePlace !== null && !now.text.slice(tables[activePlace.table].end).trim();

  return (
    <View style={style} testID={testID} onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}>
      <Box
        {...props}
        ref={box}
        style={undefined}
        testID={undefined}
        gaps={gaps}
        onChangeText={typedInText}
        onGaps={setPlaces}
        onEnterGap={(k, from) => {
          const table = tables[k]?.table;
          if (table) onCell(table.id, table.rows[from === 'above' ? 0 : table.rows.length - 1].id, table.columns[0].id);
        }}
        selection={inCell ? undefined : selection}
        onSelectionChange={(e) => {
          boxSelection.current = e.nativeEvent.selection;
          // The text changing in a cell moves the box's cursor too, but the note's is in the cell.
          if (!activeNow.current) onSelectionChange?.(e);
        }}
        onFocus={onBoxFocus}
        onBlur={() => onBoxBlur('text')}
      />
      {activePlace && activeGap ? (
        // Blank space beside the table, and under it to the end of the text box: a tap there finishes it.
        <Pressable
          {...KEEPS_FOCUS}
          onPress={finish}
          accessible={false}
          tabIndex={-1}
          testID="table-blank"
          style={[
            { position: 'absolute', zIndex: 1, left: -MARGIN, right: -MARGIN, top: activeGap.top, ...(last ? { bottom: 0 } : { height: gaps[activePlace.table] }) },
            NO_HAND,
          ]}
        />
      ) : null}
      {tables.map(({ table }, k) => {
        const place = places[k];
        if (!place || width === 0) return null;
        const at = activePlace?.table === k ? activePlace : null;
        const above = place.top >= TOOLBAR_HEIGHT + TOOLBAR_GAP;
        return (
          <GestureHandlerRootView
            key={table.id}
            pointerEvents="box-none"
            style={{
              position: 'absolute',
              top: place.top - (at && above ? TOOLBAR_HEIGHT + TOOLBAR_GAP : 0),
              left: place.left - EDGE,
              right: -EDGE,
              zIndex: at ? 2 : 1,
            }}
          >
            <TableEditor
              table={table}
              selected={at ? active : null}
              look={look}
              metrics={metrics}
              available={width - place.left - 1}
              toolbarAbove={above}
              onCell={(row, column, write, add) => onCell(table.id, row, column, write, add)}
              onSelect={(from, to, whole) => onSelect(table.id, from, to, whole)}
              onChange={(next, cell) => change(table.id, next, cell)}
              onDelete={() => void deleteTable(table.id)}
              onDone={finish}
              onLeave={(to) => leave(table.id, to)}
              onHold={(open) => {
                held.current.menu = open;
                const was = activeNow.current;
                if (open && was?.editing) activate({ ...was, editing: false, cursor: undefined });
              }}
              onAway={() => {
                if (!held.current.menu && !held.current.question && activeNow.current?.table === table.id) activate(null);
              }}
              onShortcut={onShortcut}
              onHeight={(height) => setHeights((was) => (was.get(table.id) === height ? was : new Map(was).set(table.id, height)))}
              input={
                at && active?.editing ? (
                  <CellInput
                    key={`${active.row} ${active.column}`}
                    Box={Box}
                    text={table.rows[at.row].cells[at.column].text}
                    cell={{ align: alignOf(table, at.row, at.column), bold: table.header && at.row === 0 }}
                    look={look}
                    textColor={props.textColor}
                    fontSize={fontSize}
                    lineHeight={props.lineHeight}
                    fontFamily={props.fontFamily}
                    minHeight={metrics.lineHeight}
                    selection={active.cursor}
                    accessibilityLabel={cellName(at.row, at.column, table.header)}
                    // A phone's events can come after the next cell was tapped: they are this cell's all the same.
                    onChangeText={(words) => {
                      const cell = placeOf(latest.current.tables, active);
                      if (cell) typed(cell, words);
                    }}
                    onSelectionChange={(e) => {
                      const was = activeNow.current;
                      const cell = placeOf(latest.current.tables, active);
                      if (!cell || was?.row !== active.row || was.column !== active.column) return;
                      if (was.cursor) activate({ ...was, cursor: undefined });
                      tellSelection(active, e.nativeEvent.selection);
                    }}
                    onFocus={() => {
                      focused.current = 'cell';
                      onFocus?.();
                    }}
                    onBlur={() => onCellBlur(active)}
                    onGone={() => onBoxBlur('cell')}
                    onShortcut={onShortcut}
                  />
                ) : null
              }
            />
          </GestureHandlerRootView>
        );
      })}
    </View>
  );
}

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet } from 'react-native';

import { LIGHT_LOOK } from '@/components/notes/editor/look';
import { finishTable } from '@/components/notes/table/open-table';
import { openDialog, toast } from '@/lib/dialogs';
import { commandById } from '@/lib/editor-commands';
import { liveInline } from '@/lib/live-markdown';
import { noteTables } from '@/lib/note-tables';

jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/lib/dialogs', () => ({ ...jest.requireActual('@/lib/dialogs'), openDialog: jest.fn(() => Promise.resolve(true)), toast: jest.fn() }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)) }));
jest.mock('@/data/settings', () => ({
  ...jest.requireActual('@/data/settings'),
  getSetting: jest.fn(() => Promise.resolve(null)),
  setSetting: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/lib/live-markdown', () => {
  const actual = jest.requireActual<typeof import('@/lib/live-markdown')>('@/lib/live-markdown');
  return { ...actual, liveInline: jest.fn(actual.liveInline) };
});
// The screen isn't laid out here: the toolbar is near its top left.
jest.mock('@/components/notes/table/metrics', () => ({
  ...jest.requireActual('@/components/notes/table/metrics'),
  whereOnScreen: (_view: unknown, tell: (x: number, y: number, height: number) => void) => tell(20, 60, 48),
}));
// The gestures can't be performed here, so a handle's or line's are kept on it, for the tests to call.
jest.mock('react-native-gesture-handler', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    GestureHandlerRootView: View,
    GestureDetector: ({ gesture, children }: { gesture: object; children: React.ReactElement<object> }) => React.cloneElement(children, { gesture } as object),
    usePanGesture: (config: object) => config,
  };
});
// A build whose formatted text box can keep room for tables: a stand-in for each box on the screen, by its label.
jest.mock('expo', () => {
  const { Component } = jest.requireActual('react');
  const boxes = new Map<string, Record<string, unknown>>();
  const calls: string[] = [];
  class FakeBox extends Component<Record<string, unknown>> {
    focus = () => Promise.resolve(void calls.push(`focus ${this.props.accessibilityLabel}`));
    blur = () => Promise.resolve(void calls.push(`blur ${this.props.accessibilityLabel}`));
    componentWillUnmount() {
      boxes.delete(this.props.accessibilityLabel as string);
    }
    render() {
      boxes.set(this.props.accessibilityLabel as string, this.props);
      return null;
    }
  }
  return {
    ...jest.requireActual('expo'),
    requireOptionalNativeModule: (name: string) => (name === 'RichEditor' ? { blurFocused: () => Promise.resolve(), tableGaps: 1 } : null),
    requireNativeView: () => FakeBox,
    fakeBoxes: boxes,
    fakeCalls: calls,
  };
});

// The box is only on Android, so Android is set before the modules are required.
Object.defineProperty(Platform, 'OS', { get: () => 'android' });
/* eslint-disable @typescript-eslint/no-require-imports */
const { RichEditor } = require('@/components/notes/editor/rich-editor') as typeof import('@/components/notes/editor/rich-editor');
const { useCommandBar } = require('@/components/notes/editor/use-command-bar') as typeof import('@/components/notes/editor/use-command-bar');
const { useRichTextEditor } = require('@/components/ui/rich-text-input') as typeof import('@/components/ui/rich-text-input');
const { fakeBoxes: boxes, fakeCalls: calls } = require('expo') as { fakeBoxes: Map<string, Record<string, unknown>>; fakeCalls: string[] };
/* eslint-enable @typescript-eslint/no-require-imports */

const TABLE = '| Name | Mark |\n|---|---|\n| Asha | 7 |\n| Ravi | 9 |';
const NOTE = `Top\n\n${TABLE}\n\nEnd`;
let note = '';

/** A note as its screen keeps it: the text, undo, and the toolbar's commands. */
function Note({ start }: { start: string }) {
  const [text, setText] = useState(start);
  const keep = (next: string) => {
    note = next;
    setText(next);
  };
  const editor = useRichTextEditor({ value: text, onChangeText: keep, label: 'Note', voice: 'note', marks: true, noteId: null });
  const bar = useCommandBar({ editor, onAction: () => {} });
  const { value, selection, onSelectionChange, onFocus } = editor.inputProps;
  return (
    <>
      <RichEditor {...{ value, selection, onSelectionChange, onFocus }} onShortcut={editor.shortcut} onChangeText={bar.type} onEdit={editor.applyEdit} look={LIGHT_LOOK} accessibilityLabel="Note" testID="note" />
      <Pressable accessibilityLabel="Undo" onPress={editor.undo} />
      <Pressable accessibilityLabel="Redo" onPress={editor.redo} />
      <Pressable accessibilityLabel="Bold" onPress={() => editor.shortcut('bold')} />
      {bar.open ? <Pressable accessibilityLabel={`The ${bar.open} menu`} /> : null}
      {['h1', 'divider'].map((id) => (
        <Pressable key={id} accessibilityLabel={id} onPress={() => bar.run(commandById(id)!)} />
      ))}
    </>
  );
}

type Handler = (event: { nativeEvent: Record<string, unknown> }) => void;
const send = (label: string, name: string, nativeEvent: Record<string, unknown> = {}) => act(() => (boxes.get(label)![name] as Handler)({ nativeEvent }));
const changes = new Map<string, number>();
/** Typing in a text box: its new words, and the cursor after them. */
async function type(label: string, text: string) {
  changes.set(label, (changes.get(label) ?? 0) + 1);
  await send(label, 'onChangeText', { text, eventCount: changes.get(label) });
  if (boxes.has(label)) await send(label, 'onSelectionChange', { start: text.length, end: text.length });
}
const press = (label: string | RegExp) => fireEvent.press(screen.getByLabelText(label));
const cell = (words: string) => screen.getByLabelText(new RegExp(`: ${words}$`));
const layout = (width: number, height: number, y = 0) => ({ nativeEvent: { layout: { x: 0, y, width, height } } });
async function open(start = NOTE) {
  changes.clear();
  note = start;
  await render(<Note start={start} />);
  await fireEvent(screen.getByTestId('note'), 'layout', layout(400, 600));
  await send('Note', 'onTableGaps', { places: noteTables(start).map((_, k) => ({ top: 100 + k * 300, left: 0 })) });
}
async function menu(item: string) {
  await press('Table options');
  await press(item);
}
const table = () => note.split('\n').filter((line) => line.startsWith('|')).join('\n');

beforeEach(() => {
  calls.length = 0;
  jest.mocked(openDialog).mockClear();
});

describe('a table in a note', () => {
  it('is drawn over the room the text box keeps for it', async () => {
    await open();
    expect(boxes.get('Note')).toMatchObject({ value: NOTE, tableGaps: [expect.any(Number)] });
    expect(screen.getByLabelText('Table with 2 columns and 3 rows')).toBeTruthy();
    expect(screen.getByLabelText('Column 1 heading: Name')).toBeTruthy();
    expect(screen.getByLabelText('Row 2, column 2: 9')).toBeTruthy();
    // Nothing round it until it is selected.
    expect(screen.queryByTestId('table-toolbar')).toBeNull();
    expect(screen.queryAllByTestId('table-handle')).toHaveLength(0);
    expect(screen.queryByLabelText('Add a column')).toBeNull();
  });

  it('shows its toolbar, outline and "+" areas once a cell is tapped, and hides them for the text', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    expect(screen.getByTestId('table-toolbar')).toBeTruthy();
    expect(screen.getAllByTestId('table-handle')).toHaveLength(8);
    expect(screen.getAllByLabelText(/^Add a (column|row)$/)).toHaveLength(2);
    expect(cell('Asha').props.accessibilityState).toEqual({ selected: true });
    // One tap doesn't start writing.
    expect([...boxes.keys()]).toEqual(['Note']);
    await send('Note', 'onFocusChange', { focused: true });
    expect(screen.queryByTestId('table-toolbar')).toBeNull();
  });
});

describe('writing in a cell', () => {
  it('starts with a second tap, the cursor after its words', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await fireEvent.press(cell('Asha'));
    expect(boxes.get('Row 1, column 1')).toMatchObject({ value: 'Asha', selection: { start: 4, end: 4 }, autoFocus: true, cellAlign: 0, cellBold: false });
  });

  it('changes only that cell of the note, with lines, bars and spaces as typed', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await fireEvent.press(cell('Asha'));
    await type('Row 1, column 1', 'Asha ');
    // The note keeps no space at a cell's end, but the box does.
    expect(note).toBe(NOTE);
    expect(boxes.get('Row 1, column 1')!.value).toBe('Asha ');
    await type('Row 1, column 1', 'Asha K|\nRoll 4');
    expect(note).toBe(NOTE.replace('Asha', 'Asha K\\|<br>Roll 4'));
    await fireEvent.press(cell('9'));
    expect(boxes.get('Row 2, column 2')).toMatchObject({ value: '9' });
    expect(boxes.has('Row 1, column 1')).toBe(false);
  });

  it('is where the note’s commands work, and undo', async () => {
    await open();
    await fireEvent.press(cell('Ravi'));
    await press('Bold');
    expect(note).toBe(NOTE.replace('Ravi', '**Ravi**'));
    await press('Undo');
    expect(note).toBe(NOTE);
    await press('Redo');
    expect(note).toBe(NOTE.replace('Ravi', '**Ravi**'));
  });

  it('opens a menu for its sign after a space, which the cell doesn’t keep at its end', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await fireEvent.press(cell('Asha'));
    await type('Row 1, column 1', 'Asha ');
    await type('Row 1, column 1', 'Asha /');
    expect(screen.getByLabelText('The format menu')).toBeTruthy();
    // The command takes the sign away; a line goes under the table.
    await press('divider');
    expect(note).toMatch(/\| Asha +\| 7 \|\n\| Ravi \| 9 \|\n+---\n/);
  });

  it('says so when a command can’t be used there, and changes nothing', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await press('h1');
    expect(toast).toHaveBeenCalledWith('That can’t be used inside a table');
    expect(note).toBe(NOTE);
  });

  it('goes on in the new row of a table typed by hand', async () => {
    await open('Top');
    await type('Note', '| a | b |\n| | |');
    await send('Note', 'onTableGaps', { places: [{ top: 0, left: 0 }] });
    expect(boxes.has('Row 2, column 1')).toBe(true);
    await type('Row 2, column 1', 'x');
    expect(note).toBe('| a | b |\n| x | |');
  });
});

describe('the table’s rows and columns', () => {
  it.each([
    ['Add column left', '| | Name | Mark |\n|---|---|---|\n| | Asha | 7 |\n| | Ravi | 9 |'],
    ['Add column right', '| Name | | Mark |\n|---|---|---|\n| Asha | | 7 |\n| Ravi | | 9 |'],
    ['Add row above', '| Name | Mark |\n|---|---|\n| | |\n| Asha | 7 |\n| Ravi | 9 |'],
    ['Add row below', '| Name | Mark |\n|---|---|\n| Asha | 7 |\n| | |\n| Ravi | 9 |'],
    ['Delete column', '| Mark |\n|---|\n| 7 |\n| 9 |'],
    ['Delete row', '| Name | Mark |\n|---|---|\n| Ravi | 9 |'],
  ])('%s works from the selected cell, and is undone in one step', async (item, after) => {
    await open();
    await fireEvent.press(cell('Asha'));
    await menu(item);
    expect(table()).toBe(after);
    expect(screen.getByTestId('table-toolbar')).toBeTruthy();
    await press('Undo');
    expect(note).toBe(NOTE);
  });

  it('grow with the "+" areas, any number of times', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await press('Add a column');
    await press('Add a column');
    await press('Add a row');
    expect(table()).toBe('| Name | Mark | | |\n|---|---|---|---|\n| Asha | 7 | | |\n| Ravi | 9 | | |\n| | | | |');
  });

  it('are deleted with the table only after a question', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    jest.mocked(openDialog).mockResolvedValueOnce(false);
    await press('Delete table');
    expect(openDialog).toHaveBeenCalledWith(expect.objectContaining({ kind: 'danger', title: 'Delete this table?' }));
    expect(note).toBe(NOTE);
    await press('Delete table');
    expect(note).toBe('Top\n\nEnd');
    expect(screen.queryByTestId('table-toolbar')).toBeNull();
    await press('Undo');
    expect(note).toBe(NOTE);
  });

  it('ask too when the last column is deleted', async () => {
    await open('| a |\n| b |');
    await fireEvent.press(cell('b'));
    await menu('Delete column');
    expect(openDialog).toHaveBeenCalledTimes(1);
    expect(note).toBe('');
  });
});

describe('how a table looks', () => {
  it('has each cell at its own side, a heading with its column', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await press('Align center');
    expect(table()).toBe('| Name | Mark |\n|---|---|\n| Asha | 7 |\n|:-:|---|\n| Ravi | 9 |');
    expect(screen.getByLabelText('Align center').props.accessibilityState).toEqual({ selected: true });
    await fireEvent.press(cell('Mark'));
    await press('Align right');
    expect(table().split('\n')[1]).toBe('|---|--:|');
  });

  it('gets a column’s width from the line after it, by touch or a screen reader, and keeps it when opened again', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    const line = () => screen.getByLabelText('Width of column 1');
    const width = () => (StyleSheet.flatten(cell('Asha').props.style) as { width: number }).width;
    const before = width();
    type Pan = { onUpdate: (e: object) => void; onDeactivate: (e: object) => void; onFinalize: () => void };
    const pan = () => (line().props as { gesture: Pan }).gesture;
    await act(() => {
      pan().onUpdate({ translationX: 45, translationY: 0 });
      // Nothing of the note changes until the finger lifts.
      expect(note).toBe(NOTE);
      pan().onDeactivate({ translationX: 45, translationY: 0, canceled: false });
      pan().onFinalize();
    });
    expect(Math.abs(width() - before - 45)).toBeLessThanOrEqual(9);
    const wide = width();
    await fireEvent(line(), 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
    expect(width()).toBeGreaterThan(wide);
    // Another day.
    const saved = note;
    const last = width();
    await open(saved);
    expect(width()).toBe(last);
    expect(note).toBe(saved);
  });

  it('grows both ways from a corner handle, in one step to undo', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    // How tall the table and its rows are drawn.
    const rows = ['Name', 'Asha', 'Ravi'].map((words) => cell(words).parent!);
    for (const [k, row] of rows.entries()) await fireEvent(row, 'layout', layout(200, 45, k * 45));
    await fireEvent(rows[0].parent!, 'layout', layout(200, 135));
    const corner = screen.getAllByTestId('table-handle')[7].props as unknown as { gesture: { onDeactivate: (e: object) => void } };
    await act(() => corner.gesture.onDeactivate({ translationX: 60, translationY: 90, canceled: false }));
    expect(table()).toMatch(/^\| Name \| Mark \|\n\|-+ \|-+ \|\n/);
    // Under each row its height.
    expect(table().split('\n').filter((l) => /^\|-+ \|---\|$/.test(l))).toHaveLength(3);
    await press('Undo');
    expect(note).toBe(NOTE);
  });
});

describe('several cells', () => {
  /** The words of the selected cells. */
  const selected = () =>
    screen
      .getAllByLabelText(/^(Column \d heading|Row \d, column \d)/)
      .filter((one) => (one.props.accessibilityState as { selected: boolean }).selected)
      .map((one) => (one.props.accessibilityLabel as string).replace(/^[^:]*: /, ''));
  const hold = (words: string) => fireEvent(cell(words), 'longPress');
  /** How tall the table's rows are drawn: 45 each. */
  async function layRows() {
    const rows = ['Name', 'Asha', 'Ravi'].map((words) => cell(words).parent!);
    for (const [k, row] of rows.entries()) await fireEvent(row, 'layout', layout(200, 45, k * 45));
  }

  it('are all selected with one tap, and put at a side together, in one step to undo', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await press('Select all cells');
    // Pressed again: the cell it was.
    await press('Select all cells');
    expect(selected()).toEqual(['Asha']);
    await press('Select all cells');
    expect(selected()).toEqual(['Name', 'Mark', 'Asha', '7', 'Ravi', '9']);
    expect(screen.getByLabelText('Select all cells').props.accessibilityState).toEqual({ selected: true });
    await press('Align center');
    expect(table()).toBe('| Name | Mark |\n|:-:|:-:|\n| Asha | 7 |\n| Ravi | 9 |');
    // Still selected, for the next change.
    expect(selected()).toHaveLength(6);
    expect(screen.getByLabelText('Align center').props.accessibilityState).toEqual({ selected: true });
    await press('Align right');
    expect(table().split('\n')[1]).toBe('|--:|--:|');
    await press('Undo');
    expect(table().split('\n')[1]).toBe('|:-:|:-:|');
    await press('Undo');
    expect(note).toBe(NOTE);
  });

  it('are a row or a column by its grip, or by the menu', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await press('Select row 2');
    expect(selected()).toEqual(['Ravi', '9']);
    await press('Align right');
    expect(table()).toBe('| Name | Mark |\n|---|---|\n| Asha | 7 |\n| Ravi | 9 |\n|--:|--:|');
    await press('Select column 2');
    expect(selected()).toEqual(['Mark', '7', '9']);
    expect(screen.getByLabelText('Select column 2').props.accessibilityState).toEqual({ selected: true });
    // The heading row has a grip too.
    await press('Select the heading row');
    expect(selected()).toEqual(['Name', 'Mark']);
    await fireEvent.press(cell('7'));
    expect(selected()).toEqual(['7']);
    await menu('Select column');
    expect(selected()).toEqual(['Mark', '7', '9']);
    await fireEvent.press(cell('7'));
    await menu('Select row');
    expect(selected()).toEqual(['Asha', '7']);
  });

  it('go on to a cell, row or column that is held down', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await hold('9');
    expect(selected()).toEqual(['Asha', '7', 'Ravi', '9']);
    // Back over the heading, from the same cell.
    await hold('Mark');
    expect(selected()).toEqual(['Name', 'Mark', 'Asha', '7']);
    await press('Select row 1');
    await fireEvent(screen.getByLabelText('Select row 2'), 'longPress');
    expect(selected()).toEqual(['Asha', '7', 'Ravi', '9']);
    // A tap is for one cell again, also on one that was selected; and the next one writes in it.
    await fireEvent.press(cell('Asha'));
    expect(selected()).toEqual(['Asha']);
    await fireEvent.press(cell('Asha'));
    expect(boxes.has('Row 1, column 1')).toBe(true);
  });

  it('follow the dot at the selection’s corner', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await layRows();
    const width = (StyleSheet.flatten(cell('Asha').props.style) as { width: number }).width;
    type Pan = { onActivate: () => void; onUpdate: (e: object) => void };
    const pan = () => (screen.getByTestId('table-dot').props as unknown as { gesture: Pan }).gesture;
    const { onActivate, onUpdate } = pan();
    await act(() => onActivate());
    // A finger is never quite still.
    await act(() => onUpdate({ translationX: 10, translationY: -6 }));
    expect(selected()).toEqual(['Asha']);
    await act(() => onUpdate({ translationX: 10, translationY: 40 }));
    expect(selected()).toEqual(['Asha', 'Ravi']);
    await act(() => onUpdate({ translationX: width, translationY: 40 }));
    expect(selected()).toEqual(['Asha', '7', 'Ravi', '9']);
    await act(() => onUpdate({ translationX: 0, translationY: -60 }));
    expect(selected()).toEqual(['Name', 'Asha']);
    // A row taken by its grip stays whole.
    await press('Select row 1');
    await act(() => pan().onActivate());
    await act(() => pan().onUpdate({ translationX: -width, translationY: 40 }));
    expect(selected()).toEqual(['Asha', '7', 'Ravi', '9']);
  });

  it('get a style in every one of them, and lose it again', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await press('Select all cells');
    await press('Bold');
    expect(table()).toBe('| **Name** | **Mark** |\n|---|---|\n| **Asha** | **7** |\n| **Ravi** | **9** |');
    expect(screen.getByLabelText('Select all cells').props.accessibilityState).toEqual({ selected: true });
    await press('Bold');
    expect(note).toBe(NOTE);
    // From the table's own menu, for a phone, where the note's toolbar is there only with the keyboard.
    await press('Table options');
    await press('Italic');
    expect(table()).toContain('| *Asha* | *7* |');
  });

  it('are copied, cleared and deleted together', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await hold('9');
    await menu('Copy text');
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith('Asha\t7\nRavi\t9');
    expect(note).toBe(NOTE);
    await menu('Clear text');
    expect(table()).toBe('| Name | Mark |\n|---|---|\n| | |\n| | |');
    await press('Undo');
    expect(note).toBe(NOTE);
    expect(selected()).toEqual(['Asha', '7', 'Ravi', '9']);
    await menu('Delete 2 rows');
    expect(table()).toBe('| Name | Mark |\n|---|---|');
    await press('Undo');
    await menu('Delete 2 columns');
    // That is the whole table, so it asks.
    expect(openDialog).toHaveBeenCalledTimes(1);
  });

  it('get a new row or column beside all of them', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await hold('Ravi');
    await menu('Add row above');
    expect(table()).toBe('| Name | Mark |\n|---|---|\n| | |\n| Asha | 7 |\n| Ravi | 9 |');
    await press('Undo');
    await menu('Add row below');
    expect(table()).toBe('| Name | Mark |\n|---|---|\n| Asha | 7 |\n| Ravi | 9 |\n| | |');
  });

  it('put a phone’s keyboard down, also from the middle of writing', async () => {
    jest.useFakeTimers();
    try {
      await open();
      await fireEvent.press(cell('Asha'));
      await fireEvent.press(cell('Asha'));
      calls.length = 0;
      await press('Select all cells');
      expect([...boxes.keys()]).toEqual(['Note']);
      await act(() => jest.advanceTimersByTime(1000));
      expect(calls).toContain('blur Note');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('done with a table', () => {
  const done = () => {
    expect(screen.queryByTestId('table-toolbar')).toBeNull();
    expect(screen.queryAllByTestId('table-handle')).toHaveLength(0);
    expect([...boxes.keys()]).toEqual(['Note']);
    expect(note).toBe(NOTE);
  };

  it('is a button of its toolbar, which puts the keyboard down too', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await fireEvent.press(cell('Asha'));
    expect(boxes.has('Row 1, column 1')).toBe(true);
    calls.length = 0;
    await press('Done');
    done();
    expect(calls).toContain('blur Note');
    // One tap selects a cell again, and doesn't write in it.
    await fireEvent.press(cell('Asha'));
    expect(screen.getByTestId('table-toolbar')).toBeTruthy();
    expect([...boxes.keys()]).toEqual(['Note']);
  });

  it('is a tap on the blank space beside it, or on the rest of the page', async () => {
    await open();
    expect(screen.queryByTestId('table-blank')).toBeNull();
    await fireEvent.press(cell('Asha'));
    // Text is written under it: only the space beside the table is blank.
    expect(StyleSheet.flatten(screen.getByTestId('table-blank').props.style)).toMatchObject({ top: 100, height: expect.any(Number) });
    await fireEvent.press(screen.getByTestId('table-blank'));
    done();
    await fireEvent.press(cell('Asha'));
    await press('Select all cells');
    await act(() => finishTable());
    done();
    // Nothing to finish.
    calls.length = 0;
    await act(() => finishTable());
    expect(calls).toEqual([]);
  });

  it('is a tap anywhere under it when nothing is written there', async () => {
    await open(`Top\n\n${TABLE}\n\n`);
    await fireEvent.press(cell('Asha'));
    expect(StyleSheet.flatten(screen.getByTestId('table-blank').props.style)).toMatchObject({ top: 100, bottom: 0 });
  });

  it('comes with working in another one', async () => {
    await open(`${NOTE}\n\n| Other | b |\n|---|---|\n| c | d |`);
    await fireEvent.press(cell('Asha'));
    await fireEvent.press(cell('Other'));
    expect(screen.getAllByTestId('table-toolbar')).toHaveLength(1);
    expect(screen.getAllByTestId('table-selected')).toHaveLength(1);
  });

  it('doesn’t open the keyboard for an undo after it', async () => {
    await open();
    await fireEvent.press(cell('Asha'));
    await press('Add a row');
    await press('Done');
    calls.length = 0;
    await press('Undo');
    expect(note).toBe(NOTE);
    // It shows where, and nothing is written in.
    expect(screen.getByTestId('table-toolbar')).toBeTruthy();
    expect([...boxes.keys()]).toEqual(['Note']);
    expect(calls).toEqual([]);
  });
});

it('draws only the changed row of a big table again while one of its cells is typed in', async () => {
  const rows = Array.from({ length: 60 }, (_, k) => `| ${['a', 'b', 'c'].map((c) => `${c}${k}`).join(' | ')} |`);
  await open(`| A | B | C |\n|---|---|---|\n${rows.join('\n')}`);
  await fireEvent.press(cell('b30'));
  await fireEvent.press(cell('b30'));
  const drawn = jest.mocked(liveInline);
  drawn.mockClear();
  await type('Row 31, column 2', 'b');
  expect(note).toContain('| a30 | b | c30 |');
  // The row's other cells at most, not the table's 183.
  expect(drawn.mock.calls.length).toBeLessThanOrEqual(6);
  // Selecting more draws only the rows that changes, and all the more so their words.
  await fireEvent.press(cell('a10'));
  drawn.mockClear();
  await fireEvent(cell('b11'), 'longPress');
  expect(drawn.mock.calls.length).toBeLessThanOrEqual(6);
}, 30000);

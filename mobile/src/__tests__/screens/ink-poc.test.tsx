import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { BackHandler, Dimensions, Keyboard, Platform, StyleSheet } from 'react-native';

import * as dialogs from '@/lib/dialogs';
import * as ai from '@/services/ai-api';
import { RICH_BOLD } from '@/lib/ink-rich-text';

jest.mock('expo-router', () => {
  const { mockRouter } = jest.requireActual('@/test-utils/mock-router');
  return { ...mockRouter, Stack: { Screen: () => null } };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('@/data/settings', () => ({
  ...jest.requireActual('@/data/settings'),
  getSetting: jest.fn(() => Promise.resolve(null)),
  setSetting: jest.fn(() => Promise.resolve()),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)) }));
// A build with the native page, which here is a stand-in that keeps its props and the calls made to it.
jest.mock('expo', () => {
  const { Component } = jest.requireActual('react');
  const page = { props: {} as Record<string, unknown>, calls: [] as string[], texts: [] as Record<string, unknown>[] };
  class FakePage extends Component<Record<string, unknown>> {
    undo = () => this.call('undo');
    redo = () => this.call('redo');
    clear = () => this.call('clear');
    fill = (count: number) => this.call(`fill ${count}`);
    exportDraft = () => this.call('exportDraft');
    reloadDraft = () => this.call('reloadDraft');
    requestStats = () => this.call('requestStats');
    resetStats = () => this.call('resetStats');
    deleteSelection = () => this.call('deleteSelection');
    duplicateSelection = () => this.call('duplicateSelection');
    deselect = () => this.call('deselect');
    styleSelection = (style: Record<string, unknown>) => this.call(`styleSelection ${JSON.stringify(style)}`);
    beginTextEdit = (id: number) => this.call(`beginTextEdit ${id}`);
    scrollPage = (dy: number, room: number) => this.call(`scrollPage ${dy} ${room}`);
    finishTextEdit = (id: number, text: { t: string }) => {
      page.texts.push(text);
      return this.call(`finishTextEdit ${id} ${text.t}`);
    };
    call(name: string) {
      page.calls.push(name);
      return Promise.resolve();
    }
    render() {
      page.props = this.props;
      return null;
    }
  }
  return {
    ...jest.requireActual('expo'),
    requireOptionalNativeModule: (name: string) => (name === 'InkCanvas' ? {} : null),
    requireNativeView: () => FakePage,
    fakeInkPage: page,
  };
});

// The native page is only on Android, so Android is set before the screen is required.
Object.defineProperty(Platform, 'OS', { get: () => 'android' });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const InkPocScreen = (require('@/app/dev/ink-poc') as typeof import('@/app/dev/ink-poc')).default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const page = (require('expo') as { fakeInkPage: { props: Record<string, unknown>; calls: string[]; texts: Record<string, unknown>[] } })
  .fakeInkPage;

type Handler = (event: { nativeEvent: Record<string, unknown> }) => void;
const send = (name: string, nativeEvent: Record<string, unknown>) =>
  act(() => (page.props[name] as Handler)({ nativeEvent }));

/** What the screen does when the phone's keyboard comes up (its top 500 dp down) or goes down. */
let keyboardListeners: Record<string, ((event?: unknown) => void)[]> = {};
const keyboard = (event: 'keyboardDidShow' | 'keyboardDidHide') =>
  act(async () => {
    for (const listener of keyboardListeners[event] ?? []) listener({ endCoordinates: { screenY: 500, screenX: 0, width: 400, height: 300 } });
  });

beforeEach(() => {
  page.calls = [];
  page.texts = [];
  keyboardListeners = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((event: string, listener: () => void) => {
    (keyboardListeners[event] ??= []).push(listener);
    return { remove: jest.fn() };
  }) as unknown as typeof Keyboard.addListener);
  jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
  jest.spyOn(dialogs, 'toast').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

const camera = { scale: 0.4, scrollX: 0, scrollY: 0, pageWidth: 1000, pageHeight: 1414 };

/** The Text tool, a tap on the page, the cursor in the new box and the keyboard up. */
async function startTyping() {
  await render(<InkPocScreen />);
  await fireEvent.press(screen.getByLabelText('Text'));
  await send('onTextTap', { x: 300, y: 400, texts: 0, camera });
  const box = screen.getByLabelText('Text on the page');
  await fireEvent(box, 'focus');
  await keyboard('keyboardDidShow');
  return box;
}

/** What a screen reader does with the box, from its frame (by touch: the bubble while the keyboard is down). */
const frameAction = (actionName: string) => fireEvent(screen.getByLabelText('Text box'), 'accessibilityAction', { nativeEvent: { actionName } });
/** Done typing, as a screen reader does it (by touch: Done in the box's bubble, or a tap elsewhere). */
const doneTyping = () => frameAction('done');

/** The keyboard put away: the box loses the cursor, and the keyboard goes down. */
async function putKeyboardAway(box: ReturnType<typeof screen.getByLabelText>) {
  await fireEvent(box, 'blur');
  await keyboard('keyboardDidHide');
}

/** Puts the cursor (or a selection) in the box. */
const select = (box: ReturnType<typeof screen.getByLabelText>, start: number, end = start) =>
  fireEvent(box, 'selectionChange', { nativeEvent: { selection: { start, end } } });

/** A finger that went down at (x0, y0) and is now at (x, y), as React Native's responder system tracks it. */
const finger = (x0: number, y0: number, x: number, y: number, at: number) => ({
  touchHistory: {
    numberActiveTouches: 1,
    indexOfSingleActiveTouch: 0,
    mostRecentTimeStamp: at,
    touchBank: [
      {
        touchActive: true,
        startPageX: x0,
        startPageY: y0,
        startTimeStamp: 0,
        currentPageX: x,
        currentPageY: y,
        currentTimeStamp: at,
        previousPageX: x0,
        previousPageY: y0,
        previousTimeStamp: 0,
      },
    ],
  },
});

/** The page's view and the box laid out: how tall each is (dp). */
const layOut = async (area: number, box: number) => {
  await fireEvent(screen.getByTestId('ink-page-area'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: area } } });
  await fireEvent(screen.getByTestId('typing-box'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: box } } });
};

/** The words the box shows (it shows them styled, as children of its TextInput). */
type Shown = string | { children: readonly Shown[] };
const shown = (node: Shown): string => (typeof node === 'string' ? node : node.children.map(shown).join(''));

describe('the native ink test screen', () => {
  it('works the native page with the app’s pens, toolbar and test panel', async () => {
    await render(<InkPocScreen />);
    expect(page.props).toMatchObject({ tool: 'draw', brush: 'fountain', paper: 'lined', pageHeight: 1414, cache: true });

    await fireEvent.press(screen.getByLabelText('Highlighter'));
    expect(page.props).toMatchObject({ tool: 'draw', brush: 'highlighter' });
    await fireEvent.press(screen.getByLabelText('Pencil'));
    expect(page.props).toMatchObject({ tool: 'draw', brush: 'pencil' });
    await fireEvent.press(screen.getByLabelText('Eraser'));
    expect(page.props.tool).toBe('erase');

    // Undo turns on when the page says there is something to undo, and goes to the page.
    expect(screen.getByLabelText('Undo')).toBeDisabled();
    await send('onHistory', { canUndo: true, canRedo: false });
    await fireEvent.press(screen.getByLabelText('Undo'));
    expect(page.calls).toContain('undo');

    await fireEvent.press(screen.getByLabelText('+2,000 lines'));
    expect(page.calls).toContain('fill 2000');
    await fireEvent.press(screen.getByLabelText('Recorded pictures'));
    expect(page.props.cache).toBe(false);

    await send('onStrokesChanged', { count: 2000, added: 2000, removed: 0, reason: 'fill' });
    expect(screen.getByText('2000 lines')).toBeTruthy();
    await send('onStats', {
      kind: 'export',
      lines: 2000,
      points: 120000,
      v3Chars: 512000,
      v1Chars: 900000,
      inkBytes: 300000,
      inkBase64Chars: 400000,
      overPageLimit: true,
      readMs: 40,
      encodeMs: 60,
      decodeMs: 50,
      roundTrip: true,
    });
    expect(screen.getByText(/Saved 2,000 lines, 120,000 points as v3: 500\.0 KB \(over today’s/)).toBeTruthy();
    // Each result is followed by fresh measurements.
    expect(page.calls).toContain('requestStats');
  });

  it('selects with the lasso: the tray counts what the page selected and works it', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Select'));
    expect(page.props.tool).toBe('select');
    expect(screen.getByText(/Draw a loop round your writing/)).toBeTruthy();

    await send('onSelection', { count: 3, color: '#1c1c1e' });
    expect(screen.getByLabelText('3 selected')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Duplicate the selection'));
    await fireEvent.press(screen.getByLabelText('Delete the selection'));
    await fireEvent.press(screen.getByLabelText('Select nothing'));
    expect(page.calls).toEqual(expect.arrayContaining(['duplicateSelection', 'deleteSelection', 'deselect']));
  });

  it('types text in a box over the page and gives it back to the page', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Text'));
    expect(page.props.tool).toBe('text');

    await send('onTextTap', { x: 300, y: 400, texts: 0, camera });
    expect(page.calls).toContain('beginTextEdit 0');
    const typed = screen.getByLabelText('Text on the page');
    await fireEvent(typed, 'focus');
    await keyboard('keyboardDidShow');
    await fireEvent.changeText(typed, 'Hello');
    // The keyboard put away keeps the box open, with its bubble at the bottom: Done gives the text back.
    await putKeyboardAway(typed);
    expect(page.calls).not.toContain('finishTextEdit 0 Hello');
    await fireEvent.press(screen.getByLabelText('Done with this text'));
    expect(page.calls).toContain('finishTextEdit 0 Hello');
    // With its lines as the page draws them.
    expect(JSON.parse(page.texts[0].r as string)).toEqual([{ s: [['Hello', 0]] }]);
    expect(screen.queryByLabelText('Text on the page')).toBeNull();

    // A text already there opens with what it says; Delete (a screen reader's action) deletes it. (A tap just after typing
    // stopped is the one that stopped it, so this one comes a moment later.)
    const later = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000);
    await send('onTextTap', {
      x: 120,
      y: 130,
      texts: 1,
      camera,
      text: { id: 7, x: 108, y: 120, w: 200, s: 42, c: '#1f2933', t: 'Hello', l: ['Hello'] },
    });
    expect(page.calls).toContain('beginTextEdit 7');
    expect(shown(screen.getByLabelText('Text on the page'))).toBe('Hello');
    await frameAction('delete');
    expect(page.calls).toContain('finishTextEdit 7 ');
    later.mockRestore();
  });

  it('puts the note’s keyboard toolbar on a text box, and the page gets the text formatted', async () => {
    const box = await startTyping();
    for (const key of ['Text formatting', 'Lists', 'Indent and alignment', 'Blocks', 'Insert', 'Attach']) {
      expect(screen.getByLabelText(key)).toBeOnTheScreen();
    }

    await fireEvent.changeText(box, 'Causes of war');
    await select(box, 0, 6);
    await fireEvent.press(screen.getByLabelText('Text formatting'));
    expect(screen.getByTestId('command-menu')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Bold'));
    expect(screen.queryByTestId('command-menu')).toBeNull();
    // The box shows the marks while it is typed in; the keyboard stays up.
    expect(shown(box)).toBe('**Causes** of war');
    expect(Keyboard.dismiss).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Lists'));
    await fireEvent.press(screen.getByLabelText('Bulleted list'));
    await doneTyping();
    expect(page.calls).toContain('finishTextEdit 0 - **Causes** of war');
    expect(JSON.parse(page.texts[0].r as string)).toEqual([{ m: '•', s: [['Causes', RICH_BOLD], [' of war', 0]] }]);
  });

  it('gives the page the text formatted however typing stops', async () => {
    const box = await startTyping();
    await fireEvent.changeText(box, '# Plan');
    // A tap on the page stops typing.
    await send('onTextTap', { x: 600, y: 900, texts: 0, camera });
    expect(page.calls).toContain('finishTextEdit 0 # Plan');
    expect(JSON.parse(page.texts[0].r as string)).toEqual([{ h: 1, s: [['Plan', 0]] }]);
  });

  it('opens the formatting menu with "/", undoes in the box, and closes the toolbar with the keyboard', async () => {
    const box = await startTyping();
    await fireEvent.changeText(box, '/');
    expect(screen.getByTestId('command-menu')).toBeOnTheScreen();
    await select(box, 1);
    await fireEvent.press(screen.getByLabelText('Heading 2'));
    expect(shown(box)).toBe('## ');

    const [, boxUndo] = screen.getAllByLabelText('Undo');
    await fireEvent.press(boxUndo);
    expect(shown(box)).toBe('/');

    await keyboard('keyboardDidHide');
    expect(screen.queryByTestId('command-toolbar')).toBeNull();
    // Still typing: the keyboard only went down.
    expect(screen.getByLabelText('Text on the page')).toBeOnTheScreen();
  });

  it('says which commands the page can’t do yet, and goes back to the pen from Doodle', async () => {
    await startTyping();
    await fireEvent.press(screen.getByLabelText('Attach'));
    await fireEvent.press(screen.getByLabelText('Photos, coming soon'));
    expect(dialogs.toast).toHaveBeenCalledWith('Photos is coming soon');
    await fireEvent.press(screen.getByLabelText('Blocks'));
    expect(screen.getByLabelText('Table, coming soon')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Attach'));
    await fireEvent.press(screen.getByLabelText('Doodle'));
    expect(screen.queryByLabelText('Text on the page')).toBeNull();
    expect(page.props.tool).toBe('draw');
  });

  it('shows only the text in its frame: the box’s buttons are in the bubble', async () => {
    const box = await startTyping();
    await fireEvent.changeText(box, 'Plain');
    for (const gone of ['Move this text', 'Delete this text', 'Resize this text', 'Make a note with AI']) {
      expect(screen.queryByLabelText(gone)).toBeNull();
    }
    expect(screen.queryByLabelText('Write a note with AI')).toBeNull();
    await putKeyboardAway(box);
    expect(screen.getByLabelText('Write a note with AI')).toBeOnTheScreen();
  });

  it('is moved, widened, narrowed and deleted by a screen reader from its frame', async () => {
    const box = await startTyping();
    await fireEvent.changeText(box, 'A sentence long enough to wrap');
    const widthOf = () => (StyleSheet.flatten(screen.getByLabelText('Text on the page').props.style) as { width: number }).width;
    const widest = widthOf();
    // 40 page units a step: narrower twice, wider once.
    await frameAction('narrower');
    await frameAction('narrower');
    await frameAction('wider');
    const units = Math.round(widest / 0.4) - 40;
    expect(widthOf()).toBeCloseTo(units * 0.4, 5);
    // Never wider than the page lets it be.
    for (let i = 0; i < 3; i++) await frameAction('wider');
    expect(widthOf()).toBeCloseTo(widest, 5);
    await frameAction('narrower');
    expect(widthOf()).toBeCloseTo(units * 0.4, 5);
    // And moved: down, and left past the page's edge (it stops there).
    await frameAction('moveDown');
    await frameAction('moveLeft');
    await frameAction('moveLeft');
    await frameAction('moveLeft');
    await doneTyping();
    expect(page.texts[0]).toMatchObject({ t: 'A sentence long enough to wrap', x: 0, y: 392 + 40, w: units });
  });

  it('opens a text that was made narrower as narrow as it was', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Text'));
    await send('onTextTap', {
      x: 120,
      y: 130,
      texts: 1,
      camera,
      text: { id: 7, x: 108, y: 120, w: 200, s: 42, c: '#1f2933', t: 'Hello there friend', l: ['Hello there', 'friend'] },
    });
    const box = screen.getByLabelText('Text on the page');
    expect((StyleSheet.flatten(box.props.style) as { width: number }).width).toBeCloseTo(201 * 0.4, 5);
    await doneTyping();
    expect(page.texts[0]).toMatchObject({ w: 201 });
  });

  it('moves the page to keep the box above the toolbar on the keyboard', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Text'));
    // Low on the page: the row at 1288 is 515 dp down, under the toolbar of a 600 dp view.
    await send('onTextTap', { x: 300, y: 1300, texts: 0, camera });
    await fireEvent(screen.getByLabelText('Text on the page'), 'focus');
    await keyboard('keyboardDidShow');
    await layOut(600, 100);
    // Its frame's bottom (515 + 100, and 6 for the frame) goes 12 dp above the toolbar (52 high, 8 round it).
    expect(page.calls).toContain(`scrollPage ${Math.round(515.2 + 100 + 6 - (600 - 60 - 12))} 60`);

    // Where the box already shows, the page stays put.
    page.calls = [];
    await send('onCamera', { ...camera, scrollY: 200 });
    await fireEvent(screen.getByTestId('typing-box'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 120 } } });
    expect(page.calls.filter((c) => c.startsWith('scrollPage'))).toEqual([]);
  });

  it('is at most 90% of the screen wide with its frame, and the page wraps the text where the box does', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Text'));
    // Zoomed in: the page's edge is further away than the screen's.
    await send('onTextTap', { x: 300, y: 400, texts: 0, camera: { ...camera, scale: 1 } });
    const box = screen.getByLabelText('Text on the page');
    const width = (StyleSheet.flatten(box.props.style) as { width: number }).width;
    // The text and the frame's sides (14 dp).
    expect(width + 14).toBeLessThanOrEqual(Dimensions.get('window').width * 0.9 + 0.01);
    await fireEvent.changeText(box, 'Hi');
    await doneTyping();
    expect(page.texts[0].w).toBe(Math.round(width));
  });

  it('shows what can be done with the box at the bottom while the keyboard is down, as for a shape', async () => {
    const box = await startTyping();
    await fireEvent.changeText(box, 'Cells');
    const order = ['Move the box', 'Delete the text', 'Write a note with AI', 'Box width', 'Colour, now #1f2933', 'Done with this text'];
    expect(screen.queryByLabelText('Move the box')).toBeNull();

    await putKeyboardAway(box);
    const buttons = screen.getAllByRole('button').map((b) => b.props.accessibilityLabel as string).filter((l) => order.includes(l));
    expect(buttons).toEqual(order);
    expect(screen.queryByTestId('command-toolbar')).toBeNull();

    // Tapping the text brings the keyboard back, and its toolbar in place of the bubble.
    await fireEvent(box, 'focus');
    await keyboard('keyboardDidShow');
    expect(screen.queryByLabelText('Move the box')).toBeNull();
    expect(screen.getByTestId('command-toolbar')).toBeOnTheScreen();
    expect(page.calls).not.toContain('finishTextEdit 0 Cells');
  });

  it('moves the box by dragging anywhere on it after Move in the bubble', async () => {
    const box = await startTyping();
    await fireEvent.changeText(box, 'Moved');
    await putKeyboardAway(box);
    expect(screen.queryByTestId('move-box')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Move the box'));
    expect(screen.getByLabelText('Move the box').props.accessibilityState).toMatchObject({ expanded: true });
    const whole = screen.getByTestId('move-box');
    await fireEvent(whole, 'responderGrant', finger(100, 100, 100, 100, 1));
    await fireEvent(whole, 'responderMove', finger(100, 100, 140, 180, 2));
    await fireEvent(whole, 'responderRelease', finger(100, 100, 140, 180, 3));
    // Move again turns it off.
    await fireEvent.press(screen.getByLabelText('Move the box'));
    expect(screen.queryByTestId('move-box')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Done with this text'));
    expect(page.texts[0]).toMatchObject({ t: 'Moved', x: 108 + 100, y: 392 + 200 });
  });

  it('deletes the text, or makes a note with AI from it, from the bubble', async () => {
    const write = jest.spyOn(ai, 'runAi').mockResolvedValue({ title: 'Cells', body: '- Nucleus' } as never);
    const box = await startTyping();
    await fireEvent.changeText(box, 'Cells');
    await putKeyboardAway(box);
    await fireEvent.press(screen.getByLabelText('Write a note with AI'));
    expect(write).toHaveBeenCalledWith('make_note', { topic: 'Cells', length: 'short' });
    expect(shown(box)).toBe('# Cells\n\n- Nucleus');

    await fireEvent.press(screen.getByLabelText('Delete the text'));
    expect(page.calls).toContain('finishTextEdit 0 ');
    expect(screen.queryByLabelText('Text on the page')).toBeNull();
  });

  it('sets the box’s width with a slider from the bubble', async () => {
    const box = await startTyping();
    await fireEvent.changeText(box, 'A sentence long enough to wrap');
    const widthOf = () => (StyleSheet.flatten(screen.getByLabelText('Text on the page').props.style) as { width: number }).width;
    const widest = widthOf();
    await putKeyboardAway(box);
    await fireEvent.press(screen.getByLabelText('Box width'));
    const slider = screen.getByLabelText('Box width 100%');
    await act(async () => slider.props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } }));
    // 95% of the way from the narrowest (60 dp) to the widest, in whole page units.
    const units = Math.round((60 + 0.95 * (widest - 60)) / 0.4);
    expect(widthOf()).toBeCloseTo(units * 0.4, 5);
    expect(screen.getByLabelText('Box width 95%')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Done with this text'));
    expect(page.texts[0]).toMatchObject({ w: units });
  });

  it('colours the text from the bubble', async () => {
    const box = await startTyping();
    await fireEvent.changeText(box, 'Red words');
    await putKeyboardAway(box);
    await fireEvent.press(screen.getByLabelText('Colour, now #1f2933'));
    expect(screen.getByLabelText('Text colour')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Red'));
    expect(screen.getByLabelText('Colour, now #d64545')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Close colours'));
    await fireEvent.press(screen.getByLabelText('Done with this text'));
    expect(page.texts[0]).toMatchObject({ t: 'Red words', c: '#d64545' });
  });

  it('is done with the text when Back is pressed while the bubble shows', async () => {
    const backs: (() => boolean)[] = [];
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation(((event: string, listener: () => boolean) => {
      backs.push(listener);
      return { remove: () => backs.splice(backs.indexOf(listener), 1) };
    }) as unknown as typeof BackHandler.addEventListener);
    const box = await startTyping();
    await fireEvent.changeText(box, 'Back');
    expect(backs).toHaveLength(0);
    await putKeyboardAway(box);
    let handled = false;
    await act(async () => {
      handled = backs[backs.length - 1]();
    });
    expect(handled).toBe(true);
    expect(page.calls).toContain('finishTextEdit 0 Back');
    expect(backs).toHaveLength(0);
  });

  it('makes a note with AI from the topic typed in the box, which undo brings back', async () => {
    const write = jest.spyOn(ai, 'runAi').mockResolvedValue({ title: 'Photosynthesis', body: '- Light reactions\n- Calvin cycle' } as never);
    const box = await startTyping();
    expect(box.props.placeholder).toBe('Enter a topic or write a note…');
    await putKeyboardAway(box);
    await fireEvent.press(screen.getByLabelText('Write a note with AI'));
    expect(dialogs.toast).toHaveBeenCalledWith('Type a topic first, then tap ✦ to make a note on it');
    expect(write).not.toHaveBeenCalled();

    await fireEvent.changeText(box, 'Photosynthesis');
    await fireEvent.press(screen.getByLabelText('Write a note with AI'));
    expect(write).toHaveBeenCalledWith('make_note', { topic: 'Photosynthesis', length: 'short' });
    expect(shown(box)).toBe('# Photosynthesis\n\n- Light reactions\n- Calvin cycle');
    // Back in the text, the keyboard's toolbar undoes it.
    await fireEvent(box, 'focus');
    await keyboard('keyboardDidShow');
    const [, boxUndo] = screen.getAllByLabelText('Undo');
    await fireEvent.press(boxUndo);
    expect(shown(box)).toBe('Photosynthesis');
  });

  it('makes a note from longer text, and says why when the AI can’t', async () => {
    const write = jest.spyOn(ai, 'runAi').mockRejectedValue(new Error('Sign in to use AI'));
    const box = await startTyping();
    await fireEvent.changeText(box, 'Plants make food.\nThey use light.');
    await putKeyboardAway(box);
    await fireEvent.press(screen.getByLabelText('Write a note with AI'));
    expect(write).toHaveBeenCalledWith('make_note', { topic: '', source: 'Plants make food.\nThey use light.', length: 'short' });
    expect(dialogs.toast).toHaveBeenCalledWith('Sign in to use AI');
    expect(shown(box)).toBe('Plants make food.\nThey use light.');
  });

  it('draws shapes with the pen chosen before; the tray hides meanwhile', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Pencil'));
    await fireEvent.press(screen.getByLabelText('Shapes'));
    expect(page.props).toMatchObject({ tool: 'shape', shape: 'rectangle', shapeFill: '', brush: 'pencil' });
    // No pens, no lasso, no colour: a tap selects a shape, and its bubble has the colour.
    expect(screen.queryByLabelText('Ballpoint pen')).toBeNull();
    expect(screen.queryByLabelText('Select')).toBeNull();
    expect(screen.queryByLabelText('Colour')).toBeNull();
    expect(screen.getByText(/hold a second finger down to make it even/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Arrow'));
    expect(page.props.shape).toBe('arrow');
    // Shapes again ends them, and the pens come back.
    await fireEvent.press(screen.getByLabelText('Shapes'));
    expect(page.props).toMatchObject({ tool: 'draw', brush: 'pencil' });
    expect(screen.queryByLabelText('Arrow')).toBeNull();
    expect(screen.getByLabelText('Ballpoint pen')).toBeOnTheScreen();
  });

  it('offers to delete a shape just drawn, which the page selects to move and resize', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Shapes'));
    expect(screen.queryByLabelText('Delete the selection')).toBeNull();
    // The page drew the shape and selected its line.
    await send('onSelection', { count: 1, color: '#1c1c1e' });
    // One thing selected: no count, just what to do with it.
    expect(screen.queryByText('1 selected')).toBeNull();
    expect(page.props.tool).toBe('shape');
    await fireEvent.press(screen.getByLabelText('Delete the selection'));
    expect(page.calls).toContain('deleteSelection');
    await send('onSelection', { count: 0 });
    expect(screen.queryByLabelText('Delete the selection')).toBeNull();
  });

  /** The page drew a rectangle and selected it: not filled, square corners. */
  const rectangle = { count: 1, color: '#1c1c1e', shapes: 1, fillable: 1, cornered: 1, fill: '', fillOpacity: 0, corner: 0 };

  it('fills a selected shape: copy, fill, corners, colour, delete and select nothing, in that order', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Shapes'));
    await send('onSelection', rectangle);
    const order = ['Duplicate the selection', 'Fill colour, now no fill', 'Corners', 'Colour, now #1c1c1e', 'Delete the selection', 'Select nothing'];
    const buttons = screen.getAllByRole('button').map((b) => b.props.accessibilityLabel as string).filter((l) => order.includes(l));
    expect(buttons).toEqual(order);

    await fireEvent.press(screen.getByLabelText('Fill colour, now no fill'));
    expect(screen.getByLabelText('Shape fill')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Blue'));
    // Light enough to write on until another opacity is chosen; new shapes get the fill too.
    expect(page.calls).toContain('styleSelection {"fill":"#4d1f6fe5"}');
    expect(page.props.shapeFill).toBe('#4d1f6fe5');
    await send('onSelection', { ...rectangle, fill: '#1f6fe5', fillOpacity: 0.3 });
    expect(screen.getByLabelText('Opacity 30%')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('No fill'));
    expect(page.calls).toContain('styleSelection {"fill":""}');
    expect(page.props.shapeFill).toBe('');
  });

  it('recolours what is selected, and new shapes get the colour until the pen’s colour changes', async () => {
    await render(<InkPocScreen />);
    const pen = page.props.color;
    await fireEvent.press(screen.getByLabelText('Shapes'));
    await send('onSelection', rectangle);
    await fireEvent.press(screen.getByLabelText('Colour, now #1c1c1e'));
    expect(screen.getByLabelText('Selection colour')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Red'));
    expect(page.calls).toContain('styleSelection {"color":"#d64545"}');
    expect(page.props.color).toBe('#d64545');
    await send('onSelection', { ...rectangle, color: '#d64545' });
    expect(screen.getByLabelText('Colour, now #d64545')).toBeOnTheScreen();

    // Nothing selected: the panel closes, and doesn't come back with the next selection.
    await send('onSelection', { count: 0, color: '' });
    expect(screen.queryByLabelText('Selection colour')).toBeNull();
    await send('onSelection', rectangle);
    expect(screen.queryByLabelText('Selection colour')).toBeNull();

    // Back to the pens: they keep their own colour.
    await send('onSelection', { count: 0, color: '' });
    await fireEvent.press(screen.getByLabelText('Shapes'));
    expect(page.props.color).toBe(pen);
  });

  it('recolours handwriting selected with the lasso, without changing the next shapes', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Select'));
    await send('onSelection', { count: 3, color: '#1c1c1e', shapes: 0, fillable: 0, cornered: 0, fill: '', fillOpacity: 0, corner: 0 });
    expect(screen.getByLabelText('3 selected')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Corners')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Colour, now #1c1c1e'));
    await fireEvent.press(screen.getByLabelText('Blue'));
    expect(page.calls).toContain('styleSelection {"color":"#1f6fe5"}');
    await fireEvent.press(screen.getByLabelText('Close colours'));
    await fireEvent.press(screen.getByLabelText('Select nothing'));
    await send('onSelection', { count: 0, color: '' });
    await fireEvent.press(screen.getByLabelText('Shapes'));
    expect(page.props.color).not.toBe('#1f6fe5');
  });

  it('rounds a selected shape’s corners with a slider', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Shapes'));
    await send('onSelection', rectangle);
    await fireEvent.press(screen.getByLabelText('Corners'));
    const slider = screen.getByLabelText('Corners 0% round');
    await act(async () => slider.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }));
    expect(page.calls).toContain('styleSelection {"corner":0.05}');
    // An ellipse has no corners, a line no inside.
    await send('onSelection', { ...rectangle, cornered: 0 });
    expect(screen.queryByLabelText('Corners')).toBeNull();
    await send('onSelection', { ...rectangle, fillable: 0, cornered: 0 });
    expect(screen.queryByLabelText('Fill colour, now no fill')).toBeNull();
  });

  it('picks a fill colour off the page with the eyedropper, then shows the panel again', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Shapes'));
    await send('onSelection', rectangle);
    await fireEvent.press(screen.getByLabelText('Fill colour, now no fill'));
    await fireEvent.press(screen.getByLabelText('Pick a colour from the page'));
    expect(page.props.tool).toBe('pick');
    expect(screen.queryByLabelText('Shape fill')).toBeNull();
    expect(screen.getByText('Touch the page to pick a colour')).toBeOnTheScreen();

    await send('onColorPick', { color: '#d64545', opacity: 1 });
    expect(page.props.tool).toBe('shape');
    expect(page.calls).toContain('styleSelection {"fill":"#4dd64545"}');
    expect(screen.getByLabelText('Shape fill')).toBeOnTheScreen();

    // Stopping it brings the panel back with nothing picked.
    await fireEvent.press(screen.getByLabelText('Pick a colour from the page'));
    await fireEvent.press(screen.getByLabelText('Stop picking a colour'));
    expect(page.props.tool).toBe('shape');
    expect(screen.getByLabelText('Shape fill')).toBeOnTheScreen();
  });

  it('picks the pen’s colour off the page too', async () => {
    await render(<InkPocScreen />);
    await fireEvent.press(screen.getByLabelText('Colour'));
    await fireEvent.press(screen.getByLabelText('Pick a colour from the page'));
    expect(page.props.tool).toBe('pick');
    await send('onColorPick', { color: '#2e9d4f', opacity: 1 });
    expect(page.props).toMatchObject({ tool: 'draw', color: '#2e9d4f' });
  });
});

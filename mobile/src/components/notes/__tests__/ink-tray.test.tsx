import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect } from 'react';

import { useInkEditor } from '@/components/notes/handwriting';
import { InkToolbar, InkTray } from '@/components/notes/ink-toolbar';
import { setSetting, SETTINGS } from '@/data/settings';

jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/data/settings', () => ({
  ...jest.requireActual('@/data/settings'),
  getSetting: jest.fn(() => Promise.resolve(null)),
  setSetting: jest.fn(() => Promise.resolve()),
}));

let editor: ReturnType<typeof useInkEditor>;

// The editor as the tools last drew it, for the tests to read and drive.
function Tools() {
  const current = useInkEditor();
  useEffect(() => {
    editor = current;
  });
  return (
    <>
      <InkToolbar editor={current} />
      <InkTray editor={current} />
    </>
  );
}

describe('the tray of pens', () => {
  it('starts with the fountain pen, picks another pen, and shows a pen’s sizes when it is tapped again', async () => {
    await render(<Tools />);
    expect(screen.getByLabelText('Pen')).toBeSelected();
    expect(screen.getByLabelText('Fountain pen')).toBeSelected();
    expect(editor.lineFields(false)).toEqual({});

    await fireEvent.press(screen.getByLabelText('Pencil'));
    expect(editor.penKind).toBe('pencil');
    expect(editor.tool).toBe('pen');
    expect(screen.queryByLabelText('Thick line')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Pencil'));
    await fireEvent.press(screen.getByLabelText('Thick line'));
    expect(editor.size).toBe(8);
    expect(editor.lineFields(false)).toEqual({ k: 'pencil' });

    await fireEvent.press(screen.getByLabelText('Ballpoint pen'));
    expect(editor.lineFields(false)).toEqual({ k: 'ball' });
    expect(screen.queryByLabelText('Thick line')).toBeNull();
  });

  it('offers the eraser’s sizes and how much it rubs out', async () => {
    await render(<Tools />);
    await fireEvent.press(screen.getByLabelText('Eraser'));
    expect(editor.tool).toBe('eraser');
    await fireEvent.press(screen.getByLabelText('Eraser'));
    await fireEvent.press(screen.getByLabelText('Erase whole lines'));
    expect(editor.eraseWhole).toBe(true);
  });

  it('sets the pen’s colour and how solid it is, and adds a colour to the favourites with ★', async () => {
    await render(<Tools />);
    await fireEvent.press(screen.getByLabelText('Colour'));
    expect(screen.getByLabelText('Pen colour')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Blue'));
    expect(editor.penColor).toBe('#1f6fe5');

    const opacity = screen.getByLabelText('Opacity 100%');
    await act(async () => opacity.props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } }));
    expect(editor.penOpacity).toBeCloseTo(0.95);
    expect(editor.lineFields(false)).toEqual({ o: 0.95 });

    await fireEvent.press(screen.getByLabelText('Add to favourites'));
    expect(setSetting).toHaveBeenCalledWith(expect.anything(), SETTINGS.inkColors, JSON.stringify(['#1f6fe5']));

    // The grid and the wheel pick colours too.
    await fireEvent.press(screen.getByRole('tab', { name: 'Wheel' }));
    expect(screen.getByLabelText('Hue ring')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByLabelText('Hex colour'), '2E9D4F');
    expect(editor.penColor).toBe('#2e9d4f');
    await fireEvent.press(screen.getByRole('tab', { name: 'Grid' }));
    await fireEvent.press(screen.getByLabelText('Colour #000000'));
    expect(editor.penColor).toBe('#000000');
    await fireEvent.press(screen.getByLabelText('Close colours'));
    expect(screen.queryByLabelText('Pen colour')).toBeNull();
    // The colour it closed on is in Recent.
    expect(setSetting).toHaveBeenCalledWith(expect.anything(), SETTINGS.inkRecentColors, JSON.stringify(['#000000']));
    // The colour grid draws many swatches, slow on a busy machine.
  }, 15000);

  it('gives the highlighter its own colours', async () => {
    await render(<Tools />);
    await fireEvent.press(screen.getByLabelText('Highlighter'));
    await fireEvent.press(screen.getByLabelText('Colour'));
    expect(screen.getByLabelText('Highlighter colour')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Pink'));
    expect(editor.highlighterColor).toBe('#ff7eb6');
    expect(editor.penColor).toBe('#1f2933');
  });

  it('opens + for the paper and ⋮ for zoom and clearing the page', async () => {
    await render(<Tools />);
    await fireEvent.press(screen.getByLabelText('Add'));
    await fireEvent.press(screen.getByLabelText('Dotted paper'));
    expect(editor.ink.paper).toBe('dotted');
    await fireEvent.press(screen.getByLabelText('More'));
    expect(screen.queryByLabelText('Dotted paper')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Zoom in'));
    expect(screen.getByText('125%')).toBeOnTheScreen();
    expect(screen.getByLabelText('Clear the page')).toBeDisabled();
  });
});

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useState } from 'react';

import { ColorPanel } from '@/components/notes/color-picker';
import { getSetting, setSetting, SETTINGS } from '@/data/settings';

jest.mock('expo-sqlite', () => {
  const db = {};
  return { useSQLiteContext: () => db };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/data/settings', () => ({
  ...jest.requireActual('@/data/settings'),
  getSetting: jest.fn((_db: unknown, key: string) =>
    Promise.resolve(key === 'ink_colors' ? JSON.stringify(['#7c5cd6']) : key === 'ink_recent_colors' ? JSON.stringify(['#2e9d4f']) : null),
  ),
  setSetting: jest.fn(() => Promise.resolve()),
}));

let picked: string[] = [];
let opacities: number[] = [];

/** The panel over a colour that changes as it is picked, as the tray uses it. */
function Harness({
  start = '#1f6fe5',
  noneLabel,
  onEyedropper,
  withOpacity = true,
}: {
  start?: string;
  noneLabel?: string;
  onEyedropper?: () => void;
  withOpacity?: boolean;
}) {
  const [color, setColor] = useState(start);
  const [opacity, setOpacity] = useState(1);
  const [open, setOpen] = useState(true);
  return (
    <ColorPanel
      visible={open}
      label="Pen colour"
      color={color}
      presets={[
        { color: '#d64545', name: 'Red' },
        { color: '#1f6fe5', name: 'Blue' },
      ]}
      pageColors={['#123456']}
      opacity={withOpacity ? opacity : undefined}
      onOpacity={
        withOpacity
          ? (o) => {
              opacities.push(o);
              setOpacity(o);
            }
          : undefined
      }
      onPick={(c) => {
        picked.push(c);
        setColor(c);
      }}
      onEyedropper={onEyedropper}
      noneLabel={noneLabel}
      onClose={() => setOpen(false)}
    />
  );
}

beforeEach(() => {
  picked = [];
  opacities = [];
  jest.mocked(setSetting).mockClear();
});

/** Lets the saved colours be read. */
const settle = () => act(async () => {});

/** The panel opens on the view it was last left on: each test says which one it wants. */
const onGrid = () => fireEvent.press(screen.getByRole('tab', { name: 'Grid' }));

describe('the colour panel', () => {
  it('picks from the presets and the grid, and goes back to the colour it opened on', async () => {
    await render(<Harness />);
    await settle();
    expect(screen.getByLabelText('Pen colour')).toBeOnTheScreen();
    await onGrid();
    await fireEvent.press(screen.getByLabelText('Red'));
    expect(picked).toEqual(['#d64545']);
    await fireEvent.press(screen.getByLabelText('Colour #000000'));
    expect(picked.at(-1)).toBe('#000000');
    expect(screen.getByLabelText('Chosen colour #000000, 100% solid')).toBeOnTheScreen();
    // The preview's other half is the colour before: a tap goes back to it.
    await fireEvent.press(screen.getByLabelText('Chosen colour #000000, 100% solid'));
    expect(picked.at(-1)).toBe('#1f6fe5');
  }, 15000);

  it('types a colour as HEX, RGB or HSV on the wheel', async () => {
    await render(<Harness />);
    await settle();
    await fireEvent.press(screen.getByRole('tab', { name: 'Wheel' }));
    expect(screen.getByLabelText('Hue ring')).toBeOnTheScreen();
    expect(screen.getByLabelText('Hex colour').props.value).toBe('#1F6FE5');

    await fireEvent.changeText(screen.getByLabelText('Hex colour'), 'ff8800');
    expect(picked.at(-1)).toBe('#ff8800');

    await fireEvent.press(screen.getByRole('tab', { name: 'RGB' }));
    expect(screen.getByLabelText('Red, 0 to 255').props.value).toBe('255');
    await fireEvent.changeText(screen.getByLabelText('Blue, 0 to 255'), '255');
    expect(picked.at(-1)).toBe('#ff88ff');

    await fireEvent.press(screen.getByRole('tab', { name: 'HSV' }));
    await fireEvent.changeText(screen.getByLabelText('Brightness, 0 to 100%'), '0');
    expect(picked.at(-1)).toBe('#000000');
    // Black keeps its hue and strength: brightness back up gives the colour back.
    await fireEvent.changeText(screen.getByLabelText('Brightness, 0 to 100%'), '100');
    expect(picked.at(-1)).toBe('#ff88ff');
  }, 15000);

  it('steps the ring and the square for screen readers', async () => {
    await render(<Harness start="#ff0000" />);
    await settle();
    await fireEvent.press(screen.getByRole('tab', { name: 'Wheel' }));
    await fireEvent(screen.getByLabelText('Hue ring'), 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
    // 10° round from red.
    expect(picked.at(-1)).toBe('#ff2a00');
    await fireEvent(screen.getByLabelText('Strength and brightness'), 'accessibilityAction', { nativeEvent: { actionName: 'decrement' } });
    expect(picked.at(-1)).toBe('#f22800');
    await fireEvent(screen.getByLabelText('Strength and brightness'), 'accessibilityAction', { nativeEvent: { actionName: 'weaker' } });
    expect(picked.at(-1)).toBe('#f2320c');
  });

  it('sets how solid the colour is', async () => {
    await render(<Harness />);
    await settle();
    const bar = screen.getByLabelText('Opacity 100%');
    await act(async () => bar.props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } }));
    expect(opacities).toEqual([0.95]);
    expect(screen.getByLabelText('Opacity 95%')).toBeOnTheScreen();
  });

  it('shows the colours used lately and the favourites, adds one with ★ and takes one away with a long press', async () => {
    await render(<Harness />);
    await settle();
    expect(getSetting).toHaveBeenCalledWith(expect.anything(), SETTINGS.inkRecentColors);
    await onGrid();
    await fireEvent.press(screen.getByLabelText('Recent colour #2e9d4f'));
    expect(picked.at(-1)).toBe('#2e9d4f');

    await fireEvent.press(screen.getByLabelText('Add to favourites'));
    expect(setSetting).toHaveBeenCalledWith(expect.anything(), SETTINGS.inkColors, JSON.stringify(['#2e9d4f', '#7c5cd6']));
    await fireEvent(screen.getByLabelText('Favourite colour #7c5cd6'), 'longPress');
    expect(setSetting).toHaveBeenLastCalledWith(expect.anything(), SETTINGS.inkColors, JSON.stringify(['#2e9d4f']));

    // The colour it closes on goes first in Recent, once (the panels of earlier tests left theirs there too).
    await fireEvent.press(screen.getByLabelText('Red'));
    await fireEvent.press(screen.getByLabelText('Close colours'));
    const [, key, saved] = jest.mocked(setSetting).mock.calls.at(-1) as unknown as [unknown, string, string];
    expect(key).toBe(SETTINGS.inkRecentColors);
    const recent = JSON.parse(saved) as string[];
    expect(recent[0]).toBe('#d64545');
    expect(recent).toContain('#2e9d4f');
    expect(new Set(recent).size).toBe(recent.length);
  });

  it('offers no colour for a fill, and the eyedropper picks off the page or lists the page’s colours', async () => {
    const eyedropper = jest.fn();
    const { unmount } = await render(<Harness noneLabel="No fill" onEyedropper={eyedropper} withOpacity={false} />);
    await settle();
    await fireEvent.press(screen.getByLabelText('No fill'));
    expect(picked.at(-1)).toBe('');
    expect(screen.getByLabelText('No fill')).toBeSelected();
    expect(screen.getByLabelText('Chosen colour none')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Pick a colour from the page'));
    expect(eyedropper).toHaveBeenCalled();
    await unmount();

    // Where the page can't be picked from, the eyedropper shows the colours on it.
    await render(<Harness />);
    await settle();
    await onGrid();
    await fireEvent.press(screen.getByLabelText('Colours already on this page'));
    await fireEvent.press(screen.getByLabelText('Colour from the page #123456'));
    expect(picked.at(-1)).toBe('#123456');
  });
});

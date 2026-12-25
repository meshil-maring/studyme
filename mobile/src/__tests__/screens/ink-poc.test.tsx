import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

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
  const page = { props: {} as Record<string, unknown>, calls: [] as string[] };
  class FakePage extends Component<Record<string, unknown>> {
    undo = () => this.call('undo');
    redo = () => this.call('redo');
    clear = () => this.call('clear');
    fill = (count: number) => this.call(`fill ${count}`);
    exportDraft = () => this.call('exportDraft');
    reloadDraft = () => this.call('reloadDraft');
    requestStats = () => this.call('requestStats');
    resetStats = () => this.call('resetStats');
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
const page = (require('expo') as { fakeInkPage: { props: Record<string, unknown>; calls: string[] } }).fakeInkPage;

type Handler = (event: { nativeEvent: Record<string, unknown> }) => void;
const send = (name: string, nativeEvent: Record<string, unknown>) =>
  act(() => (page.props[name] as Handler)({ nativeEvent }));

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
});

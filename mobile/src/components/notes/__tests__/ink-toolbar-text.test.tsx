import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect } from 'react';

import { useInkEditor } from '@/components/notes/handwriting';
import { InkToolbar, InkTray } from '@/components/notes/ink-toolbar';
import { textsOf } from '@/lib/ink';

// A build that draws the page with Skia, where text can be typed on it.
jest.mock('@/components/notes/skia-ink', () => ({ SKIA_INK: true }));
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
function Toolbar() {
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

describe('the Text tool', () => {
  it('is offered where the page takes typing, with its sizes and a hint', async () => {
    await render(<Toolbar />);
    await fireEvent.press(screen.getByLabelText('Text'));
    expect(editor.tool).toBe('text');
    expect(screen.getByText('Tap the page to type, or tap text to change it.')).toBeTruthy();
    expect(screen.getByLabelText('Medium text')).toBeChecked();
    await fireEvent.press(screen.getByLabelText('Heading text'));
    expect(editor.textSizeIndex).toBe(3);
  });

  it('sets the colour and size of the text being typed in', async () => {
    await render(<Toolbar />);
    await fireEvent.press(screen.getByLabelText('Text'));
    // Typing in a new box, as a tap on the page starts.
    await act(async () => editor.beginText({ x: 200, y: 300 }));
    expect(screen.queryByText('Tap the page to type, or tap text to change it.')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Colour'));
    await fireEvent.press(screen.getByLabelText('Red'));
    await fireEvent.press(screen.getByLabelText('Close colours'));
    await fireEvent.press(screen.getByLabelText('Large text'));
    expect(textsOf(editor.ink)[0]).toEqual(expect.objectContaining({ c: '#d64545', s: 56 }));
  });

  it('hides the pens while text is typed, and brings them back with the pen', async () => {
    await render(<Toolbar />);
    expect(screen.getByLabelText('Fountain pen')).toBeSelected();
    await fireEvent.press(screen.getByLabelText('Text'));
    expect(screen.queryByLabelText('Fountain pen')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Pen'));
    expect(editor.tool).toBe('pen');
    expect(screen.getByLabelText('Fountain pen')).toBeSelected();
  });

  it('says text can be tapped to select it', async () => {
    await render(<Toolbar />);
    await fireEvent.press(screen.getByLabelText('Select'));
    expect(screen.getByText('Draw a loop round your writing to select it, or tap a line or some text.')).toBeTruthy();
  });
});
